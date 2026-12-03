import { useCallback, useEffect, useState } from "react";
import { toast } from "react-toastify";
import { Button, Label, List, Segment } from "semantic-ui-react";

import {
  useGetBookings,
  useUpdateBookingStatus,
} from "../../custom-hooks/api/bookings-api";
import { useAppSelector } from "../../redux/hooks";
import { selectCurrentUserDisplayInfo } from "../../redux/slices/current-user-slice";
import {
  BookingData,
  BookingStatus,
  BookingStatusAction,
} from "../../types/bookings";
import { ApiResponseError, resolveApiError } from "../../utils/error-utils";
import { displayDateTimeRange } from "../../utils/transform-utils";

function BookingGuaranteeSection() {
  const { id: userId } = useAppSelector(selectCurrentUserDisplayInfo) ?? {};
  const { getBookings } = useGetBookings();
  const { updateBookingStatus, loading } = useUpdateBookingStatus();
  const [bookings, setBookings] = useState<BookingData[]>([]);

  const refresh = useCallback(async () => {
    if (userId === undefined) {
      return;
    }
    setBookings(
      await getBookings({
        queryParams: {
          guarantorId: userId,
          statuses: [BookingStatus.AwaitingGuarantee],
        },
      }),
    );
  }, [getBookings, userId]);

  useEffect(() => {
    refresh().catch((error) => console.error(error));
  }, [refresh]);

  const onAction = async (id: number, action: BookingStatusAction) => {
    try {
      await updateBookingStatus(id, action);
      toast.success(
        action === BookingStatusAction.Guarantee
          ? "Booking guaranteed and sent to admins"
          : "Booking declined",
      );
      setBookings((current) => current.filter((booking) => booking.id !== id));
    } catch (error) {
      resolveApiError(error as ApiResponseError);
    }
  };

  if (bookings.length === 0) {
    return null;
  }

  return (
    <>
      <h1>
        Bookings to guarantee{" "}
        <Label color="yellow" circular content={bookings.length} />
      </h1>
      <Segment>
        <List divided relaxed verticalAlign="middle">
          {bookings.map(
            ({ id, title, booker, venue, startDateTime, endDateTime }) => (
              <List.Item key={id}>
                <List.Content floated="right">
                  <Button
                    compact
                    size="tiny"
                    color="green"
                    content="Guarantee"
                    disabled={loading}
                    onClick={() => {
                      onAction(id, BookingStatusAction.Guarantee).catch(
                        (error) => console.error(error),
                      );
                    }}
                  />
                  <Button
                    compact
                    size="tiny"
                    basic
                    color="red"
                    content="Decline"
                    disabled={loading}
                    onClick={() => {
                      onAction(id, BookingStatusAction.Decline).catch((error) =>
                        console.error(error),
                      );
                    }}
                  />
                </List.Content>
                <List.Content>
                  <List.Header>{title}</List.Header>
                  <List.Description>
                    {`by ${booker.name} · ${venue.name} · ${displayDateTimeRange(
                      startDateTime,
                      endDateTime,
                    )}`}
                  </List.Description>
                </List.Content>
              </List.Item>
            ),
          )}
        </List>
      </Segment>
    </>
  );
}

export default BookingGuaranteeSection;
