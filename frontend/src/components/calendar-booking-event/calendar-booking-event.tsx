import React from "react";
import { Icon, Popup } from "semantic-ui-react";

import { displayDateTimeRange } from "../../utils/transform-utils";
import { CalendarBooking } from "../booking-calendar";
import UserNameRenderer from "../user-name-renderer";
import styles from "./calendar-booking-event.module.scss";

type Props = {
  title: string;
  event: CalendarBooking;
  hidePopup?: boolean;
  onRemoveEvent?: (event: CalendarBooking) => void;
};

function CalendarBookingEvent({
  title,
  event,
  hidePopup = false,
  onRemoveEvent,
}: Props) {
  const titleContent = <div className={styles.titleContainer}>{title}</div>;
  const removeIcon = onRemoveEvent && !event.status && (
    <Icon
      name="close"
      link
      className={styles.removeIcon}
      aria-label="Remove time slot"
      onDoubleClick={(e: React.MouseEvent) => e.stopPropagation()}
      onClick={(e: React.MouseEvent) => {
        e.stopPropagation();
        onRemoveEvent(event);
      }}
    />
  );
  if (hidePopup)
    return (
      <>
        {removeIcon}
        {titleContent}
      </>
    );
  return (
    <>
      {removeIcon}
      <Popup
        onClick={(e: React.MouseEvent<HTMLDivElement, MouseEvent>) =>
          e.stopPropagation()
        }
        trigger={titleContent}
        header={title}
        content={
          <Popup.Content>
            {event.booker && (
              <div>
                <UserNameRenderer
                  cellData={event.booker}
                  rowData={event.booker}
                />
              </div>
            )}
            {event.venueName && <div>{event.venueName}</div>}
            <div>{displayDateTimeRange(event.start, event.end)}</div>
          </Popup.Content>
        }
        openOnTriggerMouseEnter
        hoverable
        hideOnScroll
      />
    </>
  );
}

export default CalendarBookingEvent;
