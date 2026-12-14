import {
  addDays,
  addMonths,
  addWeeks,
  differenceInCalendarDays,
  getDate,
  getDay,
  getMonth,
  startOfWeek,
  endOfDay,
  parseISO,
} from "date-fns";
import type { DateRange } from "react-big-calendar";

export type RepeatFrequency = "daily" | "weekly" | "monthly" | "yearly";
export type RepeatRule = {
  frequency: RepeatFrequency;
  interval: number;
  weekdays?: number[];
  monthDays?: number[];
  months?: number[];
};
export const MAX_REPEAT_WEEKS = 20;
export const MAX_REPEAT_COUNT = MAX_REPEAT_WEEKS * 7;
export const REPEAT_LIMIT_MESSAGE =
  "Repeats cannot extend beyond 20 weeks from the first booking.";

export function getMaximumRepeatEndDate(start: Date): Date {
  return endOfDay(addWeeks(start, MAX_REPEAT_WEEKS));
}
export const MAX_REPEAT_INTERVAL = 52;

/** Additional occurrences, excluding the original. Nonexistent month/leap dates are skipped. */
export function getBookingRecurrences(
  start: Date,
  end: Date,
  count: number,
  rule: RepeatRule,
  until?: Date,
): DateRange[] {
  if (
    !Number.isFinite(start.getTime()) ||
    !Number.isFinite(end.getTime()) ||
    end <= start
  )
    throw new Error("Choose a valid booking period.");
  if (!["daily", "weekly", "monthly", "yearly"].includes(rule.frequency))
    throw new Error("Choose a valid repeat frequency.");
  if (until && (!Number.isFinite(until.getTime()) || until < start))
    throw new Error("Choose an end date on or after the booking starts.");
  const maximumEndDate = getMaximumRepeatEndDate(start);
  if (until && until > maximumEndDate) throw new Error(REPEAT_LIMIT_MESSAGE);
  const horizon = until ?? maximumEndDate;
  if (
    !until &&
    (!Number.isInteger(count) || count < 1 || count > MAX_REPEAT_COUNT)
  )
    throw new Error(`Choose 1–${MAX_REPEAT_COUNT} additional bookings.`);
  if (
    !Number.isInteger(rule.interval) ||
    rule.interval < 1 ||
    rule.interval > MAX_REPEAT_INTERVAL
  )
    throw new Error(`Choose an interval from 1–${MAX_REPEAT_INTERVAL}.`);
  const days = Array.from(new Set(rule.weekdays ?? [getDay(start)])).sort();
  if (
    rule.frequency === "weekly" &&
    (!days.length ||
      days.some((day) => !Number.isInteger(day) || day < 0 || day > 6))
  )
    throw new Error("Select at least one day.");
  const monthDays = Array.from(
    new Set(rule.monthDays ?? [getDate(start)]),
  ).sort((a, b) => a - b);
  const months = Array.from(new Set(rule.months ?? [getMonth(start)])).sort(
    (a, b) => a - b,
  );
  if (
    rule.frequency === "monthly" &&
    (!monthDays.length ||
      monthDays.some((day) => !Number.isInteger(day) || day < 1 || day > 31))
  )
    throw new Error("Select at least one day.");
  if (
    rule.frequency === "yearly" &&
    (!months.length ||
      months.some(
        (month) => !Number.isInteger(month) || month < 0 || month > 11,
      ))
  )
    throw new Error("Select at least one month.");
  if (until) count = Infinity;
  const output: DateRange[] = [];
  const append = (date: Date) => {
    if (date <= start || output.length === count || date > horizon) return;
    output.push({
      start: date,
      end: addDays(end, differenceInCalendarDays(date, start)),
    });
  };
  if (rule.frequency === "weekly") {
    const anchor = startOfWeek(start, { weekStartsOn: 0 });
    for (let cycle = 0; output.length < count; cycle++) {
      if (addWeeks(anchor, cycle * rule.interval) > horizon) break;
      for (const day of days) {
        const date = addDays(addWeeks(anchor, cycle * rule.interval), day);
        date.setHours(
          start.getHours(),
          start.getMinutes(),
          start.getSeconds(),
          start.getMilliseconds(),
        );
        append(date);
      }
    }
  } else if (rule.frequency === "daily") {
    for (let cycle = 1; output.length < count; cycle++) {
      const date = addDays(start, cycle * rule.interval);
      if (date > horizon) break;
      append(date);
    }
  } else {
    for (let cycle = 0; output.length < count; cycle++) {
      if (rule.frequency === "monthly") {
        const anchor = new Date(start);
        anchor.setDate(1);
        const month = addMonths(anchor, cycle * rule.interval);
        if (month > horizon) break;
        for (const day of monthDays) {
          const date = new Date(month);
          date.setDate(day);
          if (getMonth(date) === getMonth(month)) append(date);
        }
      } else if (rule.frequency === "yearly") {
        const year = start.getFullYear() + cycle * rule.interval;
        if (year > horizon.getFullYear()) break;
        for (const month of months) {
          const date = new Date(start);
          date.setFullYear(year, month, getDate(start));
          if (getMonth(date) === month && getDate(date) === getDate(start))
            append(date);
        }
      }
    }
  }
  if (!until && output.length < count) throw new Error(REPEAT_LIMIT_MESSAGE);
  return output;
}

/** Repeat through the selected local calendar date, inclusive. */
export function getBookingRecurrencesUntil(
  start: Date,
  end: Date,
  endOn: string,
  rule: RepeatRule,
): DateRange[] {
  const date = parseISO(endOn);
  if (
    !/^\d{4}-\d{2}-\d{2}$/.test(endOn) ||
    !Number.isFinite(date.getTime()) ||
    endOfDay(date) < start
  )
    throw new Error("Choose an end date on or after the booking starts.");
  return getBookingRecurrences(start, end, 1, rule, endOfDay(date));
}
