import {
  RepeatSettings,
  draftSeriesFor,
  getDraftSeriesRanges,
} from "../../utils/booking-draft-series";
import { format, getDay, getDate, getMonth, addMonths } from "date-fns";
import { useEffect, useRef, useState } from "react";
import { Button, Dropdown } from "semantic-ui-react";
import type { CalendarBooking } from "../booking-calendar";
import {
  MAX_REPEAT_INTERVAL,
  MAX_REPEAT_WEEKS,
  getMaximumRepeatEndDate,
  RepeatFrequency,
  RepeatRule,
} from "../../utils/booking-recurrence";
import { displayDateTimeRange } from "../../utils/transform-utils";
import styles from "./calendar-booking-repeat-sidebar.module.scss";

const FREQUENCIES: { value: RepeatFrequency; text: string }[] = [
  { value: "daily", text: "Every Day" },
  { value: "weekly", text: "Every Week" },
  { value: "monthly", text: "Every Month" },
  { value: "yearly", text: "Every Year" },
];
const REPEAT_OPTIONS = [
  { value: "never", text: "Never" },
  ...FREQUENCIES,
  { value: "custom", text: "Custom…" },
].map((option) => ({ ...option, key: option.value }));
const WEEKDAYS = [
  "Sunday",
  "Monday",
  "Tuesday",
  "Wednesday",
  "Thursday",
  "Friday",
  "Saturday",
];
const MONTHS = [
  "Jan",
  "Feb",
  "Mar",
  "Apr",
  "May",
  "Jun",
  "Jul",
  "Aug",
  "Sep",
  "Oct",
  "Nov",
  "Dec",
];
const UNITS = {
  daily: "day(s)",
  weekly: "week(s)",
  monthly: "month(s)",
  yearly: "year(s)",
};
type RepeatChoice = RepeatFrequency | "never" | "custom";
type Props = {
  event: CalendarBooking;
  onClose: () => void;
  onRepeatSlot: (
    start: Date,
    end: Date,
    occurrences: number,
    rule?: RepeatRule,
    choice?: RepeatSettings["choice"],
    endOn?: string,
    signal?: AbortSignal,
  ) => Promise<void>;
  // removes one repeated date from the draft, like the cross on its chip
  onRemoveDate?: (range: { start: Date; end: Date }) => void;
};

export default function CalendarBookingRepeatSidebar({
  event,
  onClose,
  onRepeatSlot,
  onRemoveDate,
}: Props) {
  const maximumEndDate = getMaximumRepeatEndDate(
    new Date(
      event.draft?.anchorStart ?? event.draft?.start ?? event.start.getTime(),
    ),
  );
  const [choice, setChoice] = useState<RepeatChoice>(
    event.draft?.repeat?.choice ?? "never",
  );
  const [frequency, setFrequency] = useState<RepeatFrequency>(
    event.draft?.repeat?.rule.frequency ?? "weekly",
  );
  const [interval, setInterval] = useState(
    String(event.draft?.repeat?.rule.interval ?? 1),
  );
  const [weekdays, setWeekdays] = useState<number[]>(
    event.draft?.repeat?.rule.weekdays ?? [getDay(event.start)],
  );
  const [monthDays, setMonthDays] = useState<number[]>(
    event.draft?.repeat?.rule.monthDays ?? [getDate(event.start)],
  );
  const [months, setMonths] = useState<number[]>(
    event.draft?.repeat?.rule.months ?? [getMonth(event.start)],
  );
  const [endOn, setEndOn] = useState(() => {
    if (event.draft?.repeat?.endOn) return event.draft.repeat.endOn;
    if (event.draft?.repeat && event.draft.repeat.choice !== "never") {
      try {
        const existing = getDraftSeriesRanges(event.draft, event.draft.repeat);
        if (existing.length)
          return format(existing[existing.length - 1].start, "yyyy-MM-dd");
      } catch {
        // Let the validation below show an error for an invalid saved draft.
      }
    }
    return format(addMonths(event.start, 1), "yyyy-MM-dd");
  });
  const count = event.draft?.repeat?.count ?? 0;
  const rule: RepeatRule = {
    frequency:
      choice === "custom" ? frequency : choice === "never" ? "weekly" : choice,
    interval: choice === "custom" ? Number(interval) : 1,
    weekdays: choice === "custom" ? weekdays : [getDay(event.start)],
    monthDays: choice === "custom" ? monthDays : [getDate(event.start)],
    months: choice === "custom" ? months : [getMonth(event.start)],
  };
  let error = "";
  let ranges: { start: Date; end: Date }[] = [];
  if (choice !== "never") {
    try {
      if (endOn < format(event.start, "yyyy-MM-dd"))
        throw new Error("Choose an end date on or after the booking starts.");
      ranges = getDraftSeriesRanges(
        event.draft ??
          draftSeriesFor({
            startDateTime: event.start.getTime(),
            endDateTime: event.end.getTime(),
          }),
        { choice, count, rule, endOn },
      );
    } catch (exception) {
      error =
        exception instanceof Error
          ? exception.message
          : "Check your repeat settings.";
    }
  }
  const [warning, setWarning] = useState("");
  const repeatCallback = useRef(onRepeatSlot);
  repeatCallback.current = onRepeatSlot;
  const startTime = event.start.getTime();
  const endTime = event.end.getTime();
  const settingsKey = JSON.stringify({ choice, count, rule, endOn });
  const saved = event.draft?.repeat;
  const savedSettingsKey = saved
    ? JSON.stringify({
        choice: saved.choice,
        count: saved.count,
        rule: saved.rule,
        endOn: saved.endOn,
      })
    : undefined;
  useEffect(() => {
    if (
      error ||
      (choice === "never" && !event.draft?.repeat) ||
      settingsKey === savedSettingsKey
    )
      return;
    const controller = new AbortController();
    setWarning("");
    const settings = JSON.parse(settingsKey) as RepeatSettings;
    repeatCallback
      .current(
        new Date(startTime),
        new Date(endTime),
        settings.count,
        settings.rule,
        settings.choice,
        settings.endOn,
        controller.signal,
      )
      .catch((exception: unknown) => {
        if (controller.signal.aborted) return;
        const restoredChoice = saved?.choice ?? "never";
        setChoice(restoredChoice);
        if (saved?.endOn) setEndOn(saved.endOn);
        if (saved) {
          setFrequency(saved.rule.frequency);
          setInterval(String(saved.rule.interval));
          setWeekdays(saved.rule.weekdays ?? [getDay(new Date(startTime))]);
          setMonthDays(saved.rule.monthDays ?? [getDate(new Date(startTime))]);
          setMonths(saved.rule.months ?? [getMonth(new Date(startTime))]);
        }
        setWarning(
          exception instanceof Error
            ? exception.message
            : "Unable to check for booking clashes. The repeat was not applied.",
        );
      });
    return () => controller.abort();
  }, [
    settingsKey,
    savedSettingsKey,
    error,
    choice,
    event.draft?.repeat,
    startTime,
    endTime,
  ]);

  const allowedRanges = ranges;
  // The draft's own date comes first, so every date can be removed here. A
  // series whose original date was removed starts from its next date instead.
  const previewRanges =
    (event.draft?.includesOriginal ?? true)
      ? [{ start: event.start, end: event.end }, ...allowedRanges]
      : allowedRanges;
  // a previewed date exists in the draft only once these settings are applied
  const canRemoveDates =
    !!onRemoveDate && !error && settingsKey === savedSettingsKey;
  const panelRef = useRef<HTMLElement>(null);
  // Removing a date unmounts its button; keep keyboard focus in the list on
  // the date that took its place, or on the panel once the list is gone.
  const previewRef = useRef<HTMLUListElement>(null);
  const focusAfterRemove = useRef<number | null>(null);
  const previewCount = previewRanges.length;
  useEffect(() => {
    const index = focusAfterRemove.current;
    if (index === null) return;
    focusAfterRemove.current = null;
    const buttons = previewRef.current?.querySelectorAll("button");
    const next = buttons?.[Math.min(index, buttons.length - 1)];
    (next ?? panelRef.current)?.focus({ preventScroll: true });
  }, [previewCount]);
  useEffect(() => {
    panelRef.current?.focus({
      preventScroll: window.matchMedia("(max-width: 1100px)").matches,
    });
  }, []);

  return (
    <aside
      ref={panelRef}
      tabIndex={-1}
      className={styles.sidebar}
      aria-label="Repeat booking"
      onKeyDown={(event) => {
        if (event.key === "Escape") onClose();
      }}
    >
      <header>
        <h3>Booking details</h3>
        <Button
          basic
          icon="close"
          aria-label="Close booking details"
          onClick={onClose}
        />
      </header>
      <div className={styles.details}>
        <h4>{event.title}</h4>
        {event.venueName && <p>{event.venueName}</p>}
        <dl className={styles.dateRows}>
          <div>
            <dt>Starts</dt>
            <dd>{format(event.start, "dd/MM/yyyy   HH:mm")}</dd>
          </div>
          <div>
            <dt>Ends</dt>
            <dd>{format(event.end, "dd/MM/yyyy   HH:mm")}</dd>
          </div>
        </dl>
        <label htmlFor="booking-repeat">Repeat</label>
        <Dropdown
          id="booking-repeat"
          aria-label="Repeat"
          className={styles.boxDropdown}
          selection
          fluid
          selectOnBlur={false}
          value={choice}
          options={REPEAT_OPTIONS}
          onChange={(_, { value }) => setChoice(value as RepeatChoice)}
        />
      </div>
      {warning && (
        <p role="alert" className={styles.error}>
          {warning}
        </p>
      )}
      {choice === "custom" && (
        <section className={styles.custom} aria-label="Custom repeat settings">
          <label htmlFor="repeat-frequency">Frequency</label>
          <Dropdown
            id="repeat-frequency"
            aria-label="Frequency"
            className={styles.boxDropdown}
            selection
            fluid
            selectOnBlur={false}
            value={frequency}
            options={FREQUENCIES.map((item) => ({
              key: item.value,
              value: item.value,
              text: item.value[0].toUpperCase() + item.value.slice(1),
            }))}
            onChange={(_, { value }) => setFrequency(value as RepeatFrequency)}
          />
          <label htmlFor="repeat-interval">Every</label>
          <div className={styles.interval}>
            <input
              id="repeat-interval"
              type="number"
              min={1}
              max={MAX_REPEAT_INTERVAL}
              step={1}
              value={interval}
              onChange={(event) => setInterval(event.target.value)}
            />
            <span>
              {UNITS[frequency]}
              {frequency === "weekly"
                ? " on:"
                : frequency === "yearly"
                  ? " in:"
                  : ""}
            </span>
          </div>
          {frequency === "weekly" && (
            <div
              className={styles.weekdays}
              role="group"
              aria-label="Repeat on weekdays"
            >
              {WEEKDAYS.map((day, index) => (
                <button
                  key={day}
                  type="button"
                  aria-label={day}
                  aria-pressed={weekdays.includes(index)}
                  onClick={() =>
                    setWeekdays((current) =>
                      current.includes(index)
                        ? current.filter((value) => value !== index)
                        : [...current, index],
                    )
                  }
                >
                  {day.slice(0, 3)}
                </button>
              ))}
            </div>
          )}
          {frequency === "monthly" && (
            <>
              <p className={styles.gridLabel}>Each selected date</p>
              <div
                className={styles.monthDays}
                role="group"
                aria-label="Repeat on dates of the month"
              >
                {Array.from({ length: 31 }, (_, index) => index + 1).map(
                  (day) => (
                    <button
                      type="button"
                      key={day}
                      aria-label={`Day ${day}`}
                      aria-pressed={monthDays.includes(day)}
                      onClick={() =>
                        setMonthDays((current) =>
                          current.includes(day)
                            ? current.filter((value) => value !== day)
                            : [...current, day],
                        )
                      }
                    >
                      {day}
                    </button>
                  ),
                )}
              </div>
            </>
          )}
          {frequency === "yearly" && (
            <>
              <div
                className={styles.months}
                role="group"
                aria-label="Repeat in months"
              >
                {MONTHS.map((month, index) => (
                  <button
                    type="button"
                    key={month}
                    aria-label={month}
                    aria-pressed={months.includes(index)}
                    onClick={() =>
                      setMonths((current) =>
                        current.includes(index)
                          ? current.filter((value) => value !== index)
                          : [...current, index],
                      )
                    }
                  >
                    {month}
                  </button>
                ))}
              </div>
              <p className={styles.help}>
                On day {getDate(event.start)} of each selected month.
              </p>
            </>
          )}
        </section>
      )}
      {choice !== "never" && (
        <>
          <label htmlFor="repeat-end-date">End on</label>
          <input
            id="repeat-end-date"
            type="date"
            min={format(event.start, "yyyy-MM-dd")}
            max={format(maximumEndDate, "yyyy-MM-dd")}
            value={endOn}
            onChange={(event) => setEndOn(event.target.value)}
            aria-describedby="repeat-end-help"
          />
          <p id="repeat-end-help" className={styles.help}>
            Repeat through this date, inclusive. Defaults to one month after the
            booking starts. Limited to {MAX_REPEAT_WEEKS} weeks from the first
            booking (through {format(maximumEndDate, "dd/MM/yyyy")}).
          </p>
          {error && (
            <p role="alert" className={styles.error}>
              {error}
            </p>
          )}
          <h4>Preview repeated dates</h4>
          {!error && allowedRanges.length === 0 ? (
            <p role="status" className={styles.help}>
              No repeated dates. These settings do not add any bookings. Adjust
              the repeat settings or end date to add repeated bookings.
            </p>
          ) : allowedRanges.length > 0 ? (
            <ul className={styles.preview} ref={previewRef}>
              {previewRanges.map((range, index) => {
                const label = displayDateTimeRange(range.start, range.end);
                return (
                  <li key={range.start.getTime()}>
                    <span>{label}</span>
                    {canRemoveDates && (
                      <Button
                        basic
                        compact
                        icon="close"
                        type="button"
                        className={styles.removeDate}
                        aria-label={`Remove ${label}`}
                        title="Remove this date"
                        onClick={() => {
                          focusAfterRemove.current = index;
                          onRemoveDate(range);
                        }}
                      />
                    )}
                  </li>
                );
              })}
            </ul>
          ) : null}
          {(rule.frequency === "monthly" || rule.frequency === "yearly") && (
            <p className={styles.help}>
              Dates that do not exist in a month or year are skipped.
            </p>
          )}
        </>
      )}
      <p className={styles.help}>
        {choice === "never"
          ? "This booking will not repeat."
          : "Repeat settings are saved automatically to this draft."}{" "}
        Continue through the booking form to submit your request.
      </p>
    </aside>
  );
}
