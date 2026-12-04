from datetime import datetime, timedelta

from django.core import mail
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
from venues.models import BookingNotificationSubscription, Venue, VenueCategory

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

    def test_guarantor_gets_their_own_request_email(self):
        response = self.post_booking("guarantor@example.com")
        self.assertEqual(response.status_code, 201, response.content)
        to_guarantor = [m for m in mail.outbox if m.to == ["guarantor@example.com"]]
        self.assertEqual(len(to_guarantor), 1)
        self.assertIn("guarantee", to_guarantor[0].subject)
        self.assertIn("Guarantor Requests", to_guarantor[0].body)
        self.assertIn("https://treeckle.com/dashboard", to_guarantor[0].body)
        ## the booker's own confirmation no longer cc's the guarantor
        to_booker = [m for m in mail.outbox if m.to == ["booker@example.com"]]
        self.assertEqual(len(to_booker), 1)
        self.assertEqual(to_booker[0].cc, [])

    def test_venue_without_guarantor_goes_straight_to_pending(self):
        self.venue.guarantor_required = False
        self.venue.save()
        response = self.post_booking("")
        self.assertEqual(response.status_code, 201, response.content)
        booking = Booking.objects.get()
        self.assertEqual(booking.status, BookingStatus.PENDING)
        self.assertIsNone(booking.guarantor)
        self.assertFalse([m for m in mail.outbox if "guarantee" in m.subject.lower()])

    def test_missing_guarantor_rejected_when_venue_requires_one(self):
        response = self.post_booking("")
        self.assertEqual(response.status_code, 400)
        self.assertIn("requires a guarantor", response.content.decode())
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

    ## ---- edge cases ----

    def client_for(self, user):
        client = APIClient()
        client.credentials(HTTP_AUTHORIZATION=f"Bearer {get_tokens(user)['access']}")
        return client

    def patch_action(self, booking, user, action):
        return self.client_for(user).patch(
            reverse("single-booking", args=[booking.id]),
            {"action": action},
            format="json",
        )

    def test_guarantor_from_other_organization_rejected(self):
        other_org = Organization.objects.create(name="Other Org")
        User.objects.create(
            organization=other_org,
            name="Outsider",
            email="outsider@example.com",
            role=Role.RESIDENT,
        )
        response = self.post_booking("outsider@example.com")
        self.assertEqual(response.status_code, 400)
        self.assertFalse(Booking.objects.exists())

    def test_malformed_guarantor_email_rejected(self):
        response = self.post_booking("not-an-email")
        self.assertEqual(response.status_code, 400)
        self.assertFalse(Booking.objects.exists())

    def test_guarantor_ignored_when_venue_does_not_require_one(self):
        self.venue.guarantor_required = False
        self.venue.save()
        response = self.post_booking("guarantor@example.com")
        self.assertEqual(response.status_code, 201, response.content)
        booking = Booking.objects.get()
        self.assertEqual(booking.status, BookingStatus.PENDING)
        self.assertIsNone(booking.guarantor)
        self.assertFalse([m for m in mail.outbox if m.to == ["guarantor@example.com"]])

    def test_multiple_slots_get_one_guarantor_email_listing_all(self):
        later = self.start + timedelta(days=1)
        response = self.client_for(self.booker).post(
            reverse("bookings"),
            {
                "title": "Two slots",
                "venue_id": self.venue.id,
                "date_time_ranges": [
                    {
                        "start_date_time": parse_datetime_to_ms_timestamp(start),
                        "end_date_time": parse_datetime_to_ms_timestamp(
                            start + timedelta(hours=1)
                        ),
                    }
                    for start in (self.start, later)
                ],
                "form_response_data": [],
                "guarantor_email": "guarantor@example.com",
            },
            format="json",
        )
        self.assertEqual(response.status_code, 201, response.content)
        self.assertEqual(
            list(Booking.objects.values_list("status", flat=True)),
            [BookingStatus.AWAITING_GUARANTEE] * 2,
        )
        to_guarantor = [m for m in mail.outbox if m.to == ["guarantor@example.com"]]
        self.assertEqual(len(to_guarantor), 1)
        self.assertIn("1. ", to_guarantor[0].body)
        self.assertIn("2. ", to_guarantor[0].body)

    def test_guarantor_cannot_cancel(self):
        booking = self.create_booking()
        with self.assertRaises(PermissionDenied):
            update_booking_status(booking, BookingStatusAction.CANCEL, self.guarantor)

    def test_admin_can_reject_unguaranteed_and_admins_are_not_emailed(self):
        BookingNotificationSubscription.objects.create(
            name="Admin", email="notify@example.com", venue=self.venue
        )
        booking = self.create_booking()
        response = self.patch_action(booking, self.admin, BookingStatusAction.REJECT)
        self.assertEqual(response.status_code, 200, response.content)
        booking.refresh_from_db()
        self.assertEqual(booking.status, BookingStatus.REJECTED)
        self.assertEqual(len(mail.outbox), 1)
        self.assertEqual(mail.outbox[0].cc, ["guarantor@example.com"])

    def test_guarantee_emails_booker_guarantor_and_admins(self):
        BookingNotificationSubscription.objects.create(
            name="Admin", email="notify@example.com", venue=self.venue
        )
        booking = self.create_booking()
        response = self.patch_action(
            booking, self.guarantor, BookingStatusAction.GUARANTEE
        )
        self.assertEqual(response.status_code, 200, response.content)
        self.assertEqual(len(mail.outbox), 1)
        email = mail.outbox[0]
        self.assertEqual(email.to, ["booker@example.com"])
        self.assertEqual(
            sorted(email.cc), ["guarantor@example.com", "notify@example.com"]
        )
        self.assertIn("guaranteed", email.subject)

    def test_decline_does_not_email_admins(self):
        BookingNotificationSubscription.objects.create(
            name="Admin", email="notify@example.com", venue=self.venue
        )
        booking = self.create_booking()
        response = self.patch_action(
            booking, self.guarantor, BookingStatusAction.DECLINE
        )
        self.assertEqual(response.status_code, 200, response.content)
        self.assertEqual(mail.outbox[0].cc, ["guarantor@example.com"])

    def test_cannot_decline_cancelled_booking(self):
        booking = self.create_booking(status=BookingStatus.CANCELLED)
        response = self.patch_action(
            booking, self.guarantor, BookingStatusAction.DECLINE
        )
        self.assertEqual(response.status_code, 400)

    def test_guarantor_can_view_booking_but_stranger_cannot(self):
        booking = self.create_booking()
        url = reverse("single-booking", args=[booking.id])
        self.assertEqual(self.client_for(self.guarantor).get(url).status_code, 200)
        ## hidden as "not found" so outsiders can't tell the booking exists
        self.assertEqual(self.client_for(self.stranger).get(url).status_code, 404)

    def test_stranger_cannot_guarantee_through_api(self):
        booking = self.create_booking()
        response = self.patch_action(
            booking, self.stranger, BookingStatusAction.GUARANTEE
        )
        self.assertEqual(response.status_code, 404)
        booking.refresh_from_db()
        self.assertEqual(booking.status, BookingStatus.AWAITING_GUARANTEE)

    def test_guarantor_filter_lists_only_their_requests(self):
        mine = self.create_booking()
        Booking.objects.create(
            title="Someone else's",
            booker=self.booker,
            guarantor=self.stranger,
            venue=self.venue,
            start_date_time=self.start,
            end_date_time=self.end,
            form_response_data=[],
        )
        response = self.client_for(self.guarantor).get(
            reverse("bookings"), {"guarantor_id": self.guarantor.id}
        )
        self.assertEqual(response.status_code, 200)
        self.assertEqual([b["id"] for b in response.json()], [mine.id])
        self.assertEqual(
            response.json()[0]["guarantor"]["email"], "guarantor@example.com"
        )

    def test_deleted_guarantor_leaves_booking_resolvable(self):
        booking = self.create_booking()
        self.guarantor.delete()
        booking.refresh_from_db()
        self.assertIsNone(booking.guarantor)
        with self.assertRaises(PermissionDenied):
            update_booking_status(booking, BookingStatusAction.GUARANTEE, self.stranger)
        ## admin can still reject it and the booker can still cancel it
        update_booking_status(booking, BookingStatusAction.REJECT, self.admin)
        booking.refresh_from_db()
        self.assertEqual(booking.status, BookingStatus.REJECTED)

    def test_bulk_approve_with_unguaranteed_booking_changes_nothing(self):
        pending = self.create_booking(status=BookingStatus.PENDING)
        pending.start_date_time = self.start + timedelta(days=2)
        pending.end_date_time = self.end + timedelta(days=2)
        pending.save()
        awaiting = self.create_booking()
        response = self.client_for(self.admin).patch(
            reverse("bulk-bookings"),
            {"booking_ids": [pending.id, awaiting.id], "action": "APPROVE"},
            format="json",
        )
        self.assertEqual(response.status_code, 400)
        pending.refresh_from_db()
        self.assertEqual(pending.status, BookingStatus.PENDING)

    def test_turning_off_venue_setting_keeps_existing_requests_actionable(self):
        booking = self.create_booking()
        self.venue.guarantor_required = False
        self.venue.save()
        update_booking_status(booking, BookingStatusAction.GUARANTEE, self.guarantor)
        booking.refresh_from_db()
        self.assertEqual(booking.status, BookingStatus.PENDING)

    def test_analytics_counts_awaiting_guarantee(self):
        past_start = timezone.now() - timedelta(hours=3)
        Booking.objects.create(
            title="Old",
            booker=self.booker,
            guarantor=self.guarantor,
            venue=self.venue,
            start_date_time=past_start,
            end_date_time=past_start + timedelta(hours=1),
            status=BookingStatus.AWAITING_GUARANTEE,
            form_response_data=[],
        )
        analytics = get_booking_analytics(self.organization, "past", 1)
        self.assertEqual(analytics["venue_breakdown"][0]["awaiting_guarantee_count"], 1)

    def test_booking_made_outside_the_api_defaults_to_pending(self):
        ## e.g. added through the Django admin site, with no guarantor
        booking = Booking.objects.create(
            title="Admin-made",
            booker=self.booker,
            venue=self.venue,
            start_date_time=self.start,
            end_date_time=self.end,
            form_response_data=[],
        )
        self.assertEqual(booking.status, BookingStatus.PENDING)
