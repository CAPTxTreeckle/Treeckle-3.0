import { useCallback, useState, useRef, useEffect } from "react";
import { AutoResizer, Column, ColumnShape, RowKey } from "react-base-table";
import { Segment, Checkbox } from "semantic-ui-react";

import {
  ACTION,
  CHECKBOX,
  CREATED_AT_STRING,
  EVENT_TIME_RANGE,
  ID,
  START_DATE_TIME_STRING,
  START_TIME_MINS,
  STATUS,
} from "../../constants";
import { useGetSingleBooking } from "../../custom-hooks/api/bookings-api";
import { useAppDispatch } from "../../redux/hooks";
import { updateBookingsAction } from "../../redux/slices/bookings-slice";
import { BookingData } from "../../types/bookings";
import BookingDetailsView from "../booking-details-view";
import BookingStatusButton from "../booking-status-button";
import Table, { TableProps } from "../table";
import styles from "./admin-booking-base-table.module.scss";

export type BookingViewProps = BookingData & {
  [START_TIME_MINS]: number;
  [START_DATE_TIME_STRING]: string;
  [EVENT_TIME_RANGE]: string;
  [CREATED_AT_STRING]: string;
  booking?: BookingData;
  children: { [ID]: string; booking: BookingData }[];
};

type Props = Partial<TableProps<BookingViewProps>> & {
  adminView?: boolean;
  defaultStatusColumnWidth?: number;
  defaultActionColumnWidth?: number;
  selectedBookingIds?: Set<number>;
  onSelectionChange?: (selectedIds: Set<number>) => void;
};

const RowRenderer: TableProps<BookingViewProps>["rowRenderer"] = ({
  rowData: { booking },
  cells,
  columns,
}: {
  rowData: BookingViewProps;
  cells: React.ReactNode[];
  columns: ColumnShape<BookingViewProps>;
}) =>
  // Only render details if there are booking details
  // and the column is not the frozen column
  booking && columns.length > 1 ? (
    <Segment className={styles.extraContentContainer} basic>
      <BookingDetailsView
        className={styles.detailsContainer}
        booking={booking}
      />
    </Segment>
  ) : (
    cells
  );

function BookingBaseTable({
  adminView = false,
  defaultStatusColumnWidth = 100,
  defaultActionColumnWidth = 100,
  selectedBookingIds = new Set(),
  onSelectionChange,

  children,
  ...props
}: Props) {
  const { getSingleBooking } = useGetSingleBooking();
  const dispatch = useAppDispatch();

  const StatusButtonRenderer: ColumnShape<BookingViewProps>["cellRenderer"] =
    useCallback(
      ({
        rowData: { status, id, guarantorDeclined },
      }: {
        rowData: BookingViewProps;
      }) =>
        status &&
        id !== undefined && (
          <BookingStatusButton
            bookingId={id}
            status={status}
            adminView={adminView}
            locked={guarantorDeclined}
          />
        ),
      [adminView],
    );

  const selectedIdsRef = useRef(selectedBookingIds);

  useEffect(() => {
    selectedIdsRef.current = selectedBookingIds;
  }, [selectedBookingIds]);

  const CheckboxRenderer: ColumnShape<BookingViewProps>["cellRenderer"] =
    useCallback(
      ({ rowData: { id, booking } }: { rowData: BookingViewProps }) => {
        if (id === undefined || booking) return null;
        const isChecked = selectedBookingIds.has(id);
        return (
          <div onClick={(e) => e.stopPropagation()}>
            <Checkbox
              checked={isChecked}
              onChange={() => {
                const currentSet = selectedIdsRef.current;
                const newSelected = new Set(currentSet);
                if (currentSet.has(id)) {
                  newSelected.delete(id);
                } else {
                  newSelected.add(id);
                }
                if (onSelectionChange) {
                  onSelectionChange(newSelected);
                }
              }}
            />
          </div>
        );
      },
      [selectedBookingIds, onSelectionChange],
    );

  const [expandedRowKeys, setExpandedRowKeys] = useState<RowKey[]>([]);
  const onRowExpand: TableProps<BookingViewProps>["onRowExpand"] = ({
    expanded,
    rowData: { id, formResponseData },
  }) => {
    if (!expanded || formResponseData) {
      return;
    }
    getSingleBooking(id)
      .then((booking) => {
        if (booking) {
          dispatch(updateBookingsAction({ bookings: [booking] }));
        } else {
          console.error("Failed to update booking details for booking ID", id);
        }
      })
      .catch((error) => console.error(error));
  };

  return (
    <Segment className={styles.bookingBaseTable}>
      <AutoResizer>
        {({ width, height }) => (
          <Table<BookingViewProps>
            width={width}
            height={height}
            ignoreFunctionInColumnCompare={false}
            rowRenderer={RowRenderer}
            estimatedRowHeight={50}
            fixed
            expandColumnKey={ACTION}
            onRowExpand={onRowExpand}
            expandedRowKeys={expandedRowKeys}
            rowEventHandlers={{
              onClick: ({ rowData, rowKey, rowIndex }) => {
                if (!rowData.children || rowData.children.length === 0) return;
                if (expandedRowKeys.includes(rowKey))
                  setExpandedRowKeys(
                    expandedRowKeys.filter((x) => x !== rowKey),
                  );
                else {
                  setExpandedRowKeys([...expandedRowKeys, rowKey]);
                  onRowExpand({ expanded: true, rowData, rowIndex, rowKey });
                }
              },
            }}
            {...props}
          >
            <Column<BookingViewProps>
              key={CHECKBOX}
              title=""
              width={50}
              align="center"
              cellRenderer={CheckboxRenderer}
              resizable={false}
              frozen="left"
            />
            {children}
            <Column<BookingViewProps>
              key={STATUS}
              title="Status"
              width={defaultStatusColumnWidth}
              sortable
              align="center"
              cellRenderer={StatusButtonRenderer}
              resizable
            />
            <Column<BookingViewProps>
              key={ACTION}
              title=""
              width={defaultActionColumnWidth}
              align="center"
              frozen="right"
            />
          </Table>
        )}
      </AutoResizer>
    </Segment>
  );
}

export default BookingBaseTable;
