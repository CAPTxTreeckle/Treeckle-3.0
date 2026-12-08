from datetime import timedelta

from django.test import TestCase, TransactionTestCase
from django.db import connection, connections, transaction
from unittest import skipUnless
from unittest.mock import patch
from concurrent.futures import ThreadPoolExecutor
from threading import Event
from time import monotonic, sleep
from django.utils import timezone

from organizations.models import Organization
from users.models import Role, User
from venues.models import Venue, VenueCategory

from .logic import (
    DateTimeInterval,
    create_bookings,
    get_booking_analytics,
    get_valid_new_date_time_intervals,
    update_booking_status,
    bulk_update_booking_status,
)
from treeckle.common.exceptions import BadRequest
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

    def test_approval_rejects_only_overlapping_pending_occurrences(self):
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
