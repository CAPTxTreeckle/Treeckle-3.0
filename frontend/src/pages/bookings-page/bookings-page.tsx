import { useCallback, useEffect, useMemo, useState } from "react";
import { Link } from "react-router-dom";
import { Button, Icon, Label, Popup } from "semantic-ui-react";
import { useMediaQuery } from "react-responsive";

import BookingGuaranteeSection from "../../components/booking-guarantee-section";
import BookingUserCalendar from "../../components/booking-user-calendar";
import BookingUserTable from "../../components/booking-user-table";
import HorizontalLayoutContainer from "../../components/horizontal-layout-container";
import Tab, { TabOption } from "../../components/tab";
import { useGetBookings } from "../../custom-hooks/api/bookings-api";
import useScrollToTop from "../../custom-hooks/use-scroll-to-top";
import {
  useAppDispatch,
  useAppSelector,
  useDeepEqualAppSelector,
} from "../../redux/hooks";
import {
  selectBookingsLoadingState,
  setBookingsAction,
  updateBookingsAction,
} from "../../redux/slices/bookings-slice";
import { selectCurrentUserDisplayInfo } from "../../redux/slices/current-user-slice";
import { BOOKINGS_CREATION_PATH } from "../../routes/paths";
import { BookingData, BookingStatus } from "../../types/bookings";

function BookingsPage() {
  const { name } = useAppSelector(selectCurrentUserDisplayInfo) ?? {};

  const isTabletOrLarger = useMediaQuery({ query: "(min-width: 768px)" });

  const { getBookings: _getBookings } = useGetBookings();
  const { getBookings: getGuaranteeBookings } = useGetBookings();
  const [guaranteeBookings, setGuaranteeBookings] = useState<BookingData[]>([]);
  const loading = useAppSelector(selectBookingsLoadingState);
  const { id: userId } =
    useDeepEqualAppSelector(selectCurrentUserDisplayInfo) ?? {};

  const dispatch = useAppDispatch();

  useScrollToTop();

  const getBookings = useCallback(
    async (bookingsAction: typeof setBookingsAction) => {
      dispatch(bookingsAction({ loading: true }));
      const [bookings, toGuarantee] = await Promise.all([
        _getBookings({ queryParams: { userId } }),
        getGuaranteeBookings({
          queryParams: {
            // every status, so handled and past requests stay listed
            guarantorId: userId,
            // details rows open without a second request
            fullDetails: true,
          },
        }),
      ]);
      dispatch(bookingsAction({ bookings, loading: false }));
      setGuaranteeBookings(toGuarantee);
    },
    [_getBookings, getGuaranteeBookings, dispatch, userId],
  );

  const tabOptions: TabOption[] = useMemo(() => {
    const awaitingCount = guaranteeBookings.filter(
      (booking) => booking.status === BookingStatus.AwaitingGuarantee,
    ).length;

    return [
      {
        name: "Table",
        pane: <BookingUserTable />,
      },
      {
        key: "guarantee",
        name: awaitingCount
          ? `Guarantor requests (${awaitingCount})`
          : "Guarantor requests",
        label: (
          <>
            Guarantor Requests
            {awaitingCount > 0 && (
              <Label color="yellow" circular size="small">
                {awaitingCount}
              </Label>
            )}
          </>
        ),
        pane: (
          <BookingGuaranteeSection
            bookings={guaranteeBookings}
            onHandled={(updatedBookings) =>
              setGuaranteeBookings((current) =>
                current.map(
                  (booking) =>
                    updatedBookings.find(({ id }) => id === booking.id) ??
                    booking,
                ),
              )
            }
            onFailed={() => {
              getBookings(updateBookingsAction).catch((error) =>
                console.error(error),
              );
            }}
          />
        ),
      },
      {
        name: "Calendar",
        pane: <BookingUserCalendar />,
      },
    ];
  }, [guaranteeBookings, getBookings]);

  useEffect(() => {
    getBookings(setBookingsAction).catch((error) => console.error(error));
  }, [getBookings]);

  return (
    <>
      <h2>Welcome, {name}!</h2>
      <p>
        <strong>Note:</strong> Treeckle is currently in development and we are
        working hard towards making residential life better for you. For urgent
        queries or if you have found any bugs, please contact us at
        treeckle@googlegroups.com.
      </p>
      <h1>
        <HorizontalLayoutContainer align="center">
          <span>My Bookings</span>

          <Popup
            content="Refresh"
            trigger={
              <Button
                icon="redo alternate"
                color="blue"
                onClick={() => {
                  getBookings(updateBookingsAction).catch((error) =>
                    console.error(error),
                  );
                }}
                loading={loading}
                disabled={loading}
              />
            }
            position="top center"
            hideOnScroll
          />
        </HorizontalLayoutContainer>
      </h1>
      <Button
        animated="vertical"
        fluid
        color="teal"
        as={Link}
        to={BOOKINGS_CREATION_PATH}
      >
        <Button.Content hidden content="Create New Bookings" />
        <Button.Content visible content={<Icon name="plus" fitted />} />
      </Button>

      {isTabletOrLarger ? <div /> : <br />}

      <Tab options={tabOptions} showTitle={false} />
    </>
  );
}

export default BookingsPage;
