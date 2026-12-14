import type { RootState } from "../redux/store";
import { describe, expect, it } from "vitest";
import {
  draftSeriesFor,
  validateDraftRepeatLimits,
  createDraftSeries,
  replaceDraftSeries,
  removeDraftSeries,
  removeDraftOccurrence,
  removeDraftFutureOccurrences,
  DraftBookingPeriod,
  RepeatSettings,
  getBookingPostRanges,
  MAX_REPEATS_PER_REQUEST,
  MAX_SINGLE_BOOKINGS_PER_REQUEST,
} from "./booking-draft-series";
import reducer, {
  updateBookingPeriodsAction,
  backFromBookingFormAction,
  selectNewBookingPeriods,
} from "../redux/slices/booking-creation-slice";
const original: DraftBookingPeriod = {
  startDateTime: new Date(2026, 10, 5, 18).getTime(),
  endDateTime: new Date(2026, 10, 5, 19).getTime(),
};
const series = draftSeriesFor(original);
const weekly: RepeatSettings = {
  choice: "weekly",
  count: 3,
  rule: { frequency: "weekly", interval: 1 },
};
const other: DraftBookingPeriod = {
  startDateTime: original.endDateTime,
  endDateTime: original.endDateTime + 3600000,
};
describe("draft booking series", () => {
  it("reapplying repeats replaces the series without creating duplicates", () => {
    const first = replaceDraftSeries([original], series, weekly);
    expect(replaceDraftSeries(first, series, weekly)).toEqual(first);
    expect(first).toHaveLength(4);
  });
  it("shortening repeats removes old dates and preserves other bookings", () => {
    const first = replaceDraftSeries([original, other], series, weekly);
    const next = replaceDraftSeries(first, series, { ...weekly, count: 1 });
    expect(next).toHaveLength(3);
    expect(next).toContainEqual(other);
  });
  it("changing frequency replaces the previously generated dates", () => {
    const first = replaceDraftSeries([original], series, weekly);
    const daily = replaceDraftSeries(first, series, {
      choice: "daily",
      count: 1,
      rule: { frequency: "daily", interval: 1 },
    });
    expect(daily).toHaveLength(2);
    expect(daily[1].startDateTime).toBe(original.startDateTime + 86400000);
  });
  it("Never removes repeats while retaining the original booking", () => {
    const first = replaceDraftSeries([original], series, weekly);
    const next = replaceDraftSeries(first, series, {
      ...weekly,
      choice: "never",
    });
    expect(next).toHaveLength(1);
    expect(next[0].startDateTime).toBe(original.startDateTime);
  });
  it("deleting any member removes the whole series but keeps a separate adjacent booking", () => {
    const first = replaceDraftSeries([original, other], series, weekly);
    const child = first[first.length - 1];
    expect(removeDraftSeries(first, draftSeriesFor(child))).toEqual([other]);
  });
  it("adding another booking preserves the original and its repeat settings", () => {
    const first = replaceDraftSeries([original], series, weekly);
    const next = replaceDraftSeries([...first, other], draftSeriesFor(other), {
      ...weekly,
      count: 1,
    });
    expect(next.filter((period) => period.draft?.id === series.id)).toEqual(
      first,
    );
  });
  it("settings survive Redux step changes and local-storage serialization", () => {
    const first = replaceDraftSeries([original, other], series, weekly);
    const state = reducer(undefined, updateBookingPeriodsAction(first));
    const returned = reducer(
      state,
      backFromBookingFormAction({ title: "Test" }),
    );
    const restored = JSON.parse(
      JSON.stringify(returned.newBookingPeriods),
    ) as DraftBookingPeriod[];
    expect(restored).toEqual(first);
    expect(replaceDraftSeries(restored, series, weekly)).toEqual(first);
  });
  it("repeating an existing submitted booking does not duplicate its source", () => {
    const result = replaceDraftSeries(
      [],
      { ...series, includesOriginal: false },
      weekly,
    );
    expect(result).toHaveLength(3);
    expect(
      result.every((period) => period.startDateTime !== original.startDateTime),
    ).toBe(true);
  });
});

describe("individual occurrence deletion", () => {
  it("deletes one repeat without deleting its siblings or other bookings", () => {
    const first = replaceDraftSeries([original, other], series, weekly);
    const target = first[first.length - 1];
    const remaining = removeDraftOccurrence(first, target);
    expect(remaining).toHaveLength(first.length - 1);
    expect(remaining).toContainEqual(other);
    expect(
      remaining.some(
        (period) => period.startDateTime === original.startDateTime,
      ),
    ).toBe(true);
    const updatedSource = remaining.find(
      (period) => period.draft?.id === series.id,
    )!;
    const reapplied = replaceDraftSeries(
      remaining,
      draftSeriesFor(updatedSource),
      weekly,
    );
    expect(
      reapplied.some((period) => period.startDateTime === target.startDateTime),
    ).toBe(false);
  });
  it("deletes only the original and keeps its repeated occurrences", () => {
    const first = replaceDraftSeries([original], series, weekly);
    const remaining = removeDraftOccurrence(first, first[0]);
    expect(remaining).toHaveLength(3);
    const reapplied = replaceDraftSeries(
      remaining,
      draftSeriesFor(remaining[0]),
      weekly,
    );
    expect(reapplied).toHaveLength(3);
    expect(
      reapplied.some(
        (period) => period.startDateTime === original.startDateTime,
      ),
    ).toBe(false);
  });
});

describe("promoting the next series occurrence", () => {
  it("updates the displayed start without changing the schedule or end date", () => {
    const repeat: RepeatSettings = { ...weekly, endOn: "2026-12-05" };
    const first = replaceDraftSeries([original], series, repeat);
    const remaining = removeDraftOccurrence(first, first[0]);
    const next = draftSeriesFor(remaining[0]);
    expect(next.start).toBe(first[1].startDateTime);
    expect(next.end).toBe(first[1].endDateTime);
    expect(next.anchorStart).toBe(original.startDateTime);
    expect(next.repeat?.endOn).toBe("2026-12-05");
    expect(replaceDraftSeries(remaining, next, repeat)).toEqual(remaining);
    const again = removeDraftOccurrence(remaining, remaining[0]);
    expect(draftSeriesFor(again[0]).start).toBe(remaining[1].startDateTime);
    expect(replaceDraftSeries(again, draftSeriesFor(again[0]), repeat)).toEqual(
      again,
    );
  });
  it("keeps every-two-week multi-weekday intervals anchored after promotion", () => {
    const repeat: RepeatSettings = {
      choice: "custom",
      count: 0,
      endOn: "2026-12-31",
      rule: { frequency: "weekly", interval: 2, weekdays: [1, 4] },
    };
    const first = replaceDraftSeries([original], series, repeat);
    const remaining = removeDraftOccurrence(first, first[0]);
    expect(
      replaceDraftSeries(remaining, draftSeriesFor(remaining[0]), repeat),
    ).toEqual(remaining);
  });
});

describe("deletion with previously selected occurrences", () => {
  it("advances the start using current metadata when the selected event is stale", () => {
    const repeat = { ...weekly, endOn: "2026-12-05" };
    const first = replaceDraftSeries([original, other], series, repeat);
    const members = first.filter((period) => period.draft?.id === series.id);
    const remaining = removeDraftOccurrence(first, members[0]);
    const again = removeDraftOccurrence(remaining, members[1]);
    const updated = again.find((period) => period.draft?.id === series.id)!;
    expect(updated.draft?.start).toBe(members[2].startDateTime);
    expect(updated.draft?.end).toBe(members[2].endDateTime);
    expect(updated.draft?.excludedStarts).toEqual([
      members[0].startDateTime,
      members[1].startDateTime,
    ]);
    expect(again).toContainEqual(other);
    expect(replaceDraftSeries(again, draftSeriesFor(updated), repeat)).toEqual(
      again,
    );
    expect(removeDraftOccurrence(again, members[0])).toBe(again);
  });
  it("repairs a restored series whose deleted original is still its displayed start", () => {
    const first = replaceDraftSeries([original], series, weekly);
    const restored = first.slice(1).map((period) => ({
      ...period,
      draft: {
        ...series,
        includesOriginal: false,
        excludedStarts: [series.start],
        repeat: weekly,
      },
    }));
    const remaining = removeDraftOccurrence(restored, restored[0]);
    expect(remaining[0].draft?.start).toBe(restored[1].startDateTime);
    expect(remaining[0].draft?.anchorStart).toBe(series.start);
    expect(
      replaceDraftSeries(remaining, draftSeriesFor(remaining[0]), weekly),
    ).toEqual(remaining);
  });
});

describe("deleting future occurrences", () => {
  it("keeps earlier occurrences and unrelated bookings, and persists the cutoff", () => {
    const repeat = { ...weekly, endOn: "2026-12-05" };
    const first = replaceDraftSeries([original, other], series, repeat);
    const members = first.filter((period) => period.draft?.id === series.id);
    const remaining = removeDraftFutureOccurrences(first, members[2]);
    expect(remaining.map((period) => period.startDateTime)).toEqual([
      other.startDateTime,
      members[0].startDateTime,
      members[1].startDateTime,
    ]);
    const saved = draftSeriesFor(remaining[1]);
    expect(saved.start).toBe(series.start);
    expect(saved.repeat?.endOn).toBe("2026-11-18");
    expect(replaceDraftSeries(remaining, saved, saved.repeat!)).toEqual(
      remaining,
    );
  });
  it("deleting from the first occurrence removes the series only", () => {
    const first = replaceDraftSeries([original, other], series, weekly);
    const root = first.find((period) => period.draft?.id === series.id)!;
    expect(removeDraftFutureOccurrences(first, root)).toEqual([other]);
  });
  it("deleting the final occurrence leaves all earlier dates intact", () => {
    const first = replaceDraftSeries([original], series, weekly);
    const remaining = removeDraftFutureOccurrences(
      first,
      first[first.length - 1],
    );
    expect(remaining.map((period) => period.startDateTime)).toEqual(
      first.slice(0, -1).map((period) => period.startDateTime),
    );
    const saved = draftSeriesFor(remaining[0]);
    expect(replaceDraftSeries(remaining, saved, saved.repeat!)).toEqual(
      remaining,
    );
  });
});

describe("repeat conflicts", () => {
  it("rejects all repeat dates when another draft clashes without mutating selections", () => {
    const first = replaceDraftSeries([original], series, weekly);
    const remaining = removeDraftOccurrence(first, first[0]);
    const replacement = {
      ...original,
      endDateTime: original.endDateTime + 1800000,
    };
    const periods = [...remaining, replacement];
    const snapshot: unknown = JSON.parse(JSON.stringify(periods));
    expect(() =>
      replaceDraftSeries(periods, draftSeriesFor(replacement), weekly),
    ).toThrow("There is a clash with another booking");
    expect(periods).toEqual(snapshot);
    expect(replacement.draft).toBeUndefined();
  });
  it("rejects the entire change and preserves an existing repeat when one approved date clashes", () => {
    const first = replaceDraftSeries([original], series, {
      ...weekly,
      count: 1,
    });
    const snapshot: unknown = JSON.parse(JSON.stringify(first));
    const conflict = {
      startDateTime: original.startDateTime + 14 * 86400000,
      endDateTime: original.endDateTime + 14 * 86400000,
    };
    expect(() =>
      replaceDraftSeries(first, draftSeriesFor(first[0]), weekly, [conflict]),
    ).toThrow("The repeat was not applied");
    expect(first).toEqual(snapshot);
  });
  it("allows adjacent bookings that only touch endpoints", () => {
    const first = replaceDraftSeries([original], series, weekly);
    expect(
      replaceDraftSeries([original, other], series, weekly, [
        {
          startDateTime: first[2].endDateTime,
          endDateTime: first[2].endDateTime + 1800000,
        },
      ]),
    ).toHaveLength(5);
  });
});

describe("recreating the deleted first booking", () => {
  it("creates an independent booking and rejects repeats that clash with surviving dates", () => {
    const first = replaceDraftSeries([original], series, weekly);
    const remaining = removeDraftOccurrence(first, first[0]);
    const recreated = {
      ...original,
      draft: createDraftSeries(original, remaining),
    };
    expect(recreated.draft.id).not.toBe(series.id);
    expect(recreated.draft.repeat).toBeUndefined();
    const selections = [...remaining, recreated];
    const snapshot: unknown = JSON.parse(JSON.stringify(selections));
    expect(() =>
      replaceDraftSeries(selections, recreated.draft, weekly),
    ).toThrow("There is a clash with another booking");
    expect(selections).toEqual(snapshot);
    expect(remaining.map((period) => period.startDateTime)).toEqual(
      first.slice(1).map((period) => period.startDateTime),
    );
    const never = replaceDraftSeries(selections, recreated.draft, {
      ...weekly,
      choice: "never",
    });
    expect(never.slice(0, remaining.length)).toEqual(remaining);
    expect(never).toHaveLength(selections.length);
  });
});

describe("resetting repeat after deletion", () => {
  it.each([weekly, { ...weekly, endOn: "2026-12-05" }])(
    "resets to Never after deleting every repeat individually (%o)",
    (repeat) => {
      const first = replaceDraftSeries([original, other], series, repeat);
      const repeated = first.filter(
        (period) =>
          period.draft?.id === series.id &&
          period.startDateTime !== series.start,
      );
      const remaining = repeated.reduce(
        (periods, target) => removeDraftOccurrence(periods, target),
        first,
      );
      const survivor = remaining.find(
        (period) => period.draft?.id === series.id,
      )!;
      expect(survivor.draft?.repeat).toBeUndefined();
      expect(survivor.startDateTime).toBe(original.startDateTime);
      expect(remaining).toContainEqual(other);
      expect(remaining).toHaveLength(2);
      // A fresh repeat must not retain the old deleted-date exceptions.
      const restarted = replaceDraftSeries(
        remaining,
        draftSeriesFor(survivor),
        repeat,
      );
      expect(restarted).toEqual(first);
      const restored = JSON.parse(
        JSON.stringify(remaining),
      ) as typeof remaining;
      expect(
        restored.find((period) => period.draft?.id === series.id)?.draft
          ?.repeat,
      ).toBeUndefined();
    },
  );
  it("resets when deleting all future dates leaves only the original", () => {
    const first = replaceDraftSeries([original, other], series, weekly);
    const members = first.filter((period) => period.draft?.id === series.id);
    const remaining = removeDraftFutureOccurrences(first, members[1]);
    expect(remaining).toHaveLength(2);
    expect(remaining).toContainEqual(other);
    const survivor = remaining.find(
      (period) => period.draft?.id === series.id,
    )!;
    expect(survivor.draft?.repeat).toBeUndefined();
    expect(
      replaceDraftSeries(remaining, draftSeriesFor(survivor), weekly),
    ).toEqual(first);
  });
  it("resets the last survivor after deleting the original and other occurrences", () => {
    const first = replaceDraftSeries([original], series, weekly);
    const remaining = first
      .slice(0, -1)
      .reduce(
        (periods, target) => removeDraftOccurrence(periods, target),
        first,
      );
    expect(remaining).toHaveLength(1);
    const survivor = remaining[0];
    expect(survivor.draft).toEqual({
      id: series.id,
      start: survivor.startDateTime,
      end: survivor.endDateTime,
      includesOriginal: true,
    });
    const restarted = replaceDraftSeries(remaining, draftSeriesFor(survivor), {
      ...weekly,
      count: 1,
    });
    expect(restarted).toHaveLength(2);
    expect(restarted[1].startDateTime).toBe(
      survivor.startDateTime + 7 * 86400000,
    );
    expect(removeDraftOccurrence(remaining, survivor)).toEqual([]);
  });
});

it("keeps selected and confirmation dates chronological without mutating a restored draft", () => {
  const first = replaceDraftSeries([original, other], series, weekly);
  const state = reducer(
    undefined,
    updateBookingPeriodsAction([...first].reverse()),
  );
  const root = { bookingCreation: state } as RootState;
  const sorted = selectNewBookingPeriods(root)!;
  expect(sorted.map((period) => period.startDateTime)).toEqual(
    first.map((period) => period.startDateTime).sort((a, b) => a - b),
  );
  expect(state.newBookingPeriods).toEqual([...first].reverse());
  expect(selectNewBookingPeriods(root)).toBe(sorted);
});

describe("disabling and restarting repeats", () => {
  it("can disable repeats even when the retained original now has an approved clash", () => {
    const first = replaceDraftSeries([original, other], series, weekly);
    const result = replaceDraftSeries(
      first,
      draftSeriesFor(first.find((period) => period.draft?.id === series.id)!),
      { ...weekly, choice: "never" },
      [original],
    );
    expect(result).toHaveLength(2);
    expect(result).toContainEqual(other);
    const standalone = result.find((period) => period.draft?.id === series.id)!;
    expect(standalone.startDateTime).toBe(original.startDateTime);
    expect(standalone.draft?.repeat).toBeUndefined();
  });
  it("starts a fresh schedule after disabling a series with deleted occurrences", () => {
    const first = replaceDraftSeries([original], series, weekly);
    const remaining = removeDraftOccurrence(first, first[1]);
    const stopped = replaceDraftSeries(
      remaining,
      draftSeriesFor(remaining[0]),
      { ...weekly, choice: "never" },
    );
    expect(stopped[0].draft?.excludedStarts).toBeUndefined();
    expect(
      replaceDraftSeries(stopped, draftSeriesFor(stopped[0]), weekly),
    ).toEqual(first);
  });
  it("starts from the promoted survivor after disabling a custom anchored series", () => {
    const repeat: RepeatSettings = {
      choice: "custom",
      count: 5,
      rule: { frequency: "weekly", interval: 2, weekdays: [1, 4] },
    };
    const first = replaceDraftSeries([original], series, repeat);
    const remaining = removeDraftOccurrence(first, first[0]);
    const stopped = replaceDraftSeries(
      remaining,
      draftSeriesFor(remaining[0]),
      { ...repeat, choice: "never" },
    );
    expect(stopped[0].draft?.anchorStart).toBeUndefined();
    expect(stopped[0].draft?.repeat).toBeUndefined();
    const restarted = replaceDraftSeries(stopped, draftSeriesFor(stopped[0]), {
      ...weekly,
      count: 1,
    });
    expect(restarted[1].startDateTime).toBe(
      stopped[0].startDateTime + 7 * 86400000,
    );
  });
});

describe("clash detection across timeline orderings", () => {
  it("matches strict pairwise overlap checks across varied approved intervals", () => {
    const expected = replaceDraftSeries([original], series, weekly);
    for (let offset = -4; offset <= 24; offset++) {
      for (const hours of [0.5, 1, 24, 200]) {
        const start = original.startDateTime + offset * 86400000 + 1800000;
        const blocked = [
          { startDateTime: start, endDateTime: start + hours * 3600000 },
          {
            startDateTime: start - 1800000,
            endDateTime: start + hours * 3600000,
          },
        ];
        const clashes = expected.some((candidate) =>
          blocked.some(
            (existing) =>
              candidate.startDateTime < existing.endDateTime &&
              candidate.endDateTime > existing.startDateTime,
          ),
        );
        if (clashes)
          expect(() =>
            replaceDraftSeries([original], series, weekly, blocked),
          ).toThrow("clash");
        else
          expect(
            replaceDraftSeries([original], series, weekly, blocked.reverse()),
          ).toEqual(expected);
      }
    }
  });
});

describe("20-week limits on persisted series", () => {
  it("does not extend the repeat limit when the first occurrence is deleted", () => {
    const first = replaceDraftSeries([original], series, weekly);
    const remaining = removeDraftOccurrence(first, first[0]);
    const promoted = draftSeriesFor(remaining[0]);
    expect(promoted.anchorStart).toBe(original.startDateTime);
    expect(() =>
      replaceDraftSeries(remaining, promoted, {
        ...weekly,
        endOn: "2027-03-26",
      }),
    ).toThrow("20 weeks");
    expect(remaining).toHaveLength(first.length - 1);
  });
  it("blocks a previously saved repeat occurrence beyond the limit at submission", () => {
    const stale = {
      startDateTime: original.startDateTime + 141 * 86400000,
      endDateTime: original.endDateTime + 141 * 86400000,
      draft: { ...series, repeat: weekly },
    };
    expect(() => validateDraftRepeatLimits([original, stale])).toThrow(
      "20 weeks",
    );
  });
  it("blocks saved end dates beyond the limit even before their extra dates are generated", () => {
    expect(() =>
      validateDraftRepeatLimits([
        {
          ...original,
          draft: { ...series, repeat: { ...weekly, endOn: "2027-03-26" } },
        },
      ]),
    ).toThrow("20 weeks");
  });
  it("accepts valid repeats alongside independent bookings further in the future", () => {
    const valid = replaceDraftSeries([original], series, weekly);
    const independent = {
      startDateTime: original.startDateTime + 365 * 86400000,
      endDateTime: original.endDateTime + 365 * 86400000,
    };
    expect(() =>
      validateDraftRepeatLimits([...valid, independent]),
    ).not.toThrow();
  });
});

describe("booking request payload", () => {
  const at = (day: number) => {
    const period: DraftBookingPeriod = {
      startDateTime: new Date(2030, 10, day, 18).getTime(),
      endDateTime: new Date(2030, 10, day, 19).getTime(),
    };
    period.draft = createDraftSeries(period, []);
    return period;
  };
  const weekly: RepeatSettings = {
    choice: "weekly",
    count: 0,
    endOn: "2030-11-26",
    rule: { frequency: "weekly", interval: 1 },
  };

  it("sends one-off slots separately from repeats with their rules", () => {
    const single = at(4);
    const source = at(5);
    const periods = [
      single,
      ...replaceDraftSeries([source], source.draft!, weekly),
    ];
    const { dateTimeRanges, repeats } = getBookingPostRanges(periods);
    expect(dateTimeRanges).toEqual([
      { startDateTime: single.startDateTime, endDateTime: single.endDateTime },
    ]);
    expect(repeats).toHaveLength(1);
    expect(repeats![0]).toMatchObject({
      startDateTime: source.startDateTime,
      endDateTime: source.endDateTime,
      rule: weekly.rule,
      endOn: weekly.endOn,
    });
    expect(repeats![0].dateTimeRanges).toHaveLength(4);
  });

  it("keeps the original first date after it is deleted", () => {
    const source = at(5);
    let periods = replaceDraftSeries([source], source.draft!, weekly);
    periods = removeDraftOccurrence(periods, periods[0]);
    const [repeat] = getBookingPostRanges(periods).repeats!;
    expect(repeat.startDateTime).toBe(source.startDateTime);
    expect(repeat.dateTimeRanges).toHaveLength(3);
  });

  it("caps one-off slots and repeats per request", () => {
    const singles = Array.from(
      { length: MAX_SINGLE_BOOKINGS_PER_REQUEST + 1 },
      (_, day) => at(day + 1),
    );
    expect(() => getBookingPostRanges(singles)).toThrow("at most");
    expect(() => getBookingPostRanges(singles.slice(1))).not.toThrow();
    const repeats = Array.from(
      { length: MAX_REPEATS_PER_REQUEST + 1 },
      (_, day) => {
        const period = at(day + 1);
        return replaceDraftSeries([period], period.draft!, {
          ...weekly,
          endOn: "2030-12-31",
        });
      },
    ).flat();
    expect(() => getBookingPostRanges(repeats)).toThrow("at most");
  });
});
