import { useCallback, useEffect, useRef, useState } from "react";
import { useModal } from "react-modal-hook";
import {
  Button,
  Grid,
  Icon,
  Label,
  Message,
  Modal,
  Segment,
  TransitionablePortal,
} from "semantic-ui-react";

import { DEFAULT_ARRAY } from "../../constants";
import { useGetBookings } from "../../custom-hooks/api/bookings-api";
import { DEFAULT_SHORT_NOTICE_WARNING } from "../../custom-hooks/api/venues-api";
import useBookingCreationCalendarState from "../../custom-hooks/use-booking-creation-calendar-state";
import useScrollToTop from "../../custom-hooks/use-scroll-to-top";
import { useAppDispatch, useAppSelector } from "../../redux/hooks";
import {
  backFromBookingPeriodsSelectionAction,
  confirmBookingPeriodsAction,
  selectNewBookingPeriods,
  selectSelectedVenue,
  updateBookingPeriodsAction,
} from "../../redux/slices/booking-creation-slice";
import { selectCurrentUserDisplayInfo } from "../../redux/slices/current-user-slice";
import { BookingStatus } from "../../types/bookings";
import { isShortNoticeBooking } from "../../utils/calendar-utils";
import { displayDateTimeRange } from "../../utils/transform-utils";
import BookingCalendar, { CalendarBooking } from "../booking-calendar";
import BookingCreationShortNoticeWarning from "../booking-creation-short-notice-warning";
import HorizontalLayoutContainer from "../horizontal-layout-container";
import PlaceholderWrapper from "../placeholder-wrapper";
import styles from "./booking-creation-time-slot-selector.module.scss";

function BookingCreationTimeSlotSelector() {
  const { id: venueId, venueFormProps } =
    useAppSelector(selectSelectedVenue) ?? {};
  const newBookingPeriods =
    useAppSelector(selectNewBookingPeriods) ?? DEFAULT_ARRAY;
  const user = useAppSelector(selectCurrentUserDisplayInfo) ?? null;
  const dispatch = useAppDispatch();

  useScrollToTop();

  const { bookings: existingBookings, loading, getBookings } = useGetBookings();
  const { getBookings: getRepeatConflicts, loading: checkingRepeat } =
    useGetBookings();
  const getRepeatBookings = useCallback(
    (startDateTime: number, endDateTime: number) =>
      getRepeatConflicts({
        queryParams: {
          venueId,
          statuses: [BookingStatus.Approved],
          startDateTime,
          endDateTime,
        },
        resolveError: false,
      }),
    [getRepeatConflicts, venueId],
  );

  const [showModal, hideModal] = useModal(
    ({ in: open, onExited }: { in: boolean; onExited: () => void }) => (
      <TransitionablePortal
        transition={{ animation: "fade down" }}
        open={open}
        onHide={onExited}
      >
        <Modal basic open>
          <PlaceholderWrapper
            loading
            loadingMessage="Retrieving booking periods"
            inverted
          />
        </Modal>
      </TransitionablePortal>
    ),
  );

  useEffect(() => {
    if (loading) {
      showModal();
    } else {
      hideModal();
    }
  }, [loading, showModal, hideModal]);

  const didUpdateNewBookingPeriods = useCallback(
    (newBookings: CalendarBooking[]) =>
      dispatch(
        updateBookingPeriodsAction(
          newBookings.map(({ start, end, draft }) => ({
            draft,
            startDateTime: start.getTime(),
            endDateTime: end.getTime(),
          })),
        ),
      ),
    [dispatch],
  );

  const {
    allBookings,
    newBookings,
    visibleDateRange,
    view,
    dateView,
    onRangeChange,
    onView,
    onSelectSlot,
    onNavigate,
    onRepeatSlot,
    onSelectEvent,
    onSelecting,
    removeNewBooking,
    removeNewBookingSeries,
    removeFutureBookings,
    onDrillDown,
  } = useBookingCreationCalendarState({
    existingBookings,
    getRepeatBookings,
    newBookingPeriods,
    user,
    didUpdateNewBookingPeriods,
  });

  // The booking whose details are open; deleting any booking closes them.
  const [selectedBooking, setSelectedBooking] =
    useState<CalendarBooking | null>(null);
  const [deletingBooking, setDeletingBooking] =
    useState<CalendarBooking | null>(null);
  const isFirstOccurrence =
    !!deletingBooking &&
    !newBookings.some(
      (booking) =>
        booking.draft?.id === deletingBooking.draft?.id &&
        booking.start.getTime() < deletingBooking.start.getTime(),
    );
  const requestDelete = (booking: CalendarBooking) => {
    if (booking.status) return;
    const repeat = booking.draft?.repeat;
    if (repeat && repeat.choice !== "never") {
      setDeletingBooking(booking);
    } else {
      removeNewBooking(booking);
      setSelectedBooking(null);
    }
  };
  const confirmDelete = (scope: "one" | "series") => {
    if (!deletingBooking) return;
    if (scope === "one") removeNewBooking(deletingBooking);
    else if (isFirstOccurrence) removeNewBookingSeries(deletingBooking);
    else removeFutureBookings(deletingBooking);
    setDeletingBooking(null);
    setSelectedBooking(null);
  };

  // drafts saved before venues had these settings fall back to the defaults
  const {
    shortNoticeEnabled = DEFAULT_SHORT_NOTICE_WARNING.shortNoticeEnabled,
    shortNoticeDays = DEFAULT_SHORT_NOTICE_WARNING.shortNoticeDays,
    shortNoticeTitle = DEFAULT_SHORT_NOTICE_WARNING.shortNoticeTitle,
    shortNoticeMessage = DEFAULT_SHORT_NOTICE_WARNING.shortNoticeMessage,
  } = venueFormProps ?? {};

  const hasShortNoticeBookings =
    shortNoticeEnabled &&
    newBookings.some((booking) =>
      isShortNoticeBooking(booking, shortNoticeDays),
    );

  const [showShortNoticeWarning, hideShortNoticeWarning] = useModal(
    ({ in: open, onExited }: { in: boolean; onExited: () => void }) => (
      <BookingCreationShortNoticeWarning
        open={open}
        onExited={onExited}
        onClose={hideShortNoticeWarning}
        title={shortNoticeTitle}
        message={shortNoticeMessage}
      />
    ),
    [shortNoticeTitle, shortNoticeMessage],
  );

  const hasShownShortNoticeWarning = useRef(false);

  useEffect(() => {
    if (hasShortNoticeBookings && !hasShownShortNoticeWarning.current) {
      hasShownShortNoticeWarning.current = true;
      showShortNoticeWarning();
    }
  }, [hasShortNoticeBookings, showShortNoticeWarning]);

  useEffect(() => {
    const { start, end } = visibleDateRange;
    const startDateTime = start.getTime();
    const endDateTime = end.getTime();

    getBookings({
      queryParams: {
        venueId,
        statuses: [
          BookingStatus.Approved,
          BookingStatus.Pending,
          BookingStatus.AwaitingGuarantee,
        ],
        startDateTime,
        endDateTime,
      },
    }).catch((error) => console.error(error));
  }, [getBookings, venueId, visibleDateRange]);

  return (
    <>
      <Modal
        open={!!deletingBooking}
        onClose={() => setDeletingBooking(null)}
        size="tiny"
        className={styles.deleteModal}
        aria-labelledby="delete-booking-title"
        aria-describedby="delete-booking-description"
      >
        <Modal.Header id="delete-booking-title">
          You’re deleting an event.
        </Modal.Header>
        <Modal.Content>
          <p id="delete-booking-description">
            {isFirstOccurrence
              ? "Do you want to delete all occurrences of this event, or only the selected occurrence?"
              : "Do you want to delete this and all future occurrences of this event, or only the selected occurrence?"}
          </p>
          {deletingBooking && (
            <p>
              {displayDateTimeRange(deletingBooking.start, deletingBooking.end)}
            </p>
          )}
        </Modal.Content>
        <Modal.Actions>
          <Button color="red" fluid onClick={() => confirmDelete("one")}>
            Delete Only This Event
          </Button>
          <Button
            basic
            color="red"
            fluid
            onClick={() => confirmDelete("series")}
          >
            {isFirstOccurrence ? "Delete All" : "Delete All Future Events"}
          </Button>
          <Button fluid autoFocus onClick={() => setDeletingBooking(null)}>
            Cancel
          </Button>
        </Modal.Actions>
      </Modal>
      <Segment>
        <Message info icon>
          <Icon name="info circle" />
          <Message.Content>
            <p>
              There are 3 possible types of booking statuses in this calendar:
            </p>
            <Grid
              verticalAlign="middle"
              padded="vertically"
              columns="2"
              stackable
            >
              <Grid.Row className={styles.statusRow}>
                <Grid.Column textAlign="center" width="3">
                  <Label className={styles.status} color="teal" content="New" />
                </Grid.Column>
                <Grid.Column width="13">
                  <p>Newly selected booking</p>
                </Grid.Column>
              </Grid.Row>

              <Grid.Row className={styles.statusRow}>
                <Grid.Column textAlign="center" width="3">
                  <Label
                    className={styles.status}
                    color="green"
                    content="Approved"
                  />
                </Grid.Column>
                <Grid.Column width="13">
                  <p>Existing approved booking.</p>
                </Grid.Column>
              </Grid.Row>

              <Grid.Row className={styles.statusRow}>
                <Grid.Column textAlign="center" width="3">
                  <Label
                    className={styles.status}
                    color="orange"
                    content="Pending"
                  />
                </Grid.Column>
                <Grid.Column width="13">
                  <p>Existing booking which has yet to be approved.</p>
                </Grid.Column>
              </Grid.Row>
            </Grid>
            <p>
              <strong>Note:</strong> You are <strong>not</strong> allowed to
              make <Label as="span" color="teal" content="New" /> bookings which
              overlap with existing{" "}
              <Label as="span" color="green" content="Approved" /> bookings. You
              may request a time that overlaps a{" "}
              <Label as="span" color="orange" content="Pending" /> booking; an
              admin will approve one request and the overlapping requests will
              be rejected.
            </p>
          </Message.Content>
        </Message>

        <Segment>
          <Label
            attached="top left"
            content="Selected time slot(s)"
            size="large"
          />
          <Label.Group>
            {newBookings.map((booking) => {
              const { start, end } = booking;

              const label = displayDateTimeRange(start, end);

              return (
                <Label
                  as="a"
                  key={label}
                  color="teal"
                  content={label}
                  onClick={(e) => {
                    setSelectedBooking(booking);
                    onSelectEvent(booking, e, true);
                  }}
                  onRemove={(e) => {
                    e.stopPropagation();
                    removeNewBooking(booking);
                    setSelectedBooking(null);
                  }}
                />
              );
            })}
          </Label.Group>
        </Segment>

        <h2>{venueFormProps?.name} Bookings</h2>
        <BookingCalendar
          events={allBookings}
          view={view}
          date={dateView}
          scrollToTime={dateView}
          onRangeChange={onRangeChange}
          onView={onView}
          onSelectSlot={onSelectSlot}
          onNavigate={onNavigate}
          onSelectEvent={onSelectEvent}
          onSelecting={onSelecting}
          onDoubleClickEvent={requestDelete}
          onRemoveEvent={requestDelete}
          onRemoveOccurrence={removeNewBooking}
          onDrillDown={onDrillDown}
          onRepeatSlot={onRepeatSlot}
          selectedEvent={selectedBooking}
          onSelectedEventChange={setSelectedBooking}
          selectable
          longPressThreshold={50}
        />
      </Segment>

      <Segment secondary>
        <HorizontalLayoutContainer justify="space between">
          <Button
            color="black"
            content="Back"
            onClick={() => dispatch(backFromBookingPeriodsSelectionAction())}
          />

          <Button
            color="blue"
            content="Next"
            onClick={() => dispatch(confirmBookingPeriodsAction())}
            disabled={newBookingPeriods.length === 0 || checkingRepeat}
          />
        </HorizontalLayoutContainer>
      </Segment>
    </>
  );
}

export default BookingCreationTimeSlotSelector;
