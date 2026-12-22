from datetime import datetime, timedelta

from django.core import mail
from django.test import TestCase, TransactionTestCase
from django.db import connection, connections, transaction
from unittest import skipUnless
from unittest.mock import patch
from concurrent.futures import ThreadPoolExecutor
from threading import Event
from time import monotonic, sleep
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

from .logic import (
    LOCAL_TIMEZONE,
    DateTimeInterval,
    create_bookings,
    get_booking_analytics,
    get_valid_new_date_time_intervals,
    update_booking_status,
    bulk_update_booking_status,
)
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

    def create_booking(self, status=BookingStatus.AWAITING_GUARANTEE, guaranteed=None):
        return Booking.objects.create(
            title="Band practice",
            booker=self.booker,
            guarantor=self.guarantor,
            ## pending/approved bookings got there by being guaranteed
            guaranteed=(
                status in (BookingStatus.PENDING, BookingStatus.APPROVED)
                if guaranteed is None
                else guaranteed
            ),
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

    def test_decline_moves_to_declined(self):
        booking = self.create_booking()
        response = self.patch_action(
            booking, self.guarantor, BookingStatusAction.DECLINE
        )
        self.assertEqual(response.status_code, 200, response.content)
        booking.refresh_from_db()
        self.assertEqual(booking.status, BookingStatus.DECLINED)
        ## the booker is told it was declined, cc the guarantor only
        self.assertIn("declined by your guarantor", mail.outbox[-1].subject)
        self.assertIn("declined by your guarantor", mail.outbox[-1].body)
        self.assertEqual(mail.outbox[-1].cc, ["guarantor@example.com"])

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

    def test_approval_auto_rejects_clashing_unguaranteed_bookings(self):
        approved = self.create_booking(status=BookingStatus.PENDING)
        clashing = self.create_booking()
        clashing_pending = self.create_booking(status=BookingStatus.PENDING)
        later = self.create_booking()
        later.start_date_time = self.end  ## touching, not overlapping
        later.end_date_time = self.end + timedelta(hours=1)
        later.save()

        response = self.patch_action(approved, self.admin, BookingStatusAction.APPROVE)

        self.assertEqual(response.status_code, 200, response.content)
        self.assertEqual(
            sorted(b["id"] for b in response.json()),
            sorted([approved.id, clashing.id, clashing_pending.id]),
        )
        for booking, status in (
            (clashing, BookingStatus.REJECTED),
            ## guaranteed clashes can't be approved either, so they go too
            (clashing_pending, BookingStatus.REJECTED),
            (later, BookingStatus.AWAITING_GUARANTEE),
        ):
            booking.refresh_from_db()
            self.assertEqual(booking.status, status)
        ## both rejected bookers are told; the never-guaranteed one only
        ## copies its guarantor, the guaranteed one copies the admins too
        rejected_mail = [m for m in mail.outbox if "rejected" in m.subject]
        self.assertEqual(len(rejected_mail), 2)
        self.assertIn(["guarantor@example.com"], [m.cc for m in rejected_mail])

    def test_guarantor_told_why_when_slot_was_approved_for_another_booking(self):
        ## reachable when an unguaranteed request was revoked back to its
        ## guarantor after another booking took the slot
        self.create_booking(status=BookingStatus.APPROVED)
        clashing = self.create_booking()
        with self.assertRaises(BadRequest) as raised:
            update_booking_status(
                clashing, BookingStatusAction.GUARANTEE, self.guarantor
            )
        self.assertIn("already been approved", str(raised.exception.detail))
        self.assertIn("decline", str(raised.exception.detail))
        clashing.refresh_from_db()
        self.assertEqual(clashing.status, BookingStatus.AWAITING_GUARANTEE)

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
        self.assertIn("rejected by an admin", mail.outbox[0].subject)

    def test_final_decision_cc_guarantor_and_admins(self):
        BookingNotificationSubscription.objects.create(
            name="Admin", email="notify@example.com", venue=self.venue
        )
        ## revoke first: once a slot is approved, revoking a clashing one is refused
        for status, action, outcome in (
            (BookingStatus.APPROVED, BookingStatusAction.REVOKE, "revoked"),
            (BookingStatus.PENDING, BookingStatusAction.REJECT, "rejected by an admin"),
            (BookingStatus.PENDING, BookingStatusAction.APPROVE, "approved"),
        ):
            mail.outbox.clear()
            booking = self.create_booking(status=status)
            response = self.patch_action(booking, self.admin, action)
            self.assertEqual(response.status_code, 200, response.content)
            self.assertEqual(len(mail.outbox), 1)
            self.assertEqual(
                sorted(mail.outbox[0].cc),
                ["guarantor@example.com", "notify@example.com"],
            )
            self.assertIn(outcome, mail.outbox[0].subject)
            ## each case uses the same slot; a leftover waiting booking would
            ## be rejected by the next approval and send a second email
            booking.delete()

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

    def test_list_hides_guarantor_and_form_data_from_outsiders(self):
        booking = self.create_booking()
        booking.form_response_data = [{"answer": "secret"}]
        booking.save()
        params = {"guarantor_id": self.guarantor.id, "full_details": True}
        for user, visible in (
            (self.stranger, False),
            (self.booker, True),
            (self.guarantor, True),
            (self.admin, True),
        ):
            response = self.client_for(user).get(reverse("bookings"), params)
            self.assertEqual(response.status_code, 200)
            [data] = response.json()
            self.assertEqual(data["guarantor"] is not None, visible, user.email)
            self.assertEqual("formResponseData" in data, visible, user.email)

    def other_org_user(self, role=Role.ADMIN):
        other_org = Organization.objects.create(name="Other Org")
        return User.objects.create(
            organization=other_org, name="Other", email="other@example.com", role=role
        )

    def test_admin_cannot_single_update_other_organizations_booking(self):
        booking = self.create_booking(status=BookingStatus.PENDING)
        response = self.patch_action(
            booking, self.other_org_user(), BookingStatusAction.APPROVE
        )
        self.assertNotEqual(response.status_code, 200)
        booking.refresh_from_db()
        self.assertEqual(booking.status, BookingStatus.PENDING)

    def test_guarantor_id_filter_cannot_reach_other_organization(self):
        self.create_booking()
        response = self.client_for(self.other_org_user(Role.RESIDENT)).get(
            reverse("bookings"), {"guarantor_id": self.guarantor.id}
        )
        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.json(), [])

    def test_guarantor_email_is_matched_case_insensitively(self):
        response = self.post_booking("  GUARANTOR@Example.COM ")
        self.assertEqual(response.status_code, 201, response.content)
        self.assertEqual(Booking.objects.get().guarantor, self.guarantor)

    def test_booker_cannot_be_own_guarantor_with_different_case(self):
        response = self.post_booking("Booker@Example.com")
        self.assertEqual(response.status_code, 400)
        self.assertFalse(Booking.objects.exists())

    def test_stranger_cannot_decline(self):
        booking = self.create_booking()
        response = self.patch_action(
            booking, self.stranger, BookingStatusAction.DECLINE
        )
        self.assertEqual(response.status_code, 404)
        booking.refresh_from_db()
        self.assertEqual(booking.status, BookingStatus.AWAITING_GUARANTEE)

    def test_booker_cannot_guarantee_own_booking(self):
        booking = self.create_booking()
        response = self.patch_action(
            booking, self.booker, BookingStatusAction.GUARANTEE
        )
        self.assertEqual(response.status_code, 403)
        booking.refresh_from_db()
        self.assertEqual(booking.status, BookingStatus.AWAITING_GUARANTEE)

    def test_admin_cannot_guarantee_on_guarantors_behalf(self):
        booking = self.create_booking()
        response = self.patch_action(booking, self.admin, BookingStatusAction.GUARANTEE)
        self.assertEqual(response.status_code, 403)

    def test_guarantor_cannot_approve_reject_or_revoke(self):
        for status, action in (
            (BookingStatus.PENDING, BookingStatusAction.APPROVE),
            (BookingStatus.PENDING, BookingStatusAction.REJECT),
            (BookingStatus.APPROVED, BookingStatusAction.REVOKE),
        ):
            booking = self.create_booking(status=status)
            response = self.patch_action(booking, self.guarantor, action)
            self.assertEqual(response.status_code, 403, action)
            booking.refresh_from_db()
            self.assertEqual(booking.status, status)
            booking.delete()

    def test_revoked_booking_keeps_its_guarantee(self):
        booking = self.create_booking(status=BookingStatus.APPROVED)
        response = self.patch_action(booking, self.admin, BookingStatusAction.REVOKE)
        self.assertEqual(response.status_code, 200, response.content)
        booking.refresh_from_db()
        self.assertEqual(booking.status, BookingStatus.PENDING)
        ## the guarantor already vouched, so they can't take it back now
        response = self.patch_action(
            booking, self.guarantor, BookingStatusAction.DECLINE
        )
        self.assertEqual(response.status_code, 400)

    def test_admin_cannot_skip_guarantor_by_rejecting_then_approving(self):
        booking = self.create_booking()
        self.patch_action(booking, self.admin, BookingStatusAction.REJECT)
        response = self.patch_action(booking, self.admin, BookingStatusAction.APPROVE)
        self.assertEqual(response.status_code, 400)
        booking.refresh_from_db()
        self.assertEqual(booking.status, BookingStatus.REJECTED)

    def test_revoking_admin_rejection_returns_it_to_the_guarantor(self):
        booking = self.create_booking()
        self.patch_action(booking, self.admin, BookingStatusAction.REJECT)
        mail.outbox.clear()
        response = self.patch_action(booking, self.admin, BookingStatusAction.REVOKE)
        self.assertEqual(response.status_code, 200, response.content)
        booking.refresh_from_db()
        self.assertEqual(booking.status, BookingStatus.AWAITING_GUARANTEE)
        self.assertIn("revoked", mail.outbox[0].subject)
        self.assertIn("guarantor@example.com", mail.outbox[0].cc)
        ## the guarantor can act on it again
        response = self.patch_action(
            booking, self.guarantor, BookingStatusAction.GUARANTEE
        )
        self.assertEqual(response.status_code, 200, response.content)

    def test_revoke_to_guarantor_refused_when_slot_since_approved(self):
        ## admin rejects before a guarantee, then approves a rival for the slot
        booking = self.create_booking()
        self.patch_action(booking, self.admin, BookingStatusAction.REJECT)
        rival = self.create_booking(status=BookingStatus.PENDING)
        self.patch_action(rival, self.admin, BookingStatusAction.APPROVE)
        mail.outbox.clear()
        response = self.patch_action(booking, self.admin, BookingStatusAction.REVOKE)
        self.assertEqual(response.status_code, 400)
        self.assertIn("return booking to its guarantor", str(response.content))
        booking.refresh_from_db()
        self.assertEqual(booking.status, BookingStatus.REJECTED)
        self.assertEqual(mail.outbox, [])

    def test_admin_cannot_change_a_guarantor_declined_booking(self):
        booking = self.create_booking()
        self.patch_action(booking, self.guarantor, BookingStatusAction.DECLINE)
        mail.outbox.clear()
        for action in (
            BookingStatusAction.APPROVE,
            BookingStatusAction.REVOKE,
            BookingStatusAction.REJECT,
        ):
            response = self.patch_action(booking, self.admin, action)
            self.assertEqual(response.status_code, 400, action)
            self.assertIn("guarantor declined", str(response.content))
        response = self.client_for(self.admin).patch(
            reverse("bulk-bookings"),
            {"booking_ids": [booking.id], "action": "APPROVE"},
            format="json",
        )
        self.assertEqual(response.status_code, 400)
        booking.refresh_from_db()
        self.assertEqual(booking.status, BookingStatus.DECLINED)
        self.assertEqual(mail.outbox, [])

    def test_declined_booking_is_listed_and_filterable_and_booker_can_cancel(self):
        booking = self.create_booking()
        self.patch_action(booking, self.guarantor, BookingStatusAction.DECLINE)
        self.create_booking()  ## still awaiting, must not match the filter
        response = self.client_for(self.admin).get(
            reverse("bookings"), {"statuses": "DECLINED"}
        )
        self.assertEqual([b["id"] for b in response.json()], [booking.id])
        self.assertEqual(response.json()[0]["status"], "DECLINED")
        response = self.patch_action(booking, self.booker, BookingStatusAction.CANCEL)
        self.assertEqual(response.status_code, 200, response.content)

    def test_guaranteed_then_rejected_can_still_be_approved(self):
        booking = self.create_booking()
        self.patch_action(booking, self.guarantor, BookingStatusAction.GUARANTEE)
        self.patch_action(booking, self.admin, BookingStatusAction.REJECT)
        response = self.patch_action(booking, self.admin, BookingStatusAction.APPROVE)
        self.assertEqual(response.status_code, 200, response.content)
        booking.refresh_from_db()
        self.assertEqual(booking.status, BookingStatus.APPROVED)

    def test_bulk_approve_cannot_skip_guarantor_after_rejection(self):
        booking = self.create_booking(status=BookingStatus.REJECTED)
        response = self.client_for(self.admin).patch(
            reverse("bulk-bookings"),
            {"booking_ids": [booking.id], "action": "APPROVE"},
            format="json",
        )
        self.assertEqual(response.status_code, 400)
        booking.refresh_from_db()
        self.assertEqual(booking.status, BookingStatus.REJECTED)

    def test_guarantor_sees_form_answers_on_single_booking(self):
        booking = self.create_booking()
        booking.form_response_data = [{"answer": "secret"}]
        booking.save()
        url = reverse("single-booking", args=[booking.id])
        response = self.client_for(self.guarantor).get(url)
        self.assertEqual(response.status_code, 200)
        ## 404, not 403: strangers aren't told the booking exists
        self.assertEqual(self.client_for(self.stranger).get(url).status_code, 404)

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


class BookingCreationClashTests(TestCase):
    def setUp(self):
        self.organization = Organization.objects.create(name="Repeat tests")
        self.user = User.objects.create(
            organization=self.organization,
            name="Booker",
            email="repeat@example.com",
            role=Role.RESIDENT,
        )
        category = VenueCategory.objects.create(
            organization=self.organization, name="Hall"
        )
        self.venue = Venue.objects.create(
            organization=self.organization,
            name="Hall",
            category=category,
            form_field_data=[],
        )
        self.start = (timezone.now() + timedelta(days=7)).replace(
            hour=10, minute=0, second=0, microsecond=0
        )
        self.slots = [
            DateTimeInterval(
                self.start + timedelta(weeks=i),
                self.start + timedelta(weeks=i, hours=1),
            )
            for i in range(3)
        ]

    def existing(self, slot, status=BookingStatus.APPROVED):
        return Booking.objects.create(
            title="Existing",
            booker=self.user,
            venue=self.venue,
            start_date_time=slot.start,
            end_date_time=slot.end,
            status=status,
            form_response_data=[],
        )

    def submit(self, slots=None):
        return create_bookings(
            title="Repeat",
            booker=self.user,
            venue=self.venue,
            new_date_time_intervals=self.slots if slots is None else slots,
            form_response_data=[],
        )

    def test_late_approved_clash_rejects_every_date_without_partial_creation(self):
        self.existing(self.slots[-1])
        with self.assertRaisesMessage(BadRequest, "No bookings were created"):
            self.submit()
        self.assertEqual(Booking.objects.count(), 1)
        self.assertFalse(Booking.objects.filter(title="Repeat").exists())

    def test_overlapping_requested_dates_rejects_every_date(self):
        overlapping = DateTimeInterval(
            self.start + timedelta(minutes=30), self.start + timedelta(hours=2)
        )
        with self.assertRaises(BadRequest):
            self.submit([self.slots[0], overlapping, self.slots[-1]])
        self.assertEqual(Booking.objects.count(), 0)

    def test_duplicate_requested_dates_are_not_silently_removed(self):
        with self.assertRaises(BadRequest):
            self.submit([self.slots[0], self.slots[0]])
        self.assertEqual(Booking.objects.count(), 0)

    def test_touching_endpoints_are_allowed(self):
        self.existing(
            DateTimeInterval(self.slots[0].end, self.slots[0].end + timedelta(hours=1))
        )
        self.assertEqual(len(self.submit()), 3)

    def test_pending_requests_do_not_block_a_new_series(self):
        self.existing(self.slots[1], BookingStatus.PENDING)
        self.assertEqual(len(self.submit()), 3)
        self.assertEqual(
            Booking.objects.filter(status=BookingStatus.PENDING).count(), 4
        )

    def test_nested_legacy_approved_requests_cannot_hide_a_clash(self):
        self.existing(
            DateTimeInterval(
                self.slots[1].start - timedelta(hours=1),
                self.slots[1].start + timedelta(hours=3),
            ),
            BookingStatus.APPROVED,
        )
        self.existing(
            DateTimeInterval(
                self.slots[1].start - timedelta(minutes=30),
                self.slots[1].start - timedelta(minutes=15),
            ),
            BookingStatus.APPROVED,
        )
        with self.assertRaises(BadRequest):
            self.submit()
        self.assertEqual(Booking.objects.count(), 2)

    def test_touching_pending_endpoints_are_allowed(self):
        self.existing(
            DateTimeInterval(self.slots[0].end, self.slots[0].end + timedelta(hours=1)),
            BookingStatus.PENDING,
        )
        self.assertEqual(len(self.submit()), 3)

    def test_rejected_and_cancelled_bookings_do_not_block(self):
        self.existing(self.slots[0], BookingStatus.REJECTED)
        self.existing(self.slots[1], BookingStatus.CANCELLED)
        self.assertEqual(len(self.submit()), 3)

    def test_all_valid_dates_are_created_from_a_generator(self):
        self.assertEqual(len(self.submit(iter(self.slots))), 3)

    def test_empty_generator_creates_nothing(self):
        self.assertEqual(self.submit(iter([])), [])

    def test_restored_draft_with_one_past_date_rejects_every_booking(self):
        past = DateTimeInterval(
            self.start - timedelta(days=14),
            self.start - timedelta(days=14) + timedelta(hours=1),
        )
        with self.assertRaisesMessage(BadRequest, "in the past"):
            self.submit([self.slots[0], past, self.slots[-1]])
        self.assertEqual(Booking.objects.count(), 0)

    def test_interval_validation_accepts_generators_and_empty_iterables(self):
        self.assertEqual(
            get_valid_new_date_time_intervals(self.venue, iter(self.slots)), self.slots
        )
        self.assertEqual(get_valid_new_date_time_intervals(self.venue, iter([])), [])

    def test_approval_cannot_resurrect_a_cancelled_booking_from_a_stale_object(self):
        stale = self.existing(self.slots[0], BookingStatus.PENDING)
        Booking.objects.filter(pk=stale.pk).update(status=BookingStatus.CANCELLED)
        self.user.role = Role.ADMIN
        with self.assertRaisesMessage(BadRequest, "cancelled"):
            update_booking_status(stale, BookingStatusAction.APPROVE, self.user)
        stale.refresh_from_db()
        self.assertEqual(stale.status, BookingStatus.CANCELLED)

    def test_approving_a_stale_already_approved_booking_is_rejected(self):
        stale = self.existing(self.slots[0], BookingStatus.PENDING)
        Booking.objects.filter(pk=stale.pk).update(status=BookingStatus.APPROVED)
        self.user.role = Role.ADMIN
        with self.assertRaisesMessage(BadRequest, "already been approved"):
            update_booking_status(stale, BookingStatusAction.APPROVE, self.user)

    def test_bulk_status_changes_across_venues_still_succeed(self):
        second = Venue.objects.create(
            organization=self.organization,
            name="Second",
            category=self.venue.category,
            form_field_data=[],
        )
        first_booking = self.existing(self.slots[0], BookingStatus.PENDING)
        second_booking = self.existing(self.slots[1], BookingStatus.PENDING)
        second_booking.venue = second
        second_booking.save(update_fields=["venue"])
        self.user.role = Role.ADMIN
        updated, _ = bulk_update_booking_status(
            [second_booking.pk, first_booking.pk],
            BookingStatusAction.APPROVE,
            self.user,
        )
        self.assertEqual(len(updated), 2)
        self.assertTrue(
            all(booking.status == BookingStatus.APPROVED for booking in updated)
        )

    def test_bulk_approval_of_overlapping_bookings_is_refused(self):
        first = self.existing(self.slots[0], BookingStatus.PENDING)
        overlapping = self.existing(
            DateTimeInterval(
                self.slots[0].start + timedelta(minutes=30),
                self.slots[0].end + timedelta(minutes=30),
            ),
            BookingStatus.PENDING,
        )
        overlapping.title = "Overlapping"
        overlapping.save(update_fields=["title"])
        separate = self.existing(self.slots[1], BookingStatus.PENDING)
        self.user.role = Role.ADMIN
        with self.assertRaises(BadRequest) as raised:
            bulk_update_booking_status(
                [first.pk, overlapping.pk, separate.pk],
                BookingStatusAction.APPROVE,
                self.user,
            )
        ## both overlapping bookings are named; the separate one is not
        detail = str(raised.exception.detail)
        self.assertIn('"Existing"', detail)
        self.assertIn('"Overlapping"', detail)
        self.assertEqual(detail.count(" at Hall,"), 2)
        ## nothing in the batch changed
        for booking in (first, overlapping, separate):
            booking.refresh_from_db()
            self.assertEqual(booking.status, BookingStatus.PENDING)

    def test_bulk_approval_allows_adjacent_bookings(self):
        first = self.existing(self.slots[0], BookingStatus.PENDING)
        adjacent = self.existing(
            DateTimeInterval(self.slots[0].end, self.slots[0].end + timedelta(hours=1)),
            BookingStatus.PENDING,
        )
        self.user.role = Role.ADMIN
        updated, _ = bulk_update_booking_status(
            [first.pk, adjacent.pk], BookingStatusAction.APPROVE, self.user
        )
        self.assertEqual(
            {booking.status for booking in updated}, {BookingStatus.APPROVED}
        )

    def test_bulk_rejection_of_overlapping_bookings_still_works(self):
        bookings = [
            self.existing(self.slots[0], BookingStatus.PENDING) for _ in range(2)
        ]
        self.user.role = Role.ADMIN
        updated, _ = bulk_update_booking_status(
            [booking.pk for booking in bookings],
            BookingStatusAction.REJECT,
            self.user,
        )
        self.assertEqual(
            {booking.status for booking in updated}, {BookingStatus.REJECTED}
        )

    def test_returning_to_pending_rechecks_approved_occupancy(self):
        self.user.role = Role.ADMIN
        target = self.existing(self.slots[0], BookingStatus.REJECTED)
        self.existing(self.slots[0], BookingStatus.APPROVED)
        with self.assertRaisesMessage(BadRequest, "clashes"):
            update_booking_status(target, BookingStatusAction.REVOKE, self.user)
        target.refresh_from_db()
        self.assertEqual(target.status, BookingStatus.REJECTED)

    def test_returning_to_pending_allows_overlapping_pending_requests(self):
        self.user.role = Role.ADMIN
        target = self.existing(self.slots[0], BookingStatus.REJECTED)
        self.existing(self.slots[0], BookingStatus.PENDING)
        update_booking_status(target, BookingStatusAction.REVOKE, self.user)
        target.refresh_from_db()
        self.assertEqual(target.status, BookingStatus.PENDING)

    def test_returning_to_pending_allows_its_own_slot_and_adjacent_bookings(self):
        self.user.role = Role.ADMIN
        target = self.existing(self.slots[0], BookingStatus.APPROVED)
        self.existing(
            DateTimeInterval(
                target.end_date_time, target.end_date_time + timedelta(hours=1)
            ),
            BookingStatus.PENDING,
        )
        update_booking_status(target, BookingStatusAction.REVOKE, self.user)
        target.refresh_from_db()
        self.assertEqual(target.status, BookingStatus.PENDING)

    def test_approval_rejects_only_overlapping_pending_bookings(self):
        competing = [self.existing(slot, BookingStatus.PENDING) for slot in self.slots]
        winner = self.existing(self.slots[0], BookingStatus.PENDING)
        self.user.role = Role.ADMIN
        updated, _ = update_booking_status(
            winner, BookingStatusAction.APPROVE, self.user
        )
        winner.refresh_from_db()
        for booking in competing:
            booking.refresh_from_db()
        self.assertEqual(winner.status, BookingStatus.APPROVED)
        self.assertEqual(competing[0].status, BookingStatus.REJECTED)
        self.assertEqual(competing[1].status, BookingStatus.PENDING)
        self.assertEqual(competing[2].status, BookingStatus.PENDING)
        self.assertEqual(
            {booking.pk for booking in updated}, {winner.pk, competing[0].pk}
        )


@skipUnless(connection.vendor == "postgresql", "Requires PostgreSQL row locking")
class BookingConcurrencyTests(TransactionTestCase):
    setUp = BookingCreationClashTests.setUp
    existing = BookingCreationClashTests.existing
    submit = BookingCreationClashTests.submit

    def race(self, first_action, second_action, before_release=None):
        first_done = Event()
        release_first = Event()
        second_ready = Event()
        second_pid = []

        def first():
            try:
                with transaction.atomic():
                    result = first_action()
                    first_done.set()
                    if not release_first.wait(8):
                        raise AssertionError(
                            "Timed out waiting to release first transaction"
                        )
                    return result
            finally:
                connections.close_all()

        def second():
            try:
                connection.ensure_connection()
                second_pid.append(connection.connection.get_backend_pid())
                second_ready.set()
                try:
                    return second_action()
                except BadRequest:
                    return "clash"
            finally:
                connections.close_all()

        with ThreadPoolExecutor(max_workers=2) as pool:
            initial = pool.submit(first)
            contender = None
            try:
                self.assertTrue(first_done.wait(8))
                contender = pool.submit(second)
                self.assertTrue(second_ready.wait(8))
                deadline = monotonic() + 5
                waiting = False
                while monotonic() < deadline and not contender.done():
                    with connection.cursor() as cursor:
                        cursor.execute(
                            "SELECT wait_event_type FROM pg_stat_activity WHERE pid = %s",
                            [second_pid[0]],
                        )
                        row = cursor.fetchone()
                    if row and row[0] == "Lock":
                        waiting = True
                        break
                    sleep(0.01)
                self.assertTrue(
                    waiting,
                    "Competing request must wait for the active venue transaction",
                )
            finally:
                if before_release is not None:
                    before_release()
                release_first.set()
            return initial.result(timeout=8), contender.result(timeout=8)

    def test_simultaneous_submissions_can_create_overlapping_pending_series(self):
        first, second = self.race(
            lambda: len(self.submit()), lambda: len(self.submit())
        )
        self.assertEqual(first, 3)
        self.assertEqual(second, 3)
        self.assertEqual(Booking.objects.count(), 6)

    def test_approval_and_submission_cannot_create_overlapping_active_requests(self):
        existing = self.existing(self.slots[1], BookingStatus.REJECTED)
        self.user.role = Role.ADMIN
        _, second = self.race(
            lambda: update_booking_status(
                existing, BookingStatusAction.APPROVE, self.user
            ),
            lambda: len(self.submit()),
        )
        self.assertEqual(second, "clash")
        self.assertEqual(Booking.objects.count(), 1)

    def test_submission_waits_for_cancellation_before_rechecking_availability(self):
        existing = self.existing(self.slots[1], BookingStatus.PENDING)
        _, second = self.race(
            lambda: update_booking_status(
                existing, BookingStatusAction.CANCEL, self.user
            ),
            lambda: len(self.submit()),
        )
        self.assertEqual(second, 3)
        self.assertEqual(
            Booking.objects.filter(status=BookingStatus.PENDING).count(), 3
        )

    def test_simultaneous_approvals_cannot_approve_two_overlapping_requests(self):
        first_booking = self.existing(self.slots[0], BookingStatus.PENDING)
        second_booking = self.existing(self.slots[0], BookingStatus.PENDING)
        self.user.role = Role.ADMIN
        _, second = self.race(
            lambda: update_booking_status(
                first_booking, BookingStatusAction.APPROVE, self.user
            ),
            lambda: update_booking_status(
                second_booking, BookingStatusAction.APPROVE, self.user
            ),
        )
        self.assertEqual(second, "clash")
        self.assertEqual(
            Booking.objects.filter(status=BookingStatus.APPROVED).count(), 1
        )

    def test_time_is_revalidated_after_waiting_for_a_venue_lock(self):
        expired = Event()
        with patch(
            "bookings.logic.timezone.now",
            side_effect=lambda: (
                self.start + timedelta(hours=2)
                if expired.is_set()
                else self.start - timedelta(days=1)
            ),
        ):
            _, second = self.race(
                lambda: Venue.objects.select_for_update().get(pk=self.venue.pk).pk,
                lambda: len(self.submit()),
                before_release=expired.set,
            )
        self.assertEqual(second, "clash")
        self.assertEqual(Booking.objects.count(), 0)

    def test_concurrent_bulk_updates_across_two_venues_both_complete(self):
        second_venue = Venue.objects.create(
            organization=self.organization,
            name="Second bulk venue",
            category=self.venue.category,
            form_field_data=[],
        )
        first_a = self.existing(self.slots[0], BookingStatus.PENDING)
        first_b = self.existing(self.slots[0], BookingStatus.PENDING)
        first_b.venue = second_venue
        first_b.save(update_fields=["venue"])
        second_b = self.existing(self.slots[1], BookingStatus.PENDING)
        second_b.venue = second_venue
        second_b.save(update_fields=["venue"])
        second_a = self.existing(self.slots[1], BookingStatus.PENDING)
        self.user.role = Role.ADMIN
        first, second = self.race(
            lambda: len(
                bulk_update_booking_status(
                    [first_a.pk, first_b.pk], BookingStatusAction.APPROVE, self.user
                )[0]
            ),
            lambda: len(
                bulk_update_booking_status(
                    [second_b.pk, second_a.pk], BookingStatusAction.APPROVE, self.user
                )[0]
            ),
        )
        self.assertEqual((first, second), (2, 2))
        self.assertEqual(
            Booking.objects.filter(status=BookingStatus.APPROVED).count(), 4
        )

    def test_requeuing_and_a_new_series_can_coexist_as_pending(self):
        target = self.existing(self.slots[1], BookingStatus.REJECTED)
        self.user.role = Role.ADMIN
        first, second = self.race(
            lambda: len(self.submit()),
            lambda: update_booking_status(
                target, BookingStatusAction.REVOKE, self.user
            ),
        )
        self.assertEqual(first, 3)
        self.assertNotEqual(second, "clash")
        target.refresh_from_db()
        self.assertEqual(target.status, BookingStatus.PENDING)
        self.assertEqual(
            Booking.objects.filter(status=BookingStatus.PENDING).count(), 4
        )
