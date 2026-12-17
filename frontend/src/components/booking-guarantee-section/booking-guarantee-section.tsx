import { useCallback, useMemo } from "react";
import { ColumnShape } from "react-base-table";
import { toast } from "react-toastify";
import { Button } from "semantic-ui-react";

import { useUpdateBookingStatus } from "../../custom-hooks/api/bookings-api";
import {
  BookingData,
  BookingStatus,
  BookingStatusAction,
} from "../../types/bookings";
import { ApiResponseError, resolveApiError } from "../../utils/error-utils";
import { BookingViewProps } from "../booking-base-table";
import BookingStatusButton from "../booking-status-button";
import BookingUserTable from "../booking-user-table";
import ConfirmationModalButton from "../confirmation-modal-button";

type Props = {
  bookings: BookingData[];
  // the page owns the list so the tab label can show its count
  onHandled: (updatedBookings: BookingData[]) => void;
  // reload the list, e.g. when the booker cancelled while this page was open
  onFailed: () => void;
};

function BookingGuaranteeSection({ bookings, onHandled, onFailed }: Props) {
  const { updateBookingStatus, loading } = useUpdateBookingStatus();

  // waiting requests first, soonest first; handled ones below, latest first
  const sortedBookings = useMemo(
    () =>
      [...bookings].sort((a, b) => {
        const aWaiting = a.status === BookingStatus.AwaitingGuarantee;
        const bWaiting = b.status === BookingStatus.AwaitingGuarantee;
        if (aWaiting !== bWaiting) {
          return aWaiting ? -1 : 1;
        }
        return aWaiting
          ? a.startDateTime - b.startDateTime
          : b.startDateTime - a.startDateTime;
      }),
    [bookings],
  );

  const StatusRenderer: ColumnShape<BookingViewProps>["cellRenderer"] =
    useCallback(
      ({
        rowData: { id, title, booker, status },
      }: {
        rowData: BookingViewProps;
      }) => {
        // expanded detail rows have no status
        if (!status || id === undefined) {
          return null;
        }

        // once handled, show where the booking stands, as in the main table
        if (status !== BookingStatus.AwaitingGuarantee) {
          return (
            <BookingStatusButton bookingId={id} status={status} guarantorView />
          );
        }

        const onAction = async (action: BookingStatusAction) => {
          try {
            const updatedBookings = await updateBookingStatus(id, action);
            toast.success(
              action === BookingStatusAction.Guarantee
                ? "Booking guaranteed and sent to admins"
                : "Booking declined",
            );
            onHandled(updatedBookings);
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
      bookings={sortedBookings}
      emptyMessage="No guarantor requests yet"
      showBooker
      statusColumnTitle="Status"
      statusCellRenderer={StatusRenderer}
    />
  );
}

export default BookingGuaranteeSection;
