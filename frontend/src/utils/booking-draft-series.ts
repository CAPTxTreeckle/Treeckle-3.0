import { format, subDays } from "date-fns";
import type {
  BookingPostData,
  DateTimeRange,
  RepeatPostData,
} from "../types/bookings";
import {
  getBookingRecurrences,
  getBookingRecurrencesUntil,
  RepeatRule,
  RepeatFrequency,
  getMaximumRepeatEndDate,
  REPEAT_LIMIT_MESSAGE,
} from "./booking-recurrence";
import { overlapsBlockedHours } from "./calendar-utils";

export type RepeatSettings = {
  choice: RepeatFrequency | "custom" | "never";
  count: number;
  endOn?: string;
  rule: RepeatRule;
};
export type DraftSeries = {
  id: string;
  start: number;
  end: number;
  anchorStart?: number;
  anchorEnd?: number;
  includesOriginal: boolean;
  excludedStarts?: number[];
  repeat?: RepeatSettings;
};
export type DraftBookingPeriod = DateTimeRange & { draft?: DraftSeries };
export function draftSeriesFor(period: DraftBookingPeriod): DraftSeries {
  return (
    period.draft ?? {
      id: `draft:${period.startDateTime}:${period.endDateTime}`,
      start: period.startDateTime,
      end: period.endDateTime,
      includesOriginal: true,
    }
  );
}
/** A recreated slot must not reuse the identity of a surviving series. */
export function createDraftSeries(
  period: DraftBookingPeriod,
  periods: DraftBookingPeriod[],
): DraftSeries {
  const draft = draftSeriesFor({
    startDateTime: period.startDateTime,
    endDateTime: period.endDateTime,
  });
  const existingIds = new Set(
    periods.map((existing) => draftSeriesFor(existing).id),
  );
  let id = draft.id;
  let suffix = 0;
  while (existingIds.has(id)) id = `${draft.id}:${++suffix}`;
  return { ...draft, id };
}

export function replaceDraftSeries(
  periods: DraftBookingPeriod[],
  source: DraftSeries,
  repeat: RepeatSettings,
  blockedPeriods: DateTimeRange[] = [],
): DraftBookingPeriod[] {
  const remaining = periods.filter(
    (period) => draftSeriesFor(period).id !== source.id,
  );
  // Turning repetition off only removes dates; it must remain possible even
  // when a newly approved booking now clashes with the retained original.
  if (repeat.choice === "never") {
    if (!source.includesOriginal) return remaining;
    return [
      ...remaining,
      {
        startDateTime: source.start,
        endDateTime: source.end,
        draft: {
          id: source.id,
          start: source.start,
          end: source.end,
          includesOriginal: true,
        },
      },
    ];
  }
  const draft = { ...source, repeat };
  const ranges = getDraftSeriesRanges(source, repeat);
  const replacements: DraftBookingPeriod[] = ranges.map((range) => ({
    startDateTime: range.start.getTime(),
    endDateTime: range.end.getTime(),
    draft,
  }));
  if (source.includesOriginal)
    replacements.unshift({
      startDateTime: source.start,
      endDateTime: source.end,
      draft,
    });
  // Check the sorted timeline once rather than comparing every pair. This
  // keeps a valid 10,000-date series practical and ignores clashes between
  // existing bookings that are unrelated to the new series.
  const timeline = [
    ...replacements.map((period) => ({ ...period, candidate: true })),
    ...remaining
      .concat(blockedPeriods)
      .map((period) => ({ ...period, candidate: false })),
  ].sort((a, b) => a.startDateTime - b.startDateTime);
  let candidateEnd = -Infinity;
  let blockedEnd = -Infinity;
  for (const period of timeline) {
    if (
      period.startDateTime <
      (period.candidate ? Math.max(candidateEnd, blockedEnd) : candidateEnd)
    ) {
      throw new Error(
        "There is a clash with another booking. The repeat was not applied.",
      );
    }
    if (period.candidate)
      candidateEnd = Math.max(candidateEnd, period.endDateTime);
    else blockedEnd = Math.max(blockedEnd, period.endDateTime);
  }
  // Apply the whole series only when every occurrence is available.
  return [...remaining, ...replacements];
}
export function removeDraftSeries(
  periods: DraftBookingPeriod[],
  source: DraftSeries,
): DraftBookingPeriod[] {
  return periods.filter((period) => draftSeriesFor(period).id !== source.id);
}

/** Turn the final surviving occurrence into a standalone booking. */
function resetSingleOccurrence(
  periods: DraftBookingPeriod[],
  seriesId: string,
): DraftBookingPeriod[] {
  const members = periods.filter(
    (period) => draftSeriesFor(period).id === seriesId,
  );
  if (members.length !== 1) return periods;
  const remaining = members[0];
  return periods.map((period) =>
    period === remaining
      ? {
          ...period,
          draft: {
            id: seriesId,
            start: period.startDateTime,
            end: period.endDateTime,
            includesOriginal: true,
          },
        }
      : period,
  );
}

/** Remove one occurrence and remember the exception when the series is edited. */
export function removeDraftOccurrence(
  periods: DraftBookingPeriod[],
  target: DraftBookingPeriod,
): DraftBookingPeriod[] {
  // Calendar callbacks can hold an older occurrence snapshot. Resolve its
  // current metadata before advancing the series or recording an exception.
  const current = periods.find(
    (period) =>
      period.startDateTime === target.startDateTime &&
      period.endDateTime === target.endDateTime &&
      (!target.draft || draftSeriesFor(period).id === target.draft.id),
  );
  if (!current) return periods;
  const source = draftSeriesFor(current);
  const next = periods
    .filter(
      (period) =>
        draftSeriesFor(period).id === source.id &&
        period.startDateTime !== target.startDateTime,
    )
    .sort((a, b) => a.startDateTime - b.startDateTime)[0];
  const rootRemains = periods.some(
    (period) =>
      draftSeriesFor(period).id === source.id &&
      period.startDateTime === source.start &&
      period.startDateTime !== target.startDateTime,
  );
  const promote =
    next &&
    !rootRemains &&
    (source.includesOriginal ||
      source.excludedStarts?.includes(source.start) ||
      target.startDateTime === source.start);
  const draft: DraftSeries = {
    ...source,
    anchorStart: source.anchorStart ?? source.start,
    anchorEnd: source.anchorEnd ?? source.end,
    start: promote ? next.startDateTime : source.start,
    end: promote ? next.endDateTime : source.end,
    includesOriginal: promote
      ? true
      : target.startDateTime === source.start
        ? false
        : source.includesOriginal,
    excludedStarts: Array.from(
      new Set([...(source.excludedStarts ?? []), target.startDateTime]),
    ),
  };
  const remaining = periods.flatMap((period) => {
    if (draftSeriesFor(period).id !== source.id) return [period];
    if (
      period.startDateTime === target.startDateTime &&
      period.endDateTime === target.endDateTime
    )
      return [];
    return [{ ...period, draft }];
  });
  return resetSingleOccurrence(remaining, source.id);
}

export function getDraftSeriesRanges(
  source: DraftSeries,
  repeat: RepeatSettings,
) {
  if (repeat.choice === "never") return [];
  const start = new Date(source.anchorStart ?? source.start);
  const end = new Date(source.anchorEnd ?? source.end);
  const ranges = repeat.endOn
    ? getBookingRecurrencesUntil(start, end, repeat.endOn, repeat.rule)
    : getBookingRecurrences(start, end, repeat.count, repeat.rule);
  return ranges.filter(
    (range) =>
      range.start.getTime() > source.start &&
      !overlapsBlockedHours(range) &&
      !source.excludedStarts?.includes(range.start.getTime()),
  );
}

/** Truncate a series including the selected occurrence, keeping earlier dates. */
export function removeDraftFutureOccurrences(
  periods: DraftBookingPeriod[],
  target: DraftBookingPeriod,
): DraftBookingPeriod[] {
  const current = periods.find(
    (period) =>
      period.startDateTime === target.startDateTime &&
      period.endDateTime === target.endDateTime &&
      (!target.draft || draftSeriesFor(period).id === target.draft.id),
  );
  if (!current) return periods;
  const source = draftSeriesFor(current);
  const draft: DraftSeries = {
    ...source,
    repeat: source.repeat
      ? {
          ...source.repeat,
          endOn: format(
            subDays(new Date(target.startDateTime), 1),
            "yyyy-MM-dd",
          ),
        }
      : undefined,
  };
  const remaining = periods.flatMap((period) => {
    if (draftSeriesFor(period).id !== source.id) return [period];
    return period.startDateTime >= target.startDateTime
      ? []
      : [{ ...period, draft }];
  });
  return resetSingleOccurrence(remaining, source.id);
}

// Keep in step with backend/treeckle/bookings/recurrence.py.
export const MAX_SINGLE_BOOKINGS_PER_REQUEST = 20;
export const MAX_REPEATS_PER_REQUEST = 10;

/**
 * Split the draft into non-repeating slots and repeats with their rules, so
 * the server can check repeated slots against the 20-week limit.
 */
export function getBookingPostRanges(
  periods: DraftBookingPeriod[],
): Pick<BookingPostData, "dateTimeRanges" | "repeats"> {
  const dateTimeRanges: DateTimeRange[] = [];
  const repeats = new Map<string, RepeatPostData>();
  for (const period of periods) {
    const range = {
      startDateTime: period.startDateTime,
      endDateTime: period.endDateTime,
    };
    const draft = draftSeriesFor(period);
    const repeat = draft.repeat;
    if (!repeat || repeat.choice === "never") {
      dateTimeRanges.push(range);
      continue;
    }
    const existing = repeats.get(draft.id);
    if (existing) {
      existing.dateTimeRanges.push(range);
      continue;
    }
    repeats.set(draft.id, {
      startDateTime: draft.anchorStart ?? draft.start,
      endDateTime: draft.anchorEnd ?? draft.end,
      rule: repeat.rule,
      ...(repeat.endOn ? { endOn: repeat.endOn } : { count: repeat.count }),
      dateTimeRanges: [range],
    });
  }
  if (dateTimeRanges.length > MAX_SINGLE_BOOKINGS_PER_REQUEST)
    throw new Error(
      `Choose at most ${MAX_SINGLE_BOOKINGS_PER_REQUEST} non-repeating time slots per request.`,
    );
  if (repeats.size > MAX_REPEATS_PER_REQUEST)
    throw new Error(
      `Choose at most ${MAX_REPEATS_PER_REQUEST} repeats per request.`,
    );
  return { dateTimeRanges, repeats: Array.from(repeats.values()) };
}

/** Check saved drafts as well as newly generated repeats before submission. */
export function validateDraftRepeatLimits(periods: DraftBookingPeriod[]): void {
  for (const period of periods) {
    const draft = period.draft;
    if (!draft?.repeat || draft.repeat.choice === "never") continue;
    const limit = getMaximumRepeatEndDate(
      new Date(draft.anchorStart ?? draft.start),
    );
    if (
      period.startDateTime > limit.getTime() ||
      (draft.repeat.endOn && draft.repeat.endOn > format(limit, "yyyy-MM-dd"))
    ) {
      throw new Error(REPEAT_LIMIT_MESSAGE);
    }
  }
}
