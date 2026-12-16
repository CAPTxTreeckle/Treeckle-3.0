"""Server-side check of repeat bookings.

Mirrors frontend/src/utils/booking-recurrence.ts so that the 20-week repeat
limit cannot be bypassed by calling the API directly. Dates are expanded in
the booker's local time zone, as the frontend does.
"""

import calendar
from datetime import date, datetime, time, timedelta
from typing import Optional
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

from treeckle.common.exceptions import BadRequest

MAX_REPEAT_WEEKS = 20
MAX_REPEAT_COUNT = MAX_REPEAT_WEEKS * 7
MAX_REPEAT_INTERVAL = 52
MAX_SINGLE_BOOKINGS_PER_REQUEST = 20
MAX_REPEATS_PER_REQUEST = 10
REPEAT_LIMIT_MESSAGE = "Repeats cannot extend beyond 20 weeks from the first booking."
FREQUENCIES = ("daily", "weekly", "monthly", "yearly")

END_OF_DAY = time(23, 59, 59, 999000)


def invalid_repeat(detail: str) -> BadRequest:
    return BadRequest(detail=detail, code="invalid_repeat")


def get_time_zone(name: Optional[str]) -> ZoneInfo:
    try:
        return ZoneInfo(name or "")
    except (ZoneInfoNotFoundError, ValueError):
        raise invalid_repeat("Invalid time zone.")


def to_local(ms: int, tz: ZoneInfo) -> datetime:
    """A naive local date-time, so arithmetic keeps the wall-clock time."""
    return (
        datetime.fromtimestamp(ms // 1000, tz) + timedelta(milliseconds=ms % 1000)
    ).replace(tzinfo=None)


def to_ms(local: datetime, tz: ZoneInfo) -> int:
    aware = local.replace(tzinfo=tz)
    return int(aware.timestamp()) * 1000 + aware.microsecond // 1000


def js_weekday(day: date) -> int:
    """Sunday is 0, as in JavaScript."""
    return (day.weekday() + 1) % 7


def add_months(local: datetime, months: int) -> datetime:
    """Only used on the first of a month, so the day is always valid."""
    month_index = local.month - 1 + months
    return local.replace(
        year=local.year + month_index // 12, month=month_index % 12 + 1
    )


def get_recurrences(
    start: datetime,
    end: datetime,
    rule: dict,
    count: Optional[int] = None,
    end_on: Optional[date] = None,
) -> list[tuple[datetime, datetime]]:
    """Additional occurrences after the first, as naive local date-times."""
    if end <= start:
        raise invalid_repeat("Choose a valid booking period.")
    frequency = rule.get("frequency")
    if frequency not in FREQUENCIES:
        raise invalid_repeat("Choose a valid repeat frequency.")

    maximum_end = datetime.combine(
        start.date() + timedelta(weeks=MAX_REPEAT_WEEKS), END_OF_DAY
    )
    until = datetime.combine(end_on, END_OF_DAY) if end_on else None
    if until is not None:
        if until < start:
            raise invalid_repeat("Choose an end date on or after the booking starts.")
        if until > maximum_end:
            raise invalid_repeat(REPEAT_LIMIT_MESSAGE)
    elif not isinstance(count, int) or not 1 <= count <= MAX_REPEAT_COUNT:
        raise invalid_repeat(f"Choose 1–{MAX_REPEAT_COUNT} additional bookings.")
    horizon = until or maximum_end
    limit = None if until else count

    interval = rule.get("interval")
    if not isinstance(interval, int) or not 1 <= interval <= MAX_REPEAT_INTERVAL:
        raise invalid_repeat(f"Choose an interval from 1–{MAX_REPEAT_INTERVAL}.")

    weekdays = sorted(set(rule.get("weekdays") or [js_weekday(start.date())]))
    month_days = sorted(set(rule.get("month_days") or [start.day]))
    months = sorted(set(rule.get("months") or [start.month - 1]))
    if frequency == "weekly" and any(not 0 <= day <= 6 for day in weekdays):
        raise invalid_repeat("Select at least one day.")
    if frequency == "monthly" and any(not 1 <= day <= 31 for day in month_days):
        raise invalid_repeat("Select at least one day.")
    if frequency == "yearly" and any(not 0 <= month <= 11 for month in months):
        raise invalid_repeat("Select at least one month.")

    output: list[tuple[datetime, datetime]] = []

    def full() -> bool:
        return limit is not None and len(output) >= limit

    def append(occurrence: datetime) -> None:
        if occurrence <= start or full() or occurrence > horizon:
            return
        output.append(
            (occurrence, end + timedelta(days=(occurrence.date() - start.date()).days))
        )

    cycle = 0
    if frequency == "weekly":
        week_start = datetime.combine(
            start.date() - timedelta(days=js_weekday(start.date())), time()
        )
        while not full():
            week = week_start + timedelta(weeks=cycle * interval)
            if week > horizon:
                break
            for day in weekdays:
                append(
                    datetime.combine((week + timedelta(days=day)).date(), start.time())
                )
            cycle += 1
    elif frequency == "daily":
        cycle = 1
        while not full():
            occurrence = start + timedelta(days=cycle * interval)
            if occurrence > horizon:
                break
            append(occurrence)
            cycle += 1
    elif frequency == "monthly":
        first_of_month = start.replace(day=1)
        while not full():
            month = add_months(first_of_month, cycle * interval)
            if month > horizon:
                break
            days_in_month = calendar.monthrange(month.year, month.month)[1]
            for day in month_days:
                if day <= days_in_month:
                    append(month.replace(day=day))
            cycle += 1
    else:
        while not full():
            year = start.year + cycle * interval
            if year > horizon.year:
                break
            for month in months:
                try:
                    append(start.replace(year=year, month=month + 1))
                except ValueError:
                    # Nonexistent dates, such as 29 February, are skipped.
                    pass
            cycle += 1

    if until is None and len(output) < count:
        raise invalid_repeat(REPEAT_LIMIT_MESSAGE)
    return output


def get_repeat_date_time_ranges(repeat: dict, tz: ZoneInfo) -> list[dict]:
    """Return the requested occurrences after checking each against the rule."""
    start = to_local(repeat["start_date_time"], tz)
    end = to_local(repeat["end_date_time"], tz)
    allowed = {(repeat["start_date_time"], repeat["end_date_time"])}
    allowed.update(
        (to_ms(occurrence_start, tz), to_ms(occurrence_end, tz))
        for occurrence_start, occurrence_end in get_recurrences(
            start,
            end,
            repeat["rule"],
            count=repeat.get("count"),
            end_on=repeat.get("end_on"),
        )
    )
    ranges = repeat["date_time_ranges"]
    if any(
        (date_time_range["start_date_time"], date_time_range["end_date_time"])
        not in allowed
        for date_time_range in ranges
    ):
        raise invalid_repeat(
            "One or more repeated time slots do not match their repeat settings."
        )
    return ranges


def get_requested_date_time_ranges(validated_data: dict) -> list[dict]:
    """All one-off and repeated slots in a booking request, after checking limits."""
    single_ranges = validated_data.get("date_time_ranges", [])
    repeats = validated_data.get("repeats", [])
    if len(single_ranges) > MAX_SINGLE_BOOKINGS_PER_REQUEST:
        raise BadRequest(
            detail=(
                f"Choose at most {MAX_SINGLE_BOOKINGS_PER_REQUEST} "
                "non-repeating time slots per request."
            ),
            code="too_many_bookings",
        )
    if len(repeats) > MAX_REPEATS_PER_REQUEST:
        raise BadRequest(
            detail=f"Choose at most {MAX_REPEATS_PER_REQUEST} repeats per request.",
            code="too_many_bookings",
        )
    if not single_ranges and not repeats:
        raise BadRequest(detail="Choose at least one time slot.", code="no_bookings")

    ranges = list(single_ranges)
    if repeats:
        tz = get_time_zone(validated_data.get("time_zone"))
        for repeat in repeats:
            ranges.extend(get_repeat_date_time_ranges(repeat, tz))
    return ranges
