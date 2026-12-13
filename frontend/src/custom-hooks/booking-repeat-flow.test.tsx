import { addDays, format } from "date-fns";
import React, { useCallback, useState } from "react";
import { act, create, ReactTestRenderer } from "react-test-renderer";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { CalendarBooking } from "../components/booking-calendar";
import CalendarBookingRepeatSidebar from "../components/calendar-booking-repeat-sidebar/calendar-booking-repeat-sidebar";
import { BookingData, BookingStatus } from "../types/bookings";
import {
  createDraftSeries,
  DraftBookingPeriod,
  replaceDraftSeries,
  RepeatSettings,
} from "../utils/booking-draft-series";
import useBookingCreationCalendarState from "./use-booking-creation-calendar-state";

// Exercise the real sidebar effects and creation hook, replacing only UI widgets.
vi.mock("semantic-ui-react", () => ({
  Button: () => <button />,
  Dropdown: ({
    id,
    value,
    onChange,
  }: {
    id: string;
    value: string;
    onChange: (event: null, data: { value: string }) => void;
  }) => (
    <select
      id={id}
      value={value}
      onChange={(event) => onChange(null, { value: event.target.value })}
    />
  ),
}));
const original: DraftBookingPeriod = {
  startDateTime: new Date(2030, 10, 5, 18).getTime(),
  endDateTime: new Date(2030, 10, 5, 19).getTime(),
};
original.draft = createDraftSeries(original, []);
const weekly: RepeatSettings = {
  choice: "weekly",
  count: 0,
  endOn: "2030-12-05",
  rule: {
    frequency: "weekly",
    interval: 1,
    weekdays: [2],
    monthDays: [5],
    months: [10],
  },
};
function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<T>((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { promise, resolve, reject };
}
let renderer: ReactTestRenderer;
let calendar: ReturnType<typeof useBookingCreationCalendarState>;
let select: (id: string | null) => void;
function mount(
  getRepeatBookings: (start: number, end: number) => Promise<BookingData[]>,
  initial: DraftBookingPeriod[] = [original],
  existingBookings: BookingData[] = [],
) {
  function Harness() {
    const [periods, setPeriods] = useState(initial);
    const [selected, setSelected] = useState<string | null>(original.draft!.id);
    select = setSelected;
    const update = useCallback((bookings: CalendarBooking[]) => {
      setPeriods(
        bookings.map(({ start, end, draft }) => ({
          startDateTime: start.getTime(),
          endDateTime: end.getTime(),
          draft,
        })),
      );
    }, []);
    calendar = useBookingCreationCalendarState({
      existingBookings,
      newBookingPeriods: periods,
      user: null,
      didUpdateNewBookingPeriods: update,
      getRepeatBookings,
    });
    const current = calendar.newBookings.find(
      (booking) => booking.draft?.id === selected,
    );
    if (!current?.draft) return null;
    const event = {
      ...current,
      start: new Date(current.draft.start),
      end: new Date(current.draft.end),
    };
    return (
      <CalendarBookingRepeatSidebar
        key={`${event.draft!.id}:${event.draft!.start}:${event.draft!.repeat?.choice ?? "never"}:${event.draft!.repeat?.endOn}`}
        event={event}
        onClose={() => setSelected(null)}
        onRepeatSlot={calendar.onRepeatSlot}
      />
    );
  }
  act(() => {
    renderer = create(<Harness />);
  });
}
function choice(value: string) {
  act(() => {
    const props = renderer.root.findByProps({ id: "booking-repeat" }).props as {
      onChange: (event: null, data: { value: string }) => void;
    };
    props.onChange(null, { value });
  });
}
async function settle(action: () => void) {
  await act(async () => {
    action();
    await Promise.resolve();
  });
}
function selectedChoice() {
  return renderer.root.findByType("select").props.value as string;
}
function alert() {
  return renderer.root
    .findByProps({ role: "alert" })
    .children.filter((child): child is string => typeof child === "string")
    .join("");
}
afterEach(() => {
  act(() => renderer?.unmount());
});

describe("repeat settings and asynchronous clash checks", () => {
  it("does not apply a pending repeat after switching back to Never", async () => {
    const lookup = deferred<BookingData[]>();
    mount(() => lookup.promise);
    choice("weekly");
    choice("never");
    await settle(() => lookup.resolve([]));
    expect(calendar.newBookings).toHaveLength(1);
    expect(selectedChoice()).toBe("never");
  });
  it("does not apply a pending repeat after closing its sidebar", async () => {
    const lookup = deferred<BookingData[]>();
    mount(() => lookup.promise);
    choice("weekly");
    act(() => select(null));
    await settle(() => lookup.resolve([]));
    expect(calendar.newBookings).toHaveLength(1);
  });
  it("only applies the latest choice when responses finish out of order", async () => {
    const older = deferred<BookingData[]>();
    const newer = deferred<BookingData[]>();
    mount(
      vi
        .fn()
        .mockReturnValueOnce(older.promise)
        .mockReturnValueOnce(newer.promise),
    );
    choice("weekly");
    choice("daily");
    await settle(() => newer.resolve([]));
    const accepted = calendar.newBookings;
    expect(accepted.length).toBeGreaterThan(20);
    await settle(() => older.resolve([]));
    expect(calendar.newBookings).toEqual(accepted);
    expect(selectedChoice()).toBe("daily");
  });
  it("restores Never and keeps the original when a lookup fails", async () => {
    const lookup = deferred<BookingData[]>();
    mount(() => lookup.promise);
    choice("weekly");
    await settle(() =>
      lookup.reject(new Error("Unable to check booking clashes.")),
    );
    expect(calendar.newBookings).toHaveLength(1);
    expect(selectedChoice()).toBe("never");
    expect(alert()).toContain("Unable to check");
  });
  it.each([BookingStatus.Approved, BookingStatus.Pending])(
    "rejects the entire repeat if a late %s date clashes",
    async (status) => {
      const lookup = deferred<BookingData[]>();
      const getBookings = vi.fn(() => lookup.promise);
      mount(getBookings);
      choice("weekly");
      expect(getBookings).toHaveBeenCalledWith(
        original.startDateTime,
        original.endDateTime + 28 * 86400000,
      );
      await settle(() =>
        lookup.resolve([
          {
            startDateTime: original.startDateTime + 28 * 86400000,
            endDateTime: original.endDateTime + 28 * 86400000,
            status,
          } as BookingData,
        ]),
      );
      expect(calendar.newBookings).toHaveLength(1);
      expect(selectedChoice()).toBe("never");
      expect(alert()).toContain("clash");
    },
  );
  it("does not overwrite deletions made during a lookup", async () => {
    const lookup = deferred<BookingData[]>();
    mount(
      () => lookup.promise,
      replaceDraftSeries([original], original.draft!, weekly),
    );
    choice("daily");
    act(() => calendar.removeNewBooking(calendar.newBookings[1]));
    const afterDeletion = calendar.newBookings;
    await settle(() => lookup.resolve([]));
    expect(calendar.newBookings).toEqual(afterDeletion);
    expect(selectedChoice()).toBe("weekly");
    expect(alert()).toContain("changed");
  });
  it("updates the open sidebar to Never after the last repeat is deleted", async () => {
    mount(
      () => Promise.resolve([]),
      replaceDraftSeries([original], original.draft!, weekly),
    );
    const targets = calendar.newBookings.slice(1);
    for (const target of targets) act(() => calendar.removeNewBooking(target));
    await act(async () => {
      await Promise.resolve();
    });
    expect(calendar.newBookings).toHaveLength(1);
    expect(selectedChoice()).toBe("never");
    expect(
      renderer.root.findAllByProps({ id: "repeat-end-date" }),
    ).toHaveLength(0);
  });
});

describe("repeat rollback and retry", () => {
  it("allows retrying identical settings after a failed lookup", async () => {
    const failed = deferred<BookingData[]>();
    const retry = deferred<BookingData[]>();
    const getBookings = vi
      .fn()
      .mockReturnValueOnce(failed.promise)
      .mockReturnValueOnce(retry.promise);
    mount(getBookings);
    choice("weekly");
    await settle(() => failed.reject(new Error("Network unavailable")));
    expect(selectedChoice()).toBe("never");
    choice("weekly");
    await settle(() => retry.resolve([]));
    expect(getBookings).toHaveBeenCalledTimes(2);
    expect(calendar.newBookings).toHaveLength(5);
    expect(selectedChoice()).toBe("weekly");
  });
  it("preserves saved weekly dates when a daily change clashes", async () => {
    const lookup = deferred<BookingData[]>();
    mount(
      () => lookup.promise,
      replaceDraftSeries([original], original.draft!, weekly),
    );
    const saved = calendar.newBookings;
    choice("daily");
    await settle(() =>
      lookup.resolve([
        {
          startDateTime: original.startDateTime + 86400000,
          endDateTime: original.endDateTime + 86400000,
          status: BookingStatus.Approved,
        } as BookingData,
      ]),
    );
    expect(calendar.newBookings).toEqual(saved);
    expect(selectedChoice()).toBe("weekly");
    expect(alert()).toContain("clash");
  });
  it("cancels a pending change when reverting to the saved repeat choice", async () => {
    const lookup = deferred<BookingData[]>();
    mount(
      () => lookup.promise,
      replaceDraftSeries([original], original.draft!, weekly),
    );
    const saved = calendar.newBookings;
    choice("daily");
    choice("weekly");
    await settle(() => lookup.resolve([]));
    expect(calendar.newBookings).toEqual(saved);
    expect(selectedChoice()).toBe("weekly");
  });
  it("cancels a pending check if the end date becomes invalid", async () => {
    const lookup = deferred<BookingData[]>();
    mount(() => lookup.promise);
    choice("weekly");
    act(() => {
      const props = renderer.root.findByProps({ id: "repeat-end-date" })
        .props as {
        onChange: (event: { target: { value: string } }) => void;
      };
      props.onChange({ target: { value: "" } });
    });
    await settle(() => lookup.resolve([]));
    expect(calendar.newBookings).toHaveLength(1);
    expect(alert()).toContain("end date");
  });
  it("ignores attempts to repeat dates that are not in the creation draft", async () => {
    const getBookings = vi.fn(() => Promise.resolve([]));
    mount(getBookings);
    await act(async () => {
      await calendar.onRepeatSlot(
        new Date(2030, 11, 1, 18),
        new Date(2030, 11, 1, 19),
        1,
      );
    });
    expect(getBookings).not.toHaveBeenCalled();
    expect(calendar.newBookings).toHaveLength(1);
  });
});

it("shows validation for malformed saved repeat settings instead of crashing on restore", () => {
  mount(
    () => Promise.resolve([]),
    [
      {
        ...original,
        draft: {
          ...original.draft!,
          repeat: {
            ...weekly,
            choice: "custom",
            endOn: undefined,
            rule: { frequency: "invalid" as "weekly", interval: 1 },
          },
        },
      },
    ],
  );
  expect(calendar.newBookings).toHaveLength(1);
  expect(alert()).toContain("valid repeat frequency");
});

it("rejects repeats from an expired restored draft without changing its bookings", async () => {
  const start = Date.now() - 2 * 3600000;
  const getBookings = vi.fn(() => Promise.resolve([]));
  mount(getBookings, [
    {
      startDateTime: start,
      endDateTime: start + 3600000,
      draft: { ...original.draft!, start, end: start + 3600000 },
    },
  ]);
  choice("weekly");
  await settle(() => {});
  expect(getBookings).not.toHaveBeenCalled();
  expect(calendar.newBookings).toHaveLength(1);
  expect(selectedChoice()).toBe("never");
  expect(alert()).toContain("in the past");
});

describe("pending requests block new selections and repeats", () => {
  const pending = {
    startDateTime: original.startDateTime + 7 * 86400000,
    endDateTime: original.endDateTime + 7 * 86400000,
    status: BookingStatus.Pending,
  } as BookingData;
  it("keeps pending requests visible and blocks overlapping selections", () => {
    mount(() => Promise.resolve([]), [original], [pending]);
    expect(
      calendar.allBookings.some(
        (booking) => booking.status === BookingStatus.Pending,
      ),
    ).toBe(true);
    expect(
      calendar.onSelecting({
        start: new Date(pending.startDateTime),
        end: new Date(pending.endDateTime),
      }),
    ).toBe(false);
    expect(
      calendar.onSelecting({
        start: new Date(pending.startDateTime - 3600000),
        end: new Date(pending.startDateTime + 1800000),
      }),
    ).toBe(false);
    expect(
      calendar.onSelecting({
        start: new Date(pending.endDateTime),
        end: new Date(pending.endDateTime + 3600000),
      }),
    ).toBe(true);
  });
  it("rejects a repeat that clashes with a pending request", async () => {
    const getBookings = vi.fn(() => Promise.resolve([pending]));
    mount(getBookings, [original], [pending]);
    choice("weekly");
    await settle(() => {});
    expect(calendar.newBookings).toHaveLength(1);
    expect(selectedChoice()).toBe("never");
    expect(alert()).toContain("clash");
    expect(getBookings).toHaveBeenCalledTimes(1);
  });
  it("allows rejected and cancelled times in both local and remote checks", async () => {
    const bookings = [BookingStatus.Rejected, BookingStatus.Cancelled].map(
      (status) => ({ ...pending, status }),
    );
    mount(() => Promise.resolve(bookings), [original], bookings);
    expect(
      calendar.onSelecting({
        start: new Date(pending.startDateTime),
        end: new Date(pending.endDateTime),
      }),
    ).toBe(true);
    choice("weekly");
    await settle(() => {});
    expect(calendar.newBookings).toHaveLength(5);
    expect(selectedChoice()).toBe("weekly");
  });
});

it("uses fresh availability when a previously loaded pending request has been cancelled", async () => {
  const pending = {
    startDateTime: original.startDateTime + 7 * 86400000,
    endDateTime: original.endDateTime + 7 * 86400000,
    status: BookingStatus.Pending,
  } as BookingData;
  const getBookings = vi.fn(() => Promise.resolve([]));
  mount(getBookings, [original], [pending]);
  choice("weekly");
  await settle(() => {});
  expect(getBookings).toHaveBeenCalledTimes(1);
  expect(calendar.newBookings).toHaveLength(5);
  expect(selectedChoice()).toBe("weekly");
});

it("limits the end-date picker and rejects dates beyond 20 weeks without changing the draft", async () => {
  mount(() => Promise.resolve([]));
  choice("weekly");
  await settle(() => {});
  const saved = calendar.newBookings;
  const max = format(
    addDays(new Date(original.startDateTime), 140),
    "yyyy-MM-dd",
  );
  const props = renderer.root.findByProps({ id: "repeat-end-date" }).props as {
    max: string;
    onChange: (event: { target: { value: string } }) => void;
  };
  expect(props.max).toBe(max);
  act(() =>
    props.onChange({
      target: {
        value: format(
          addDays(new Date(original.startDateTime), 141),
          "yyyy-MM-dd",
        ),
      },
    }),
  );
  await settle(() => {});
  expect(alert()).toContain("20 weeks");
  expect(calendar.newBookings).toEqual(saved);
});
