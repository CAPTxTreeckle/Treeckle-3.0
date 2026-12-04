import { toast } from "react-toastify";
import { Button, List, Segment } from "semantic-ui-react";

import { useUpdateBookingStatus } from "../../custom-hooks/api/bookings-api";
import { BookingData, BookingStatusAction } from "../../types/bookings";
import { ApiResponseError, resolveApiError } from "../../utils/error-utils";
import { displayDateTimeRange } from "../../utils/transform-utils";
import ConfirmationModalButton from "../confirmation-modal-button";

type Props = {
  bookings: BookingData[];
  // the page owns the list so the tab label can show its count
  onHandled: (bookingId: number) => void;
  // reload the list, e.g. when the booker cancelled while this page was open
  onFailed: () => void;
};

function BookingGuaranteeSection({ bookings, onHandled, onFailed }: Props) {
  const { updateBookingStatus, loading } = useUpdateBookingStatus();

  const onAction = async (id: number, action: BookingStatusAction) => {
    try {
      await updateBookingStatus(id, action);
      toast.success(
        action === BookingStatusAction.Guarantee
          ? "Booking guaranteed and sent to admins"
          : "Booking declined",
      );
      onHandled(id);
    } catch (error) {
      resolveApiError(error as ApiResponseError);
      onFailed();
    }
  };

  if (bookings.length === 0) {
    return (
      <Segment textAlign="center" secondary>
        No guarantor requests right now
      </Segment>
    );
  }

  return (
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
                    onAction(id, BookingStatusAction.Guarantee).catch((error) =>
                      console.error(error),
                    );
                  }}
                />
                {/* declining rejects the booking for good, so confirm first */}
                <ConfirmationModalButton
                  compact
                  size="tiny"
                  basic
                  color="red"
                  content="Decline"
                  disabled={loading}
                  getConfirmationModalProps={({ hideModal }) => ({
                    title: "Decline Booking",
                    content: `Decline "${title}" by ${booker.name}? The booking will be rejected and this cannot be undone.`,
                    yesButtonProps: {
                      onClick: () => {
                        hideModal();
                        onAction(id, BookingStatusAction.Decline).catch(
                          (error) => console.error(error),
                        );
                      },
                    },
                  })}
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
  );
}

export default BookingGuaranteeSection;
