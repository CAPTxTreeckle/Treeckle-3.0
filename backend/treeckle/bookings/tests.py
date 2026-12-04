from datetime import datetime, timedelta

from django.test import TestCase
from django.urls import reverse
from django.utils import timezone
from rest_framework.exceptions import PermissionDenied
from rest_framework.test import APIClient

from treeckle.common.exceptions import BadRequest
from treeckle.common.parsers import parse_datetime_to_ms_timestamp

from authentication.logic import get_tokens
from organizations.models import Organization
from users.models import Role, User
from venues.models import Venue, VenueCategory

from .logic import LOCAL_TIMEZONE, get_booking_analytics, update_booking_status
from .models import Booking, BookingStatus, BookingStatusAction


class BookingAnalyticsLogicTests(TestCase):
    def setUp(self):
        self.organization = Organization.objects.create(name="Analytics Organization")
        self.other_organization = Organization.objects.create(name="Other Organization")
        self.user = User.objects.create(
            organization=self.organization,
            name="Analytics Admin",
            email="analytics-admin@example.com",
            role=Role.ADMIN,
        )
        self.other_user = User.objects.create(
            organization=self.other_organization,
            name="Other Admin",
            email="other-admin@example.com",
            role=Role.ADMIN,
        )
        self.venue = self.create_venue(self.organization, "Analytics Hall")
        self.other_venue = self.create_venue(self.other_organization, "Other Hall")

    def create_venue(self, organization, name):
        category = VenueCategory.objects.create(organization=organization, name=name)
        return Venue.objects.create(
            organization=organization,
            name=name,
            category=category,
            form_field_data=[],
        )

    def create_booking(self, venue, user, start, end, status):
        return Booking.objects.create(
            title="Test booking",
            booker=user,
            venue=venue,
            start_date_time=start,
            end_date_time=end,
            status=status,
            form_response_data=[],
        )

    def test_past_analytics_returns_organization_scoped_status_counts(self):
        now = timezone.now()
        start = now - timedelta(hours=2)
        self.create_booking(
            self.venue,
            self.user,
            start,
            start + timedelta(hours=1),
            BookingStatus.APPROVED,
        )
        self.create_booking(
            self.venue,
            self.user,
            start + timedelta(minutes=30),
            start + timedelta(hours=1),
            BookingStatus.PENDING,
        )
        self.create_booking(
            self.venue,
            self.user,
            start + timedelta(minutes=45),
            start + timedelta(hours=1),
            BookingStatus.REJECTED,
        )
        self.create_booking(
            self.venue,
            self.user,
            start + timedelta(minutes=50),
            start + timedelta(hours=1),
            BookingStatus.CANCELLED,
        )
        self.create_booking(
            self.other_venue,
            self.other_user,
            start,
            start + timedelta(hours=3),
            BookingStatus.APPROVED,
        )

        second_user = User.objects.create(
            organization=self.organization,
            name="Second Booker",
            email="second-booker@example.com",
            role=Role.RESIDENT,
        )
        self.create_booking(
            self.venue,
            second_user,
            start + timedelta(minutes=55),
            start + timedelta(hours=1),
            BookingStatus.PENDING,
        )

        analytics = get_booking_analytics(self.organization, "past", 1)

        for removed_field in [
            "weekday_hour_counts",
            "total_requests",
            "approved_booked_hours",
            "venues_used",
        ]:
            self.assertNotIn(removed_field, analytics)
        self.assertEqual(
            analytics["venue_breakdown"][0]["venue_name"], "Analytics Hall"
        )
        self.assertEqual(analytics["venue_breakdown"][0]["approved_count"], 1)
        self.assertEqual(analytics["venue_breakdown"][0]["pending_count"], 2)
        self.assertEqual(analytics["venue_breakdown"][0]["rejected_count"], 1)
        self.assertEqual(analytics["venue_breakdown"][0]["cancelled_count"], 1)
        self.assertEqual(analytics["unique_bookers"], 2)
        self.assertEqual(
            analytics["booker_frequency"],
            [
                {"label": "1 booking", "count": 1},
                {"label": "2–3 bookings", "count": 0},
                {"label": "4+ bookings", "count": 1},
            ],
        )

    def test_future_analytics_only_includes_future_bookings(self):
        now = timezone.now()
        future_start = now + timedelta(hours=1)
        self.create_booking(
            self.venue,
            self.user,
            future_start,
            future_start + timedelta(hours=1),
            BookingStatus.APPROVED,
        )
        self.create_booking(
            self.venue,
            self.user,
            now - timedelta(hours=1),
            now,
            BookingStatus.PENDING,
        )

        analytics = get_booking_analytics(self.organization, "future", 1)

        self.assertEqual(len(analytics["venue_breakdown"]), 1)
        self.assertEqual(analytics["venue_breakdown"][0]["approved_count"], 1)
        self.assertEqual(analytics["venue_breakdown"][0]["pending_count"], 0)


class BookingGuarantorTests(TestCase):
    def setUp(self):
        self.organization = Organization.objects.create(name="Guarantor Org")
        self.booker = self.create_user("booker@example.com", Role.RESIDENT)
        self.guarantor = self.create_user("guarantor@example.com", Role.RESIDENT)
        self.stranger = self.create_user("stranger@example.com", Role.RESIDENT)
        self.admin = self.create_user("admin@example.com", Role.ADMIN)
        category = VenueCategory.objects.create(
            organization=self.organization, name="Rooms"
        )
        self.venue = Venue.objects.create(
            organization=self.organization,
            name="Room",
            category=category,
            form_field_data=[],
            guarantor_required=True,
        )
        ## 10am-11am Singapore time, outside blocked hours
        self.start = datetime.combine(
            timezone.now().astimezone(LOCAL_TIMEZONE).date() + timedelta(days=7),
            datetime.min.time().replace(hour=10),
            tzinfo=LOCAL_TIMEZONE,
        )
        self.end = self.start + timedelta(hours=1)

    def create_user(self, email, role):
        return User.objects.create(
            organization=self.organization, name=email, email=email, role=role
        )

    def create_booking(self, status=BookingStatus.AWAITING_GUARANTEE):
        return Booking.objects.create(
            title="Band practice",
            booker=self.booker,
            guarantor=self.guarantor,
            venue=self.venue,
            start_date_time=self.start,
            end_date_time=self.end,
            status=status,
            form_response_data=[],
        )

    def post_booking(self, guarantor_email):
        client = APIClient()
        client.credentials(
            HTTP_AUTHORIZATION=f"Bearer {get_tokens(self.booker)['access']}"
        )
        return client.post(
            reverse("bookings"),
            {
                "title": "Band practice",
                "venue_id": self.venue.id,
                "date_time_ranges": [
                    {
                        "start_date_time": parse_datetime_to_ms_timestamp(self.start),
                        "end_date_time": parse_datetime_to_ms_timestamp(self.end),
                    }
                ],
                "form_response_data": [],
                "guarantor_email": guarantor_email,
            },
            format="json",
        )

    def test_new_booking_awaits_named_guarantor(self):
        response = self.post_booking("GUARANTOR@example.com")
        self.assertEqual(response.status_code, 201, response.content)
        booking = Booking.objects.get()
        self.assertEqual(booking.status, BookingStatus.AWAITING_GUARANTEE)
        self.assertEqual(booking.guarantor, self.guarantor)

    def test_venue_without_guarantor_goes_straight_to_pending(self):
        self.venue.guarantor_required = False
        self.venue.save()
        response = self.post_booking("")
        self.assertEqual(response.status_code, 201, response.content)
        booking = Booking.objects.get()
        self.assertEqual(booking.status, BookingStatus.PENDING)
        self.assertIsNone(booking.guarantor)

    def test_missing_guarantor_rejected_when_venue_requires_one(self):
        response = self.post_booking("")
        self.assertEqual(response.status_code, 400)
        self.assertFalse(Booking.objects.exists())

    def test_booker_cannot_be_own_guarantor(self):
        response = self.post_booking("booker@example.com")
        self.assertEqual(response.status_code, 400)
        self.assertFalse(Booking.objects.exists())

    def test_unknown_guarantor_rejected(self):
        response = self.post_booking("nobody@example.com")
        self.assertEqual(response.status_code, 400)
        self.assertFalse(Booking.objects.exists())

    def test_guarantee_moves_to_pending(self):
        booking = self.create_booking()
        update_booking_status(booking, BookingStatusAction.GUARANTEE, self.guarantor)
        booking.refresh_from_db()
        self.assertEqual(booking.status, BookingStatus.PENDING)

    def test_decline_moves_to_rejected(self):
        booking = self.create_booking()
        update_booking_status(booking, BookingStatusAction.DECLINE, self.guarantor)
        booking.refresh_from_db()
        self.assertEqual(booking.status, BookingStatus.REJECTED)

    def test_only_guarantor_can_guarantee(self):
        booking = self.create_booking()
        for user in (self.booker, self.stranger, self.admin):
            with self.assertRaises(PermissionDenied):
                update_booking_status(booking, BookingStatusAction.GUARANTEE, user)

    def test_cannot_guarantee_twice(self):
        booking = self.create_booking(status=BookingStatus.PENDING)
        with self.assertRaises(BadRequest):
            update_booking_status(
                booking, BookingStatusAction.GUARANTEE, self.guarantor
            )

    def test_admin_cannot_approve_or_revoke_unguaranteed(self):
        booking = self.create_booking()
        for action in (BookingStatusAction.APPROVE, BookingStatusAction.REVOKE):
            with self.assertRaises(BadRequest):
                update_booking_status(booking, action, self.admin)

    def test_booker_can_cancel_unguaranteed(self):
        booking = self.create_booking()
        update_booking_status(booking, BookingStatusAction.CANCEL, self.booker)
        booking.refresh_from_db()
        self.assertEqual(booking.status, BookingStatus.CANCELLED)

    def test_approval_rejects_clashing_unguaranteed_bookings(self):
        approved = self.create_booking(status=BookingStatus.PENDING)
        clashing = self.create_booking()
        update_booking_status(approved, BookingStatusAction.APPROVE, self.admin)
        clashing.refresh_from_db()
        self.assertEqual(clashing.status, BookingStatus.REJECTED)
