import type {
  DraftSeries,
  RepeatSettings,
} from "../../utils/booking-draft-series";
import type { RepeatRule } from "../../utils/booking-recurrence";
import "react-big-calendar/lib/css/react-big-calendar.css";

import clsx from "clsx";
import { useState } from "react";
import CalendarBookingRepeatSidebar from "../calendar-booking-repeat-sidebar/calendar-booking-repeat-sidebar";
import {
  Calendar,
  CalendarProps,
  EventPropGetter,
  Views,
  SlotInfo,
} from "react-big-calendar";

import { BOOKER, END, START, STATUS, TITLE, VENUE_NAME } from "../../constants";
import { BookingStatus } from "../../types/bookings";
import { UserData } from "../../types/users";
import {
  CURRENT_LOCALE,
  dateLocalizer,
  DAY_HEADER_FORMAT,
  WEEKDAY_FORMAT,
  dayPropGetter,
  slotPropGetter,
  weekRangeFormat,
} from "../../utils/calendar-utils";
import CalendarBookingEvent from "../calendar-booking-event";
import CalendarToolbar from "../calendar-toolbar";
import styles from "./booking-calendar.module.scss";
import repeatStyles from "../calendar-booking-repeat-sidebar/calendar-booking-repeat-sidebar.module.scss";

export type CalendarBooking = {
  draft?: DraftSeries;
  [TITLE]: string;
  [BOOKER]: UserData | null;
  [START]: Date;
  [END]: Date;
  [STATUS]: BookingStatus | null;
  [VENUE_NAME]: string | null;
};

const eventPropGetter: EventPropGetter<CalendarBooking> = ({ status }) => ({
  className: clsx({
    [styles.new]: !status,
    [styles.approved]: status === BookingStatus.Approved,
    [styles.pending]:
      status === BookingStatus.Pending ||
      status === BookingStatus.AwaitingGuarantee,
    [styles.rejected]:
      status === BookingStatus.Rejected || status === BookingStatus.Declined,
    [styles.cancelled]: status === BookingStatus.Cancelled,
  }),
});

const getSelectableEventPropGetter =
  (selectedDraftId?: string): EventPropGetter<CalendarBooking> =>
  (event, ...rest) => {
    const { className } = eventPropGetter(event, ...rest);
    if (!event.draft || event.status) return { className };
    return {
      className: clsx(
        className,
        event.draft.id === selectedDraftId
          ? styles.selected
          : styles.unselected,
      ),
    };
  };

const VIEWS = [Views.MONTH, Views.WEEK, Views.DAY];

type Props = Omit<
  CalendarProps<CalendarBooking>,
  "localizer" | "onSelectSlot"
> &
  Partial<{
    onRepeatSlot: (
      start: Date,
      end: Date,
      occurrences: number,
      rule?: RepeatRule,
      choice?: RepeatSettings["choice"],
      endOn?: string,
      signal?: AbortSignal,
    ) => Promise<void>;
    onRemoveEvent: (event: CalendarBooking) => void;
    // removes a single occurrence of a repeated draft without asking
    onRemoveOccurrence: (event: CalendarBooking) => void;
    onSelectSlot: (slot: SlotInfo) => CalendarBooking | void;
    // The booking whose details are shown beside the calendar, kept by the
    // parent so that deleting a booking can close its details.
    selectedEvent: CalendarBooking | null;
    onSelectedEventChange: (event: CalendarBooking | null) => void;
  }>;

function BookingCalendar(props: Props) {
  const {
    onRepeatSlot,
    onSelectEvent,
    onSelectSlot,
    onRemoveEvent,
    onRemoveOccurrence,
    selectedEvent: repeatEvent = null,
    onSelectedEventChange,
    ...calendarProps
  } = props;
  // Leaving the day view hides the details but keeps the selection, so they
  // open again on returning to the day view.
  const [detailsHidden, setDetailsHidden] = useState(false);
  const [previousView, setPreviousView] = useState(calendarProps.view);
  if (calendarProps.view !== previousView) {
    setPreviousView(calendarProps.view);
    setDetailsHidden(calendarProps.view !== Views.DAY);
  }
  const setRepeatEvent = (event: CalendarBooking | null) => {
    setDetailsHidden(false);
    onSelectedEventChange?.(event);
  };
  const currentEvent = !repeatEvent
    ? null
    : repeatEvent.draft
      ? (calendarProps.events?.find(
          (event) => event.draft?.id === repeatEvent.draft?.id,
        ) ?? null)
      : (calendarProps.events?.find(
          (event) =>
            event.draft?.id ===
            `draft:${repeatEvent?.start.getTime()}:${repeatEvent?.end.getTime()}`,
        ) ?? repeatEvent);
  const sidebarEvent = detailsHidden
    ? null
    : currentEvent?.draft
      ? {
          ...currentEvent,
          start: new Date(currentEvent.draft.start),
          end: new Date(currentEvent.draft.end),
        }
      : currentEvent;
  return (
    <div className={styles.layout}>
      <div className={styles.calendarWrapper}>
        <Calendar
          localizer={dateLocalizer}
          selectable={true}
          toolbar
          titleAccessor="title"
          startAccessor="start"
          endAccessor="end"
          step={30}
          timeslots={1}
          showMultiDayTimes
          popup
          doShowMoreDrillDown={false}
          views={VIEWS}
          components={{
            event: (eventProps) => (
              <CalendarBookingEvent
                {...eventProps}
                hidePopup={
                  !!onRepeatSlot &&
                  !!eventProps.event.draft &&
                  !eventProps.event.status
                }
                onRemoveEvent={onRemoveEvent}
              />
            ),
            toolbar: CalendarToolbar,
          }}
          culture={CURRENT_LOCALE}
          formats={{
            dayHeaderFormat: DAY_HEADER_FORMAT,
            weekdayFormat: WEEKDAY_FORMAT,
            dayRangeHeaderFormat: weekRangeFormat,
          }}
          dayPropGetter={dayPropGetter}
          slotPropGetter={slotPropGetter}
          eventPropGetter={
            // Selected bookings are only highlighted in the day view.
            onRepeatSlot && calendarProps.view === Views.DAY
              ? getSelectableEventPropGetter(currentEvent?.draft?.id)
              : eventPropGetter
          }
          {...calendarProps}
          tooltipAccessor={
            onRepeatSlot ? () => "" : calendarProps.tooltipAccessor
          }
          onSelectEvent={(event, mouseEvent) => {
            if (onRepeatSlot)
              setRepeatEvent(event.draft && !event.status ? event : null);
            onSelectEvent?.(event, mouseEvent);
          }}
          onSelectSlot={(slot) => {
            const selectedBooking = onSelectSlot?.(slot);
            if (onRepeatSlot && selectedBooking)
              setRepeatEvent(selectedBooking);
          }}
        />
      </div>
      {onRepeatSlot && !sidebarEvent && (
        <aside className={repeatStyles.sidebar} aria-label="Repeat booking">
          <h3>Repeat booking</h3>
          <p>
            Select a new booking in your draft to open its repeat settings here.
          </p>
          <p>
            Drag to select a new booking period to open the repeat settings
            automatically.
          </p>
        </aside>
      )}
      {sidebarEvent && onRepeatSlot && (
        <CalendarBookingRepeatSidebar
          key={
            sidebarEvent.draft
              ? `${sidebarEvent.draft.id}:${sidebarEvent.draft.start}:${sidebarEvent.draft.repeat?.choice ?? "never"}:${sidebarEvent.draft.repeat?.endOn}`
              : `${sidebarEvent.start.getTime()}-${sidebarEvent.end.getTime()}-${sidebarEvent.title}`
          }
          event={sidebarEvent}
          onClose={() => setRepeatEvent(null)}
          onRepeatSlot={onRepeatSlot}
          onRemoveDate={
            onRemoveOccurrence &&
            (({ start, end }) =>
              onRemoveOccurrence({ ...sidebarEvent, start, end }))
          }
        />
      )}
    </div>
  );
}

export default BookingCalendar;
