import { useMemo } from "react";
import { Column } from "react-base-table";
import { Segment } from "semantic-ui-react";
import styles from "./booking-user-table.module.scss";

import {
  BOOKER,
  CREATED_AT,
  CREATED_AT_STRING,
  DATE_FORMAT,
  END_DATE_TIME_STRING,
  EVENT_DATE_STRING,
  EVENT_TIME_RANGE,
  ID,
  NAME,
  START_DATE_TIME,
  START_DATE_TIME_STRING,
  START_TIME_MINS,
  STATUS,
  TITLE,
  VENUE,
} from "../../constants";
import useTableState, {
  TableStateOptions,
} from "../../custom-hooks/use-table-state";
import { useAppSelector, useDeepEqualAppSelector } from "../../redux/hooks";
import {
  selectBookingsByUserId,
  selectBookingsLoadingState,
} from "../../redux/slices/bookings-slice";
import { selectCurrentUserDisplayInfo } from "../../redux/slices/current-user-slice";
import {
  dateTimeToTimeMins,
  displayDateTime,
  displayTimeRange,
} from "../../utils/transform-utils";
import { BookingData } from "../../types/bookings";
import BookingBaseTable, { BookingViewProps } from "../booking-base-table";
import PlaceholderWrapper from "../placeholder-wrapper";
import SearchBar from "../search-bar";

const VENUE_NAME = `${VENUE}.${NAME}`;
const BOOKER_NAME = `${BOOKER}.${NAME}`;

const BOOKING_ADMIN_TABLE_STATE_OPTIONS: TableStateOptions = {
  searchKeys: [
    ID,
    TITLE,
    VENUE_NAME,
    BOOKER_NAME,
    EVENT_TIME_RANGE,
    CREATED_AT_STRING,
    STATUS,
  ],
};

type Props = {
  // defaults to the current user's own bookings
  bookings?: BookingData[];
  emptyMessage?: string;
  showBooker?: boolean;
  statusCellRenderer?: React.ComponentProps<
    typeof BookingBaseTable
  >["statusCellRenderer"];
  statusColumnTitle?: string;
};

function BookingUserTable({
  bookings,
  emptyMessage = "No booking requests found",
  showBooker = false,
  statusCellRenderer,
  statusColumnTitle,
}: Props) {
  const { id: userId } =
    useDeepEqualAppSelector(selectCurrentUserDisplayInfo) ?? {};
  const userBookings = useAppSelector((state) =>
    selectBookingsByUserId(state, userId ?? 0),
  );
  const loading = useAppSelector(selectBookingsLoadingState);
  const shownBookings = bookings ?? userBookings;

  const bookingViewData: BookingViewProps[] = useMemo(
    () =>
      shownBookings.map((booking) => ({
        ...booking,
        [START_TIME_MINS]: dateTimeToTimeMins(booking.startDateTime),
        [START_DATE_TIME_STRING]: displayDateTime(booking.startDateTime),
        [END_DATE_TIME_STRING]: displayDateTime(booking.endDateTime),
        [EVENT_DATE_STRING]: displayDateTime(
          booking.startDateTime,
          DATE_FORMAT,
        ),
        [EVENT_TIME_RANGE]: displayTimeRange(
          booking.startDateTime,
          booking.endDateTime,
        ),
        [CREATED_AT_STRING]: displayDateTime(booking.createdAt),
        children: [{ [ID]: `${booking.id}-details`, booking }],
      })),
    [shownBookings],
  );

  const { processedData, sortBy, setSortBy, onSearchValueChange } =
    useTableState(bookingViewData, BOOKING_ADMIN_TABLE_STATE_OPTIONS);

  return (
    <Segment.Group raised>
      <Segment secondary>
        <SearchBar fluid onSearchValueChange={onSearchValueChange} />
      </Segment>

      <BookingBaseTable
        data={processedData}
        emptyRenderer={() => (
          <PlaceholderWrapper
            showDefaultMessage={!loading}
            defaultMessage={emptyMessage}
            placeholder
          />
        )}
        overlayRenderer={
          <PlaceholderWrapper
            dimmed
            placeholder
            loading={loading}
            fillParent
            loadingMessage="Retrieving booking requests"
          />
        }
        sortBy={sortBy}
        setSortBy={setSortBy}
        defaultStatusColumnWidth={210}
        defaultActionColumnWidth={50}
        statusCellRenderer={statusCellRenderer}
        statusColumnTitle={statusColumnTitle}
      >
        <Column<BookingViewProps>
          key={TITLE}
          dataKey={TITLE}
          title="Booking Title"
          width={330}
          resizable
          sortable
          cellRenderer={({ cellData, rowData }) => (
            <div className={styles.userTableCell}>
              {cellData}
              {/* the guarantor needs to see who is asking; expanded detail rows have no booker */}
              {showBooker && rowData.booker && (
                <div className={styles.bookedBy}>by {rowData.booker.name}</div>
              )}
            </div>
          )}
          headerRenderer={({ column }) => (
            <div className={styles.userTableHeader}>{column.title}</div>
          )}
        />
        <Column<BookingViewProps>
          key={VENUE_NAME}
          dataKey={VENUE_NAME}
          title="Venue"
          width={230}
          resizable
          sortable
        />
        <Column<BookingViewProps>
          key={START_DATE_TIME}
          dataKey={EVENT_DATE_STRING}
          title="Date"
          width={150}
          resizable
          sortable
        />
        <Column<BookingViewProps>
          key={START_TIME_MINS}
          dataKey={EVENT_TIME_RANGE}
          title="Time"
          width={190}
          resizable
          sortable
        />
        <Column<BookingViewProps>
          key={CREATED_AT}
          dataKey={CREATED_AT_STRING}
          title="Created at"
          width={210}
          resizable
          sortable
        />
      </BookingBaseTable>
    </Segment.Group>
  );
}

export default BookingUserTable;
