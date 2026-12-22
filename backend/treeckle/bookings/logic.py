from calendar import monthrange
from typing import Iterable, Sequence, Optional
from datetime import date, datetime, time, timedelta, timezone as datetime_timezone
from collections import namedtuple

from django.db.models import QuerySet
from django.db.models.functions import TruncDate
from django.db import transaction
from django.utils import timezone

from rest_framework.exceptions import PermissionDenied

from treeckle.common.constants import (
    ID,
    CREATED_AT,
    UPDATED_AT,
    TITLE,
    VENUE,
    BOOKER,
    START_DATE_TIME,
    END_DATE_TIME,
    STATUS,
    FORM_RESPONSE_DATA,
    DATE_TIME_FORMAT,
)
from treeckle.common.exceptions import BadRequest
from treeckle.common.parsers import parse_datetime_to_ms_timestamp
from organizations.models import Organization
from users.logic import user_to_json
from users.models import User, Role
from venues.models import Venue
from venues.logic import venue_to_json
from .models import Booking, BookingStatusAction, BookingStatus

DateTimeInterval = namedtuple(
    "DateTimeInterval", ["start", "end", "is_new"], defaults=[True]
)

## bookings are not allowed from 12am to 7am local (Singapore) time
LOCAL_TIMEZONE = datetime_timezone(timedelta(hours=8))
BLOCKED_END_TIME = time(hour=7)


def is_intersecting(interval_A: DateTimeInterval, interval_B: DateTimeInterval) -> bool:
    return not (
        interval_A.end <= interval_B.start or interval_A.start >= interval_B.end
    )


def overlaps_blocked_hours(date_time_interval: DateTimeInterval) -> bool:
    start = date_time_interval.start.astimezone(LOCAL_TIMEZONE)
    end = date_time_interval.end.astimezone(LOCAL_TIMEZONE)

    day = start.date()
    while day <= end.date():
        blocked_interval = DateTimeInterval(
            datetime.combine(day, time.min, tzinfo=LOCAL_TIMEZONE),
            datetime.combine(day, BLOCKED_END_TIME, tzinfo=LOCAL_TIMEZONE),
        )
        if is_intersecting(blocked_interval, DateTimeInterval(start, end)):
            return True
        day += timedelta(days=1)

    return False


def get_non_overlapping_date_time_intervals(
    date_time_intervals: Iterable[DateTimeInterval],
) -> Sequence[DateTimeInterval]:
    sorted_date_time_intervals = sorted(date_time_intervals)

    non_overlapping_date_time_intervals = []

    for date_time_interval in sorted_date_time_intervals:
        while non_overlapping_date_time_intervals and is_intersecting(
            non_overlapping_date_time_intervals[-1], date_time_interval
        ):
            if date_time_interval.is_new:
                ## does not go to else clause
                break

            non_overlapping_date_time_intervals.pop()
        else:
            ## only adds non-overlapping intervals
            non_overlapping_date_time_intervals.append(date_time_interval)

    return non_overlapping_date_time_intervals


def booking_to_json(
    booking: Booking, full_details: bool = False, include_comments: bool = False
):
    data = {
        ID: booking.id,
        CREATED_AT: parse_datetime_to_ms_timestamp(booking.created_at),
        UPDATED_AT: parse_datetime_to_ms_timestamp(booking.updated_at),
        TITLE: booking.title,
        BOOKER: user_to_json(booking.booker),
        "guarantor": booking.guarantor and user_to_json(booking.guarantor),
        VENUE: venue_to_json(booking.venue, full_details=False),
        START_DATE_TIME: parse_datetime_to_ms_timestamp(booking.start_date_time),
        END_DATE_TIME: parse_datetime_to_ms_timestamp(booking.end_date_time),
        STATUS: booking.status,
    }

    if full_details:
        data.update(
            {
                FORM_RESPONSE_DATA: booking.form_response_data,
            }
        )

    # if include_comments:
    #     booking_comments = get_booking_comments(booking=booking).select_related(
    #         "comment__commenter__organization", "booking"
    #     )

    #     data.update(
    #         {
    #             COMMENTS: [
    #                 booking_comment_to_json(comment) for comment in booking_comments
    #             ]
    #         }
    #     )

    return data


def get_bookings(*args, **kwargs) -> QuerySet[Booking]:
    return Booking.objects.filter(*args, **kwargs)


def get_requested_bookings(
    organization: Organization,
    user_id: Optional[int],
    venue_id: Optional[int],
    start_date_time: datetime,
    end_date_time: datetime,
    statuses: Optional[Iterable[BookingStatus]],
    venue_name: Optional[str] = None,
    title: Optional[str] = None,
    match_start_date_time: bool = False,
    guarantor_id: Optional[int] = None,
) -> QuerySet[Booking]:
    filtered_bookings = get_bookings(venue__organization=organization)

    if match_start_date_time:
        filtered_bookings = filtered_bookings.annotate(
            booking_start_date=TruncDate("start_date_time", tzinfo=LOCAL_TIMEZONE)
        ).filter(
            booking_start_date__gte=start_date_time.date(),
            booking_start_date__lt=end_date_time.date(),
        )
    else:
        filtered_bookings = filtered_bookings.exclude(
            end_date_time__lte=start_date_time
        ).exclude(start_date_time__gte=end_date_time)

    if user_id is not None:
        filtered_bookings = filtered_bookings.filter(booker_id=user_id)

    if guarantor_id is not None:
        filtered_bookings = filtered_bookings.filter(guarantor_id=guarantor_id)

    if venue_id is not None:
        filtered_bookings = filtered_bookings.filter(venue_id=venue_id)

    if venue_name is not None:
        filtered_bookings = filtered_bookings.filter(venue__name__iexact=venue_name)

    if title is not None:
        filtered_bookings = filtered_bookings.filter(title__icontains=title)

    if statuses is not None:
        filtered_bookings = filtered_bookings.filter(status__in=statuses)

    return filtered_bookings.select_related(
        "booker__organization",
        "booker__profile_image",
        "guarantor__organization",
        "guarantor__profile_image",
        "venue",
    )


def add_months_to_date(current_date: date, months: int) -> date:
    month = current_date.month - 1 + months
    year = current_date.year + month // 12
    month = month % 12 + 1
    day = min(current_date.day, monthrange(year, month)[1])
    return date(year, month, day)


def get_booking_date_filter_interval(date_filter: str) -> tuple[datetime, datetime]:
    """Return the Singapore-local half-open interval for an admin date shortcut."""
    today = timezone.now().astimezone(LOCAL_TIMEZONE).date()

    if date_filter == "today":
        start, end = today, today + timedelta(days=1)
    elif date_filter == "tomorrow":
        start, end = today + timedelta(days=1), today + timedelta(days=2)
    elif date_filter == "next3days":
        start, end = today + timedelta(days=1), today + timedelta(days=4)
    elif date_filter == "nextweek":
        start, end = today + timedelta(days=1), today + timedelta(days=8)
    elif date_filter == "next2weeks":
        start, end = today + timedelta(days=1), today + timedelta(days=15)
    elif date_filter == "nextmonth":
        start, end = today + timedelta(days=1), add_months_to_date(
            today, 1
        ) + timedelta(days=1)
    elif date_filter == "next3months":
        start, end = today + timedelta(days=1), add_months_to_date(
            today, 3
        ) + timedelta(days=1)
    elif date_filter == "nextyear":
        start, end = today + timedelta(days=1), add_months_to_date(
            today, 12
        ) + timedelta(days=1)
    elif date_filter == "yesterday":
        start, end = today - timedelta(days=1), today
    elif date_filter == "last3days":
        start, end = today - timedelta(days=3), today
    elif date_filter == "lastweek":
        start, end = today - timedelta(days=7), today
    elif date_filter == "last2weeks":
        start, end = today - timedelta(days=14), today
    elif date_filter == "lastmonth":
        start, end = add_months_to_date(today, -1), today
    elif date_filter == "last3months":
        start, end = add_months_to_date(today, -3), today
    else:  # lastyear
        start, end = add_months_to_date(today, -12), today

    return (
        datetime.combine(start, time.min, tzinfo=LOCAL_TIMEZONE),
        datetime.combine(end, time.min, tzinfo=LOCAL_TIMEZONE),
    )


def get_booking_analytics(
    organization: Organization, direction: str, period_days: int
) -> dict:
    """Return compact, organization-scoped booking analytics for a time window."""
    now = timezone.now()
    duration = timedelta(days=period_days)

    if direction == "past":
        start_date_time, end_date_time = now - duration, now
    else:
        start_date_time, end_date_time = now, now + duration

    bookings = list(
        get_bookings(
            venue__organization=organization,
            start_date_time__gte=start_date_time,
            start_date_time__lt=end_date_time,
        ).select_related("venue")
    )

    venue_breakdown_by_id = {}
    booker_booking_counts = {}

    for booking in bookings:
        booker_booking_counts[booking.booker_id] = (
            booker_booking_counts.get(booking.booker_id, 0) + 1
        )
        venue = booking.venue
        venue_data = venue_breakdown_by_id.setdefault(
            venue.id,
            {
                "venue_id": venue.id,
                "venue_name": venue.name,
                "awaiting_guarantee_count": 0,
                "approved_count": 0,
                "pending_count": 0,
                "rejected_count": 0,
                "declined_count": 0,
                "cancelled_count": 0,
            },
        )
        venue_data[f"{booking.status.lower()}_count"] += 1

    venue_breakdown = sorted(
        venue_breakdown_by_id.values(),
        key=lambda venue: -sum(
            venue[f"{status.lower()}_count"] for status in BookingStatus
        ),
    )
    booker_frequency = [
        {
            "label": "1 booking",
            "count": sum(count == 1 for count in booker_booking_counts.values()),
        },
        {
            "label": "2–3 bookings",
            "count": sum(2 <= count <= 3 for count in booker_booking_counts.values()),
        },
        {
            "label": "4+ bookings",
            "count": sum(count >= 4 for count in booker_booking_counts.values()),
        },
    ]

    return {
        "direction": direction,
        "period_days": period_days,
        "start_date_time": parse_datetime_to_ms_timestamp(start_date_time),
        "end_date_time": parse_datetime_to_ms_timestamp(end_date_time),
        "venue_breakdown": venue_breakdown,
        "unique_bookers": len(booker_booking_counts),
        "booker_frequency": booker_frequency,
    }


def get_valid_new_date_time_intervals(
    venue: Venue, new_date_time_intervals: Iterable[DateTimeInterval]
) -> Sequence[DateTimeInterval]:
    new_date_time_intervals = list(new_date_time_intervals)
    if not new_date_time_intervals:
        return []
    min_start_date_time = min(new_date_time_intervals).start
    max_end_date_time = max(new_date_time_intervals).end

    existing_bookings_within_range = (
        get_bookings(venue=venue, status=BookingStatus.APPROVED)
        .exclude(end_date_time__lte=min_start_date_time)
        .exclude(start_date_time__gte=max_end_date_time)
    )

    existing_date_time_intervals = (
        DateTimeInterval(booking.start_date_time, booking.end_date_time, False)
        for booking in existing_bookings_within_range
    )

    # Preserve the furthest occupied end time so nested legacy intervals
    # cannot hide a clash with a new slot.
    requested = list(new_date_time_intervals)
    timeline = sorted(list(existing_date_time_intervals) + requested)
    latest_existing_end = None
    latest_new_end = None
    for interval in timeline:
        if latest_new_end is not None and interval.start < latest_new_end:
            return []
        if interval.is_new:
            if latest_existing_end is not None and interval.start < latest_existing_end:
                return []
            latest_new_end = interval.end
        else:
            latest_existing_end = (
                max(latest_existing_end, interval.end)
                if latest_existing_end is not None
                else interval.end
            )
    return requested


@transaction.atomic
def create_bookings(
    title: str,
    booker: User,
    venue: Venue,
    new_date_time_intervals: Iterable[DateTimeInterval],
    form_response_data: list[dict],
    guarantor: Optional[User] = None,
) -> Sequence[Booking]:
    # Materialize once: validation must not consume a generator before creation.
    new_date_time_intervals = list(new_date_time_intervals)
    if not new_date_time_intervals:
        return []

    Venue.objects.select_for_update().get(pk=venue.pk)
    now = timezone.now()
    if any(interval.start <= now for interval in new_date_time_intervals):
        raise BadRequest(
            detail="One or more selected time slots are in the past. No bookings were created.",
            code="past_booking_period",
        )

    if any(
        overlaps_blocked_hours(date_time_interval)
        for date_time_interval in new_date_time_intervals
    ):
        raise BadRequest(
            detail="Bookings cannot be made from 12am to 7am.",
            code="blocked_booking_hours",
        )

    valid_new_date_time_intervals = get_valid_new_date_time_intervals(
        venue=venue, new_date_time_intervals=new_date_time_intervals
    )
    if len(valid_new_date_time_intervals) != len(new_date_time_intervals):
        raise BadRequest(
            detail=(
                "There is a clash with another booking. No bookings were created. "
                "Please review your selected time slots."
            ),
            code="booking_clash",
        )

    bookings_to_be_created = (
        Booking(
            title=title,
            booker=booker,
            guarantor=guarantor,
            ## no guarantor needed: go straight to the admins
            status=(
                BookingStatus.AWAITING_GUARANTEE if guarantor else BookingStatus.PENDING
            ),
            venue=venue,
            start_date_time=date_time_interval.start,
            end_date_time=date_time_interval.end,
            form_response_data=form_response_data,
        )
        for date_time_interval in valid_new_date_time_intervals
    )

    new_bookings = Booking.objects.bulk_create(bookings_to_be_created)

    return new_bookings


def needs_guarantee(booking: Booking) -> bool:
    return booking.guarantor_id is not None and not booking.guaranteed


@transaction.atomic
def update_booking_status(
    booking: Booking, action: BookingStatusAction, user: User
) -> tuple[Sequence[Booking], dict[int, BookingStatus]]:
    # Share the submission lock so an approval cannot race a new request,
    # and reload status after waiting rather than trusting a stale view object.
    Venue.objects.select_for_update().get(pk=booking.venue_id)
    booking.refresh_from_db()
    current_booking_status = booking.status

    ## cannot update status for cancelled booking
    if current_booking_status == BookingStatus.CANCELLED:
        raise BadRequest(
            detail="Cannot update status of cancelled booking.",
            code="no_update_cancelled_booking",
        )

    ## only the booker can cancel, only the guarantor can guarantee/decline,
    ## only admins can do everything else
    if action == BookingStatusAction.CANCEL:
        allowed = booking.booker == user
    elif action in (BookingStatusAction.GUARANTEE, BookingStatusAction.DECLINE):
        allowed = booking.guarantor_id is not None and booking.guarantor == user
    else:
        allowed = user.role == Role.ADMIN

    if not allowed:
        raise PermissionDenied(
            detail=f"No permission to {action.lower()} booking.",
            code="no_update_booking_permission",
        )

    if current_booking_status == BookingStatus.DECLINED and action in (
        BookingStatusAction.APPROVE,
        BookingStatusAction.REJECT,
        BookingStatusAction.REVOKE,
    ):
        raise BadRequest(
            detail="The guarantor declined this booking, so it can't be changed.",
            code="guarantor_declined",
        )

    if action in (BookingStatusAction.GUARANTEE, BookingStatusAction.DECLINE):
        if current_booking_status != BookingStatus.AWAITING_GUARANTEE:
            raise BadRequest(
                detail="This booking is no longer awaiting a guarantee.",
                code="booking_not_awaiting_guarantee",
            )
    elif (
        current_booking_status == BookingStatus.AWAITING_GUARANTEE
        and action in (BookingStatusAction.APPROVE, BookingStatusAction.REVOKE)
    ) or (
        ## rejecting before the guarantor acted must not let an admin skip them
        action == BookingStatusAction.APPROVE
        and current_booking_status == BookingStatus.REJECTED
        and needs_guarantee(booking)
    ):
        raise BadRequest(
            detail="This booking has not been guaranteed yet.",
            code="booking_not_guaranteed",
        )

    if action == BookingStatusAction.GUARANTEE:
        booking.status = BookingStatus.PENDING
        booking.guaranteed = True
    elif action == BookingStatusAction.DECLINE:
        booking.status = BookingStatus.DECLINED
    elif action == BookingStatusAction.CANCEL:
        booking.status = BookingStatus.CANCELLED
    elif (
        action == BookingStatusAction.APPROVE
        and current_booking_status != BookingStatus.APPROVED
    ):
        booking.status = BookingStatus.APPROVED
    elif (
        action == BookingStatusAction.REVOKE
        and current_booking_status != BookingStatus.PENDING
    ):
        ## back to where it was before it was rejected
        booking.status = (
            BookingStatus.AWAITING_GUARANTEE
            if needs_guarantee(booking)
            else BookingStatus.PENDING
        )

    elif (
        action == BookingStatusAction.REJECT
        and current_booking_status != BookingStatus.REJECTED
    ):
        booking.status = BookingStatus.REJECTED
    else:
        raise BadRequest(
            detail=f"The booking has already been {current_booking_status.lower()}.",
            code="same_status_booking_update",
        )

    ## leaving REJECTED/APPROVED for a waiting status must not land on a slot
    ## someone else already holds; that's how an unguaranteed request could
    ## otherwise reappear for its guarantor on a taken slot
    if booking.status in (BookingStatus.PENDING, BookingStatus.AWAITING_GUARANTEE) and (
        get_bookings(
            venue=booking.venue,
            status=BookingStatus.APPROVED,
        )
        .exclude(pk=booking.pk)
        .exclude(end_date_time__lte=booking.start_date_time)
        .exclude(start_date_time__gte=booking.end_date_time)
        .exists()
    ):
        raise BadRequest(
            detail=(
                ## the guarantor didn't move it back; tell them what they can do
                "This time slot has already been approved for another booking, "
                "so this request can't go ahead. You can decline it."
                if action == BookingStatusAction.GUARANTEE
                else (
                    "Cannot return booking to its guarantor because the slot has already been approved for another booking."
                    if booking.status == BookingStatus.AWAITING_GUARANTEE
                    else "Cannot return booking to pending because it clashes with an approved booking."
                )
            ),
            code="clashing_active_bookings",
        )

    ## immediately update if new status is not APPROVED
    if booking.status != BookingStatus.APPROVED:
        booking.save(update_fields=["status", "guaranteed"])

        return [booking], {booking.id: current_booking_status}

    ## do not update if there are clashing APPROVED bookings
    if (
        get_bookings(status=BookingStatus.APPROVED, venue=booking.venue)
        .exclude(end_date_time__lte=booking.start_date_time)
        .exclude(start_date_time__gte=booking.end_date_time)
        .exclude(id=booking.id)
        .exists()
    ):
        raise BadRequest(
            detail="Cannot approve booking due to other existing clashing approved bookings.",
            code="clashing_approved_bookings",
        )

    ## Clashing bookings still waiting, for an admin or a guarantor, can no
    ## longer be approved, so they are rejected now rather than left waiting.
    booking.save(update_fields=["status"])

    auto_rejected = list(
        get_bookings(
            status__in=[BookingStatus.PENDING, BookingStatus.AWAITING_GUARANTEE],
            venue=booking.venue,
        )
        .exclude(end_date_time__lte=booking.start_date_time)
        .exclude(start_date_time__gte=booking.end_date_time)
        .exclude(id=booking.id)
        .select_for_update()
    )
    id_to_previous_booking_status_mapping = {booking.id: current_booking_status}
    for clashing_booking in auto_rejected:
        id_to_previous_booking_status_mapping[clashing_booking.id] = (
            clashing_booking.status
        )
        clashing_booking.status = BookingStatus.REJECTED
    Booking.objects.bulk_update(auto_rejected, ["status"])

    return [booking, *auto_rejected], id_to_previous_booking_status_mapping


def get_overlapping_bookings(bookings: Iterable[Booking]) -> list[Booking]:
    """Bookings that overlap another booking in the list at the same venue."""
    overlapping: dict[int, Booking] = {}
    latest = {}  ## venue id -> booking with the latest end so far
    for booking in sorted(
        bookings, key=lambda booking: (booking.venue_id, booking.start_date_time)
    ):
        previous = latest.get(booking.venue_id)
        if previous and booking.start_date_time < previous.end_date_time:
            overlapping[previous.id] = previous
            overlapping[booking.id] = booking
        if not previous or booking.end_date_time > previous.end_date_time:
            latest[booking.venue_id] = booking
    return list(overlapping.values())


def describe_booking(booking: Booking) -> str:
    ## Singapore time, as in the booking emails
    start = booking.start_date_time + timedelta(hours=8)
    end = booking.end_date_time + timedelta(hours=8)
    return (
        f'"{booking.title}" by {booking.booker.name} at {booking.venue.name}, '
        f"{start.strftime(DATE_TIME_FORMAT)} - {end.strftime(DATE_TIME_FORMAT)}"
    )


@transaction.atomic
def bulk_update_booking_status(
    booking_ids: list[int], action: BookingStatusAction, user: User
) -> tuple[list[Booking], dict[int, BookingStatus]]:

    bookings_to_update = get_bookings(id__in=booking_ids)
    # Acquire all venue locks in one order to avoid cross-venue bulk deadlocks.
    list(
        Venue.objects.filter(
            pk__in=bookings_to_update.values_list("venue_id", flat=True)
        )
        .order_by("pk")
        .select_for_update()
    )

    ## Approving one overlapping booking rejects the others, so the admin must
    ## choose which one to approve rather than let the selection order decide.
    if action == BookingStatusAction.APPROVE:
        overlapping = get_overlapping_bookings(bookings_to_update)
        if overlapping:
            raise BadRequest(
                detail=(
                    "These selected bookings overlap, so only one of them can be "
                    "approved. Approve the one you want on its own: "
                    + "; ".join(describe_booking(booking) for booking in overlapping)
                    + "."
                ),
                code="overlapping_bulk_approval",
            )

    all_updated_bookings_dict = {}
    master_status_mapping = {}

    for booking in bookings_to_update:
        # reuse single update_booking_status
        updated_bookings, status_mapping = update_booking_status(
            booking=booking, action=action, user=user
        )

        for updated_booking in updated_bookings:
            all_updated_bookings_dict[updated_booking.id] = updated_booking

        master_status_mapping.update(status_mapping)

    return list(all_updated_bookings_dict.values()), master_status_mapping


def delete_bookings(
    booking_ids_to_be_deleted: Iterable[int], organization: Organization
) -> Sequence[Booking]:
    bookings_to_be_deleted = get_bookings(
        venue__organization=organization, id__in=booking_ids_to_be_deleted
    ).select_related("booker__organization", "booker__profile_image", "venue")

    deleted_bookings = [booking for booking in bookings_to_be_deleted]

    bookings_to_be_deleted.delete()

    return deleted_bookings
