import type { RepeatRule } from "../utils/booking-recurrence";
import { SemanticCOLORS } from "semantic-ui-react";

import {
  ACTION,
  BOOKER,
  BOOKING_FORM_RESPONSES,
  DATE_TIME_RANGES,
  END_DATE_TIME,
  FORM_RESPONSE_DATA,
  FULL_DETAILS,
  RESPONSE,
  START_DATE_TIME,
  STATUS,
  STATUSES,
  TITLE,
  USER_ID,
  VENUE,
  VENUE_ID,
} from "../constants";
import { BaseData } from "./base";
import { UserData } from "./users";
import { BookingFormFieldProps, VenueData } from "./venues";

export type BookingGetQueryParams = {
  [USER_ID]?: number | string | null;
  guarantorId?: number | string | null;
  [VENUE_ID]?: number | string | null;
  venueName?: string | null;
  title?: string | null;
  dateFilter?: BookingDateFilter | null;
  [START_DATE_TIME]?: number | string | null;
  [END_DATE_TIME]?: number | string | null;
  [STATUSES]?: BookingStatus[] | null;
  [FULL_DETAILS]?: boolean | string | number | null;
};

export type BookingDateFilter =
  | "today"
  | "tomorrow"
  | "next3days"
  | "nextweek"
  | "next2weeks"
  | "nextmonth"
  | "next3months"
  | "nextyear"
  | "yesterday"
  | "last3days"
  | "lastweek"
  | "last2weeks"
  | "lastmonth"
  | "last3months"
  | "lastyear";

export type BookingAnalyticsDirection = "past" | "future";

export type BookingAnalyticsQueryParams = {
  direction: BookingAnalyticsDirection;
  periodDays: 1 | 7 | 14 | 30 | 90 | 180 | 365 | 730 | 1095 | 1825;
};

export type VenueBookingAnalytics = {
  venueId: number;
  venueName: string;
  awaitingGuaranteeCount: number;
  approvedCount: number;
  pendingCount: number;
  rejectedCount: number;
  declinedCount: number;
  cancelledCount: number;
};

export type BookerFrequencyAnalytics = {
  label: string;
  count: number;
};

export type BookingAnalyticsData = {
  direction: BookingAnalyticsDirection;
  periodDays: number;
  startDateTime: number;
  endDateTime: number;
  venueBreakdown: VenueBookingAnalytics[];
  uniqueBookers: number;
  bookerFrequency: BookerFrequencyAnalytics[];
};

export type BookingPostData = {
  [TITLE]: string;
  [VENUE_ID]: number;
  // Non-repeating time slots.
  [DATE_TIME_RANGES]: DateTimeRange[];
  // Repeated time slots with their repeat rule, so the server can check them.
  repeats?: RepeatPostData[];
  // IANA time zone the repeats were chosen in, e.g. Asia/Singapore.
  timeZone?: string;
  [FORM_RESPONSE_DATA]: BookingFormResponse[];
  guarantorEmail: string;
};

export type RepeatPostData = DateTimeRange & {
  rule: RepeatRule;
  count?: number;
  endOn?: string;
  [DATE_TIME_RANGES]: DateTimeRange[];
};

export type DateTimeRange = {
  [START_DATE_TIME]: number;
  [END_DATE_TIME]: number;
};

export type BookingData = BaseData & {
  [TITLE]: string;
  [BOOKER]: UserData;
  guarantor?: UserData | null;
  [VENUE]: VenueData;
  [START_DATE_TIME]: number;
  [END_DATE_TIME]: number;
  [STATUS]: BookingStatus;
  [FORM_RESPONSE_DATA]?: BookingFormResponse[];
};

export type BookingFormResponse = BookingFormFieldProps & {
  [RESPONSE]: string | boolean;
};

export type BookingFormProps = {
  [TITLE]: string;
  [BOOKING_FORM_RESPONSES]?: BookingFormResponse[];
};

export type BookingPatchData = {
  [ACTION]: BookingStatusAction;
};

export type BulkBookingPatchData = {
  booking_ids: number[];
  [ACTION]: BookingStatusAction;
};

export enum BookingStatusAction {
  Revoke = "REVOKE",
  Approve = "APPROVE",
  Reject = "REJECT",
  Cancel = "CANCEL",
  Guarantee = "GUARANTEE",
  Decline = "DECLINE",
}

export enum BookingStatus {
  AwaitingGuarantee = "AWAITING_GUARANTEE",
  Pending = "PENDING",
  Approved = "APPROVED",
  Rejected = "REJECTED",
  // the guarantor said no: final, admins can't change it
  Declined = "DECLINED",
  Cancelled = "CANCELLED",
}

export const BOOKING_STATUS_DETAILS = new Map<
  BookingStatus,
  { color: SemanticCOLORS }
>([
  [
    BookingStatus.Approved,
    {
      color: "green",
    },
  ],
  [BookingStatus.Cancelled, { color: "grey" }],
  [BookingStatus.Declined, { color: "brown" }],
  [BookingStatus.AwaitingGuarantee, { color: "yellow" }],
  [BookingStatus.Pending, { color: "orange" }],
  [
    BookingStatus.Rejected,
    {
      color: "red",
    },
  ],
]);

export enum BookingCreationStep {
  Category = 0,
  Venue,
  TimeSlot,
  Form,
  Finalize,
  __length,
}
