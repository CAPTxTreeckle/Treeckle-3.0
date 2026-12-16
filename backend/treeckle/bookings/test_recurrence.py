from datetime import date, datetime
from zoneinfo import ZoneInfo

from django.test import SimpleTestCase

from treeckle.common.exceptions import BadRequest

from .recurrence import (
    MAX_REPEATS_PER_REQUEST,
    MAX_SINGLE_BOOKINGS_PER_REQUEST,
    get_requested_date_time_ranges,
)
from .serializers import PostBookingSerializer

TZ_NAME = "Asia/Singapore"
TZ = ZoneInfo(TZ_NAME)
HOUR = 3600000


def ms(*args) -> int:
    return int(datetime(*args, tzinfo=TZ).timestamp() * 1000)


# Tuesday 5 November 2030, 6pm to 7pm Singapore time.
START = ms(2030, 11, 5, 18)
END = START + HOUR
WEEK = 7 * 24 * HOUR


def slot(start: int) -> dict:
    return {"start_date_time": start, "end_date_time": start + HOUR}


def weekly(occurrences: list[int], **settings) -> dict:
    repeat = {
        "start_date_time": START,
        "end_date_time": END,
        "rule": {"frequency": "weekly", "interval": 1, "weekdays": [2]},
        "date_time_ranges": [slot(start) for start in occurrences],
    }
    repeat.update(settings or {"end_on": date(2031, 3, 25)})
    return repeat


def request(repeats=(), singles=()) -> dict:
    return {
        "date_time_ranges": list(singles),
        "repeats": list(repeats),
        "time_zone": TZ_NAME,
    }


class RepeatRuleValidationTests(SimpleTestCase):
    def test_accepts_weekly_repeat_up_to_twenty_weeks(self):
        occurrences = [START + week * WEEK for week in range(21)]
        ranges = get_requested_date_time_ranges(request([weekly(occurrences)]))
        self.assertEqual(ranges, [slot(start) for start in occurrences])

    def test_accepts_a_subset_after_occurrences_are_deleted(self):
        occurrences = [START + 2 * WEEK, START + 5 * WEEK]
        ranges = get_requested_date_time_ranges(request([weekly(occurrences)]))
        self.assertEqual(len(ranges), 2)

    def test_rejects_end_date_beyond_twenty_weeks(self):
        with self.assertRaises(BadRequest):
            get_requested_date_time_ranges(
                request([weekly([START], end_on=date(2031, 3, 26))])
            )

    def test_rejects_occurrence_beyond_twenty_weeks(self):
        with self.assertRaises(BadRequest):
            get_requested_date_time_ranges(request([weekly([START + 21 * WEEK])]))

    def test_rejects_occurrence_not_matching_the_rule(self):
        with self.assertRaises(BadRequest):
            get_requested_date_time_ranges(request([weekly([START + 24 * HOUR])]))

    def test_rejects_changed_duration(self):
        repeat = weekly([START + WEEK])
        repeat["date_time_ranges"][0]["end_date_time"] += HOUR
        with self.assertRaises(BadRequest):
            get_requested_date_time_ranges(request([repeat]))

    def test_rejects_count_that_does_not_fit_in_twenty_weeks(self):
        repeat = weekly([START], count=21)
        repeat.pop("end_on", None)
        with self.assertRaises(BadRequest):
            get_requested_date_time_ranges(request([repeat]))

    def test_count_limits_the_occurrences(self):
        repeat = weekly([START + 3 * WEEK], count=2)
        with self.assertRaises(BadRequest):
            get_requested_date_time_ranges(request([repeat]))
        repeat["date_time_ranges"] = [slot(START + 2 * WEEK)]
        self.assertEqual(len(get_requested_date_time_ranges(request([repeat]))), 1)

    def test_monthly_repeat_skips_missing_days(self):
        start = ms(2031, 1, 31, 18)
        repeat = {
            "start_date_time": start,
            "end_date_time": start + HOUR,
            "rule": {"frequency": "monthly", "interval": 1, "month_days": [31]},
            "end_on": date(2031, 6, 1),
            "date_time_ranges": [slot(ms(2031, 3, 31, 18)), slot(ms(2031, 5, 31, 18))],
        }
        self.assertEqual(len(get_requested_date_time_ranges(request([repeat]))), 2)
        repeat["date_time_ranges"] = [slot(ms(2031, 2, 28, 18))]
        with self.assertRaises(BadRequest):
            get_requested_date_time_ranges(request([repeat]))

    def test_daily_interval(self):
        repeat = weekly([START + 2 * 24 * HOUR])
        repeat["rule"] = {"frequency": "daily", "interval": 2}
        self.assertEqual(len(get_requested_date_time_ranges(request([repeat]))), 1)
        repeat["date_time_ranges"] = [slot(START + 24 * HOUR)]
        with self.assertRaises(BadRequest):
            get_requested_date_time_ranges(request([repeat]))

    def test_rejects_invalid_time_zone(self):
        data = request([weekly([START])])
        data["time_zone"] = "Not/AZone"
        with self.assertRaises(BadRequest):
            get_requested_date_time_ranges(data)


class BookingRequestLimitTests(SimpleTestCase):
    def test_caps_one_off_slots(self):
        singles = [slot(START + day * 24 * HOUR) for day in range(21)]
        with self.assertRaises(BadRequest):
            get_requested_date_time_ranges(request(singles=singles))
        self.assertEqual(
            len(
                get_requested_date_time_ranges(
                    request(singles=singles[:MAX_SINGLE_BOOKINGS_PER_REQUEST])
                )
            ),
            MAX_SINGLE_BOOKINGS_PER_REQUEST,
        )

    def test_caps_repeats(self):
        repeats = [weekly([START]) for _ in range(MAX_REPEATS_PER_REQUEST + 1)]
        with self.assertRaises(BadRequest):
            get_requested_date_time_ranges(request(repeats))

    def test_requires_at_least_one_slot(self):
        with self.assertRaises(BadRequest):
            get_requested_date_time_ranges(request())

    def test_serializer_parses_a_repeat_request(self):
        serializer = PostBookingSerializer(
            data={
                "title": "Test",
                "venue_id": 1,
                "time_zone": TZ_NAME,
                "form_response_data": [],
                "repeats": [
                    {
                        "start_date_time": START,
                        "end_date_time": END,
                        "rule": {"frequency": "weekly", "interval": 1, "weekdays": [2]},
                        "end_on": "2031-03-25",
                        "date_time_ranges": [slot(START + WEEK)],
                    }
                ],
            }
        )
        self.assertTrue(serializer.is_valid(), serializer.errors)
        ranges = get_requested_date_time_ranges(serializer.validated_data)
        self.assertEqual(ranges, [slot(START + WEEK)])

    def test_serializer_rejects_too_many_one_off_slots(self):
        serializer = PostBookingSerializer(
            data={
                "title": "Test",
                "venue_id": 1,
                "form_response_data": [],
                "date_time_ranges": [
                    slot(START + day * 24 * HOUR)
                    for day in range(MAX_SINGLE_BOOKINGS_PER_REQUEST + 1)
                ],
            }
        )
        self.assertFalse(serializer.is_valid())
