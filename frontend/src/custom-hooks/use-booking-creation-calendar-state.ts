import {
  DraftBookingPeriod,
  draftSeriesFor,
  createDraftSeries,
  replaceDraftSeries,
  removeDraftSeries,
  removeDraftOccurrence,
  removeDraftFutureOccurrences,
  RepeatSettings,
} from "../utils/booking-draft-series";
import { RepeatRule } from "../utils/booking-recurrence";
import {
  areIntervalsOverlapping,
  isFuture,
  isSameDay,
  isWithinInterval,
} from "date-fns";
import { useCallback, useMemo, useRef, useState } from "react";
import { DateRange, SlotInfo, stringOrDate, Views } from "react-big-calendar";

import { CalendarBooking } from "../components/booking-calendar";
import { STATUS } from "../constants";
import { BookingData, BookingStatus } from "../types/bookings";
import { UserData } from "../types/users";
import {
  getVisibleRange,
  getVisibleRangeInCalendarMonth,
  overlapsBlockedHours,
} from "../utils/calendar-utils";
import useBookingCalendarState from "./use-booking-calendar-state";

const NEW_BOOKING = "New booking";

export default function useBookingCreationCalendarState({
  existingBookings,
  newBookingPeriods,
  user,
  didUpdateNewBookingPeriods,
  getRepeatBookings,
}: {
  getRepeatBookings: (
    startDateTime: number,
    endDateTime: number,
  ) => Promise<BookingData[]>;
  existingBookings: BookingData[];
  newBookingPeriods: DraftBookingPeriod[];
  user: UserData | null;
  didUpdateNewBookingPeriods: (newBookings: CalendarBooking[]) => void;
}) {
  const {
    calendarBookings: existingCalendarBookings,
    view,
    dateView,
    onView: setView,
    onNavigate: setDateView,
    onSelectEvent,
    onDrillDown: viewCurrentDateTime,
  } = useBookingCalendarState({
    bookings: existingBookings,
    showVenueName: false,
  });
  const [visibleDateRange, setVisibleDateRange] = useState<DateRange>(
    getVisibleRangeInCalendarMonth(dateView),
  );

  const newBookings: CalendarBooking[] = useMemo(
    () =>
      [...newBookingPeriods]
        .sort(
          (a, b) =>
            a.startDateTime - b.startDateTime || a.endDateTime - b.endDateTime,
        )
        .map((period) => ({
          draft: draftSeriesFor(period),
          title: NEW_BOOKING,
          booker: user,
          start: new Date(period.startDateTime),
          end: new Date(period.endDateTime),
          status: null,
          venueName: null,
        })),
    [newBookingPeriods, user],
  );

  const allBookings: CalendarBooking[] = useMemo(
    () => existingCalendarBookings.concat(newBookings),
    [existingCalendarBookings, newBookings],
  );

  const onRangeChange = useCallback(
    (range: Date[] | { start: stringOrDate; end: stringOrDate }) => {
      const newVisibleRange: DateRange = Array.isArray(range)
        ? getVisibleRange(range)
        : { start: new Date(range.start), end: new Date(range.end) };

      const { start, end } = newVisibleRange;

      setVisibleDateRange((visibleDateRange) =>
        isWithinInterval(start, visibleDateRange) &&
        isWithinInterval(end, visibleDateRange)
          ? visibleDateRange
          : newVisibleRange,
      );
    },
    [],
  );

  const onSelecting = useCallback(
    ({ start, end }: { start: stringOrDate; end: stringOrDate }) => {
      const selectingRange: DateRange = {
        start: new Date(start),
        end: new Date(end),
      };

      return (
        isFuture(selectingRange.start) &&
        isFuture(selectingRange.end) &&
        !overlapsBlockedHours(selectingRange) &&
        // New selections may not overlap other new, approved or pending bookings.
        !allBookings.some(
          ({ start, end, status }) =>
            (!status ||
              status === BookingStatus.Approved ||
              status === BookingStatus.Pending) &&
            areIntervalsOverlapping(
              selectingRange,
              { start, end },
              { inclusive: false },
            ),
        )
      );
    },
    [allBookings],
  );

  const toCalendarBookings = useCallback(
    (periods: DraftBookingPeriod[]): CalendarBooking[] =>
      periods.map((period) => ({
        title: NEW_BOOKING,
        booker: user,
        start: new Date(period.startDateTime),
        end: new Date(period.endDateTime),
        status: null,
        venueName: null,
        draft: draftSeriesFor(period),
      })),
    [user],
  );

  const latestPeriods = useRef(newBookingPeriods);
  latestPeriods.current = newBookingPeriods;
  const repeatRequest = useRef(0);

  const onRepeatSlot = useCallback(
    async (
      start: Date,
      end: Date,
      occurrences: number,
      rule: RepeatRule = { frequency: "weekly", interval: 1 },
      choice?: RepeatSettings["choice"],
      endOn?: string,
      signal?: AbortSignal,
    ) => {
      if (signal?.aborted) return;
      const source = newBookings.find(
        (booking) =>
          booking.draft?.start === start.getTime() &&
          booking.draft?.end === end.getTime(),
      );
      // Only bookings in this creation draft can be repeated. Existing
      // calendar bookings are read-only, regardless of who booked them.
      if (!source?.draft || source.status) return;
      const draft = source.draft;
      const repeat: RepeatSettings = {
        choice: choice ?? rule.frequency,
        count: occurrences,
        endOn,
        rule,
      };
      const request = ++repeatRequest.current;
      // Check draft conflicts locally, then use a fresh server response for
      // approved and pending bookings: a previously loaded one may be cancelled.
      let updated = replaceDraftSeries(newBookingPeriods, draft, repeat);
      const candidates = updated.filter(
        (period) => period.draft?.id === draft.id,
      );
      if (repeat.choice !== "never" && candidates.length) {
        const validateFutureDates = () => {
          if (candidates.some((period) => period.startDateTime <= Date.now()))
            throw new Error(
              "One or more selected time slots are in the past. Remove them before repeating this booking.",
            );
        };
        validateFutureDates();
        const bookings = await getRepeatBookings(
          Math.min(...candidates.map((period) => period.startDateTime)),
          Math.max(...candidates.map((period) => period.endDateTime)),
        );
        if (signal?.aborted || request !== repeatRequest.current) return;
        if (latestPeriods.current !== newBookingPeriods) {
          throw new Error(
            "The selected bookings changed while checking for clashes. The repeat was not applied. Please try again.",
          );
        }
        validateFutureDates();
        updated = replaceDraftSeries(
          newBookingPeriods,
          draft,
          repeat,
          bookings.filter(
            (booking) =>
              booking.status === BookingStatus.Approved ||
              booking.status === BookingStatus.Pending,
          ),
        );
      }
      didUpdateNewBookingPeriods(toCalendarBookings(updated));
    },
    [
      newBookings,
      getRepeatBookings,
      newBookingPeriods,
      didUpdateNewBookingPeriods,
      toCalendarBookings,
    ],
  );

  const onSelectSlot = useCallback(
    ({ action, start, end }: SlotInfo) => {
      const selectedRange: DateRange = {
        start: new Date(start),
        end: new Date(end),
      };

      switch (view) {
        case Views.MONTH: {
          action === "click" && viewCurrentDateTime(selectedRange.start);
          return;
        }
        case Views.WEEK:
        case Views.DAY: {
          if (!isSameDay(selectedRange.start, selectedRange.end)) {
            action === "click" && viewCurrentDateTime(selectedRange.start);
            return;
          }

          if (!onSelecting(selectedRange)) {
            return;
          }

          const period: DraftBookingPeriod = {
            startDateTime: selectedRange.start.getTime(),
            endDateTime: selectedRange.end.getTime(),
          };
          period.draft = createDraftSeries(period, newBookingPeriods);
          const updatedNewBookings = toCalendarBookings([
            ...newBookingPeriods,
            period,
          ]);
          didUpdateNewBookingPeriods(updatedNewBookings);
          return updatedNewBookings[updatedNewBookings.length - 1];
        }
      }
    },
    [
      view,
      user,
      onSelecting,
      newBookingPeriods,
      toCalendarBookings,
      viewCurrentDateTime,
      didUpdateNewBookingPeriods,
    ],
  );

  const removeNewBookingSeries = useCallback(
    (currentBooking: CalendarBooking) => {
      if (currentBooking[STATUS]) {
        return;
      }

      didUpdateNewBookingPeriods(
        toCalendarBookings(
          removeDraftSeries(
            newBookingPeriods,
            currentBooking.draft ??
              draftSeriesFor({
                startDateTime: currentBooking.start.getTime(),
                endDateTime: currentBooking.end.getTime(),
              }),
          ),
        ),
      );
    },
    [newBookingPeriods, toCalendarBookings, didUpdateNewBookingPeriods],
  );

  const removeNewBooking = useCallback(
    (booking: CalendarBooking) => {
      if (booking.status) return;
      didUpdateNewBookingPeriods(
        toCalendarBookings(
          removeDraftOccurrence(newBookingPeriods, {
            startDateTime: booking.start.getTime(),
            endDateTime: booking.end.getTime(),
            draft: booking.draft,
          }),
        ),
      );
    },
    [newBookingPeriods, toCalendarBookings, didUpdateNewBookingPeriods],
  );

  const removeFutureBookings = useCallback(
    (booking: CalendarBooking) => {
      if (booking.status) return;
      didUpdateNewBookingPeriods(
        toCalendarBookings(
          removeDraftFutureOccurrences(newBookingPeriods, {
            startDateTime: booking.start.getTime(),
            endDateTime: booking.end.getTime(),
            draft: booking.draft,
          }),
        ),
      );
    },
    [newBookingPeriods, toCalendarBookings, didUpdateNewBookingPeriods],
  );

  return {
    allBookings,
    newBookings,
    visibleDateRange,
    view,
    dateView,
    onRangeChange,
    onRepeatSlot,
    onView: setView,
    onSelectSlot,
    onNavigate: setDateView,
    onSelectEvent,
    onSelecting,
    removeNewBooking,
    removeNewBookingSeries,
    removeFutureBookings,
    onDrillDown: viewCurrentDateTime,
  };
}
