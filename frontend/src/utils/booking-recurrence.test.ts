import { describe, expect, it } from "vitest";
import { format } from "date-fns";
import {
  getBookingRecurrences,
  getBookingRecurrencesUntil,
} from "./booking-recurrence";
const start = new Date(2026, 10, 5, 18, 45);
const end = new Date(2026, 10, 5, 20, 15);
describe("booking recurrence", () => {
  it("creates daily dates at the original time", () => {
    const ranges = getBookingRecurrences(start, end, 2, {
      frequency: "daily",
      interval: 1,
    });
    expect(
      ranges.map((item) => format(item.start, "yyyy-MM-dd HH:mm")),
    ).toEqual(["2026-11-06 18:45", "2026-11-07 18:45"]);
    expect(format(ranges[0].end, "HH:mm")).toBe("20:15");
  });
  it("uses selected weekdays and anchors every two weeks to the original week", () => {
    const ranges = getBookingRecurrences(start, end, 4, {
      frequency: "weekly",
      interval: 2,
      weekdays: [1, 4],
    });
    expect(ranges.map((item) => format(item.start, "yyyy-MM-dd"))).toEqual([
      "2026-11-16",
      "2026-11-19",
      "2026-11-30",
      "2026-12-03",
    ]);
  });
  it("skips nonexistent month dates without shifting future occurrences", () => {
    const ranges = getBookingRecurrences(
      new Date(2026, 0, 31, 10),
      new Date(2026, 0, 31, 11),
      2,
      { frequency: "monthly", interval: 1 },
    );
    expect(ranges.map((item) => format(item.start, "yyyy-MM-dd"))).toEqual([
      "2026-03-31",
      "2026-05-31",
    ]);
  });
  it("repeats leap day only in leap years", () => {
    const ranges = getBookingRecurrences(
      new Date(2028, 1, 29, 10),
      new Date(2028, 1, 29, 11),
      1,
      { frequency: "yearly", interval: 1 },
    );
    expect(format(ranges[0].start, "yyyy-MM-dd")).toBe("2032-02-29");
  });
  it("rejects empty weekdays and invalid intervals and counts", () => {
    expect(() =>
      getBookingRecurrences(start, end, 1, {
        frequency: "weekly",
        interval: 1,
        weekdays: [],
      }),
    ).toThrow();
    expect(() =>
      getBookingRecurrences(start, end, 1, { frequency: "daily", interval: 0 }),
    ).toThrow();
    expect(() =>
      getBookingRecurrences(start, end, 16, {
        frequency: "daily",
        interval: 1,
      }),
    ).toThrow();
  });
});

describe("custom month and year selections", () => {
  it("uses multiple monthly dates in chronological order including the current month", () => {
    const ranges = getBookingRecurrences(start, end, 4, {
      frequency: "monthly",
      interval: 1,
      monthDays: [20, 5, 10],
    });
    expect(ranges.map((item) => format(item.start, "yyyy-MM-dd"))).toEqual([
      "2026-11-10",
      "2026-11-20",
      "2026-12-05",
      "2026-12-10",
    ]);
  });
  it("uses multiple yearly months and preserves the original day and time", () => {
    const ranges = getBookingRecurrences(start, end, 3, {
      frequency: "yearly",
      interval: 2,
      months: [11, 1],
    });
    expect(
      ranges.map((item) => format(item.start, "yyyy-MM-dd HH:mm")),
    ).toEqual(["2026-12-05 18:45", "2028-02-05 18:45", "2028-12-05 18:45"]);
  });
  it("skips February when the original day is 31", () => {
    const ranges = getBookingRecurrences(
      new Date(2026, 0, 31, 10),
      new Date(2026, 0, 31, 11),
      2,
      { frequency: "yearly", interval: 1, months: [1, 2] },
    );
    expect(ranges.map((item) => format(item.start, "yyyy-MM-dd"))).toEqual([
      "2026-03-31",
      "2027-03-31",
    ]);
  });
  it("rejects empty date and month selections", () => {
    expect(() =>
      getBookingRecurrences(start, end, 1, {
        frequency: "monthly",
        interval: 1,
        monthDays: [],
      }),
    ).toThrow();
    expect(() =>
      getBookingRecurrences(start, end, 1, {
        frequency: "yearly",
        interval: 1,
        months: [],
      }),
    ).toThrow();
  });
  it("rejects impossible schedules without an endless search", () => {
    expect(() =>
      getBookingRecurrences(
        new Date(2026, 1, 5, 10),
        new Date(2026, 1, 5, 11),
        1,
        { frequency: "monthly", interval: 12, monthDays: [31] },
      ),
    ).toThrow(/do not occur/);
  });
});

describe("end-on repeat dates", () => {
  it("includes the end date and covers a full month of daily repeats", () => {
    const result = getBookingRecurrencesUntil(start, end, "2026-12-05", {
      frequency: "daily",
      interval: 1,
    });
    expect(result).toHaveLength(30);
    expect(format(result[result.length - 1].start, "yyyy-MM-dd HH:mm")).toBe(
      "2026-12-05 18:45",
    );
  });
  it("returns no extra dates when the next repeat is beyond the end date", () => {
    expect(
      getBookingRecurrencesUntil(start, end, "2026-11-06", {
        frequency: "weekly",
        interval: 1,
      }),
    ).toEqual([]);
  });
  it("rejects missing and earlier end dates", () => {
    expect(() =>
      getBookingRecurrencesUntil(start, end, "", {
        frequency: "daily",
        interval: 1,
      }),
    ).toThrow();
    expect(() =>
      getBookingRecurrencesUntil(start, end, "2026-11-04", {
        frequency: "daily",
        interval: 1,
      }),
    ).toThrow();
  });
});
