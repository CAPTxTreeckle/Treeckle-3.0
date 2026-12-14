import { useCallback } from "react";
import { ColumnShape } from "react-base-table";
import { toast } from "react-toastify";
import { Button } from "semantic-ui-react";

import { useUpdateBookingStatus } from "../../custom-hooks/api/bookings-api";
import { BookingData, BookingStatusAction } from "../../types/bookings";
import { ApiResponseError, resolveApiError } from "../../utils/error-utils";
import { BookingViewProps } from "../booking-base-table";
import BookingUserTable from "../booking-user-table";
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

  const ActionRenderer: ColumnShape<BookingViewProps>["cellRenderer"] =
    useCallback(
      ({ rowData: { id, title, booker } }: { rowData: BookingViewProps }) => {
        const onAction = async (action: BookingStatusAction) => {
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

        return (
          // clicking a button shouldn't also open/close the row's details
          <div onClick={(event) => event.stopPropagation()}>
            <Button
              compact
              size="tiny"
              color="green"
              content="Guarantee"
              disabled={loading}
              onClick={() => {
                onAction(BookingStatusAction.Guarantee).catch((error) =>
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
                    onAction(BookingStatusAction.Decline).catch((error) =>
                      console.error(error),
                    );
                  },
                },
              })}
            />
          </div>
        );
      },
      [updateBookingStatus, loading, onHandled, onFailed],
    );

  return (
    <BookingUserTable
      bookings={bookings}
      emptyMessage="No guarantor requests right now"
      showBooker
      statusColumnTitle="Action"
      statusCellRenderer={ActionRenderer}
    />
  );
}

export default BookingGuaranteeSection;
