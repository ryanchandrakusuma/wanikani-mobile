import type { ForecastHour } from "../db/queries";
import type { ReminderSettings } from "../db/settings";

/** iOS keeps at most 64 pending local notifications; stay well under it. */
export const MAX_SCHEDULED = 48;
/** How many days ahead the daily reminders are scheduled. */
export const DAILY_DAYS_AHEAD = 7;

export interface PlannedNotification {
  id: string;
  at: Date;
  title: string;
  body: string;
}

export interface ScheduleInput {
  now: Date;
  settings: ReminderSettings;
  /** Reviews waiting right now. */
  reviewsNow: number;
  /** Future review hours (from getForecast), covering at least DAILY_DAYS_AHEAD days. */
  forecast: ForecastHour[];
  /** Lessons unlocked and not yet started. */
  lessonsAvailable: number;
  /** Lessons started since local midnight. */
  lessonsStartedToday: number;
  dailyLessonLimit: number;
}

function minutesOfDay(d: Date): number {
  return d.getHours() * 60 + d.getMinutes();
}

/** The local time `minutes` after midnight on the same calendar day as `d`, shifted by `days`. */
function atMinutes(d: Date, minutes: number, days = 0): Date {
  return new Date(d.getFullYear(), d.getMonth(), d.getDate() + days, 0, minutes, 0, 0);
}

function dayKey(d: Date): string {
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

/** True when `d` falls in the quiet range (which may wrap past midnight). */
export function isQuiet(d: Date, settings: ReminderSettings): boolean {
  const { quietEnabled, quietStart: start, quietEnd: end } = settings;
  if (!quietEnabled || start === end) return false;
  const m = minutesOfDay(d);
  return start < end ? m >= start && m < end : m >= start || m < end;
}

/** The first end of quiet hours strictly after `d`. */
function nextQuietEnd(d: Date, settings: ReminderSettings): Date {
  const end = atMinutes(d, settings.quietEnd);
  return end.getTime() > d.getTime() ? end : atMinutes(d, settings.quietEnd, 1);
}

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;

/** Reviews waiting at time `t`, assuming none are done in between. */
function reviewsWaitingAt(t: Date, reviewsNow: number, forecast: ForecastHour[]): number {
  let waiting = reviewsNow;
  for (const hour of forecast) {
    if (hour.hourStart.getTime() > t.getTime()) break;
    waiting = hour.cumulative;
  }
  return waiting;
}

function reviewReminders(input: ScheduleInput): PlannedNotification[] {
  const { now, settings, forecast } = input;
  if (!settings.reviewsEnabled) return [];
  // Fire time -> reviews waiting then. Hours inside quiet time move to its end and merge.
  const byTime = new Map<number, number>();
  for (const hour of forecast) {
    if (hour.count === 0 || hour.hourStart.getTime() <= now.getTime()) continue;
    if (hour.cumulative < settings.minPile) continue;
    const at = isQuiet(hour.hourStart, settings) ? nextQuietEnd(hour.hourStart, settings) : hour.hourStart;
    byTime.set(at.getTime(), Math.max(byTime.get(at.getTime()) ?? 0, hour.cumulative));
  }
  return [...byTime.entries()].map(([time, waiting]) => ({
    id: `reviews-${new Date(time).toISOString()}`,
    at: new Date(time),
    title: "Reviews ready",
    body: `${plural(waiting, "review")} waiting`,
  }));
}

function lessonReminders(input: ScheduleInput): PlannedNotification[] {
  const { now, settings, lessonsAvailable, lessonsStartedToday, dailyLessonLimit } = input;
  if (!settings.lessonEnabled || lessonsAvailable <= 0) return [];
  const out: PlannedNotification[] = [];
  for (let day = 0; day <= DAILY_DAYS_AHEAD; day++) {
    const at = atMinutes(now, settings.lessonTime, day);
    if (at.getTime() <= now.getTime()) continue;
    const leftToday = dailyLessonLimit - (day === 0 ? lessonsStartedToday : 0);
    const count = Math.min(lessonsAvailable, leftToday);
    if (count <= 0) continue;
    out.push({
      id: `lessons-${dayKey(at)}`,
      at,
      title: "Lesson time",
      body: `${plural(count, "lesson")} left for today`,
    });
  }
  return out.slice(0, DAILY_DAYS_AHEAD);
}

function summaryReminders(input: ScheduleInput): PlannedNotification[] {
  const { now, settings, reviewsNow, forecast } = input;
  if (!settings.summaryEnabled) return [];
  const out: PlannedNotification[] = [];
  for (let day = 0; day <= DAILY_DAYS_AHEAD; day++) {
    const at = atMinutes(now, settings.summaryTime, day);
    if (at.getTime() <= now.getTime()) continue;
    const waiting = reviewsWaitingAt(at, reviewsNow, forecast);
    if (waiting <= 0) continue;
    out.push({
      id: `summary-${dayKey(at)}`,
      at,
      title: "Daily review summary",
      body: `${plural(waiting, "review")} waiting`,
    });
  }
  return out.slice(0, DAILY_DAYS_AHEAD);
}

/** Every reminder to schedule, earliest first, capped at MAX_SCHEDULED. */
export function planNotifications(input: ScheduleInput): PlannedNotification[] {
  return [...reviewReminders(input), ...lessonReminders(input), ...summaryReminders(input)]
    .sort((a, b) => a.at.getTime() - b.at.getTime())
    .slice(0, MAX_SCHEDULED);
}
