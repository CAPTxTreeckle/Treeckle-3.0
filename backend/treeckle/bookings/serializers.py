from rest_framework import serializers

from .models import Booking, BookingStatus, BookingStatusAction
from .recurrence import (
    FREQUENCIES,
    MAX_REPEAT_COUNT,
    MAX_REPEAT_INTERVAL,
    MAX_REPEATS_PER_REQUEST,
    MAX_SINGLE_BOOKINGS_PER_REQUEST,
)


class GetBookingSerializer(serializers.Serializer):
    user_id = serializers.IntegerField(required=False)
    guarantor_id = serializers.IntegerField(required=False)
    venue_id = serializers.IntegerField(required=False)
    venue_name = serializers.CharField(max_length=255, required=False)
    title = serializers.CharField(max_length=255, required=False)
    date_filter = serializers.ChoiceField(
        choices=[
            "today",
            "tomorrow",
            "next3days",
            "nextweek",
            "next2weeks",
            "nextmonth",
            "next3months",
            "nextyear",
            "yesterday",
            "last3days",
            "lastweek",
            "last2weeks",
            "lastmonth",
            "last3months",
            "lastyear",
        ],
        required=False,
    )
    start_date_time = serializers.IntegerField(min_value=0, required=False)
    end_date_time = serializers.IntegerField(min_value=0, required=False)
    statuses = serializers.MultipleChoiceField(
        choices=BookingStatus.choices, required=False
    )
    full_details = serializers.BooleanField(default=False, required=False)

    def validate(self, data):
        """
        Check that start_date_time is before end_date_time.
        """
        if (
            "start_date_time" in data
            and "end_date_time" in data
            and data["start_date_time"] >= data["end_date_time"]
        ):
            raise serializers.ValidationError(
                "Booking start date/time must be before end date/time"
            )

        return data


class BookingAnalyticsSerializer(serializers.Serializer):
    direction = serializers.ChoiceField(choices=["past", "future"])
    period_days = serializers.ChoiceField(
        choices=[1, 7, 14, 30, 90, 180, 365, 730, 1095, 1825]
    )


class DateTimeRangeSerializer(serializers.Serializer):
    start_date_time = serializers.IntegerField(min_value=0)
    end_date_time = serializers.IntegerField(min_value=0)

    def validate(self, data):
        """
        Check that start_date_time is before end_date_time.
        """
        if data["start_date_time"] >= data["end_date_time"]:
            raise serializers.ValidationError(
                "Booking start date/time must be before end date/time"
            )

        return data


class RepeatRuleSerializer(serializers.Serializer):
    frequency = serializers.ChoiceField(choices=FREQUENCIES)
    interval = serializers.IntegerField(min_value=1, max_value=MAX_REPEAT_INTERVAL)
    weekdays = serializers.ListField(
        child=serializers.IntegerField(min_value=0, max_value=6),
        required=False,
        max_length=7,
    )
    month_days = serializers.ListField(
        child=serializers.IntegerField(min_value=1, max_value=31),
        required=False,
        max_length=31,
    )
    months = serializers.ListField(
        child=serializers.IntegerField(min_value=0, max_value=11),
        required=False,
        max_length=12,
    )


class RepeatSerializer(DateTimeRangeSerializer):
    """A repeat's first booking and rule, with the occurrences being requested."""

    rule = RepeatRuleSerializer()
    count = serializers.IntegerField(
        min_value=1, max_value=MAX_REPEAT_COUNT, required=False
    )
    end_on = serializers.DateField(required=False)
    date_time_ranges = DateTimeRangeSerializer(
        many=True, allow_empty=False, max_length=MAX_REPEAT_COUNT + 1
    )

    def validate(self, data):
        data = super().validate(data)
        if "count" not in data and "end_on" not in data:
            raise serializers.ValidationError("A repeat needs a count or an end date.")
        return data


class PostBookingSerializer(serializers.ModelSerializer):
    venue_id = serializers.IntegerField()
    # Non-repeating time slots.
    date_time_ranges = DateTimeRangeSerializer(
        many=True, required=False, max_length=MAX_SINGLE_BOOKINGS_PER_REQUEST
    )
    repeats = RepeatSerializer(
        many=True, required=False, max_length=MAX_REPEATS_PER_REQUEST
    )
    # IANA time zone the repeats were chosen in, e.g. Asia/Singapore.
    time_zone = serializers.CharField(max_length=64, required=False)
    ## required only when the venue requires a guarantor (checked in the view)
    guarantor_email = serializers.EmailField(required=False, allow_blank=True)

    class Meta:
        model = Booking
        fields = [
            "title",
            "venue_id",
            "date_time_ranges",
            "repeats",
            "time_zone",
            "form_response_data",
            "guarantor_email",
        ]


class PatchSingleBookingSerializer(serializers.Serializer):
    action = serializers.ChoiceField(choices=BookingStatusAction.choices)


class PatchBulkBookingSerializer(serializers.Serializer):
    booking_ids = serializers.ListField(
        child=serializers.IntegerField(), allow_empty=False
    )
    action = serializers.ChoiceField(choices=BookingStatusAction.choices)
