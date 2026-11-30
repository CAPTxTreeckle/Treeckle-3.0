import React from "react";
import { Popup } from "semantic-ui-react";

import { displayDateTimeRange } from "../../utils/transform-utils";
import { CalendarBooking } from "../booking-calendar";
import UserNameRenderer from "../user-name-renderer";
import styles from "./calendar-booking-event.module.scss";

type Props = {
  title: string;
  event: CalendarBooking;
  hidePopup?: boolean;
};

function CalendarBookingEvent({ title, event, hidePopup = false }: Props) {
  if (hidePopup) return <div className={styles.titleContainer}>{title}</div>;
  return (
    <Popup
      onClick={(e: React.MouseEvent<HTMLDivElement, MouseEvent>) =>
        e.stopPropagation()
      }
      trigger={<div className={styles.titleContainer}>{title}</div>}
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
  );
}

export default CalendarBookingEvent;
