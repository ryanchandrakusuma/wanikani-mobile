import type { Db } from "./types";

/** WaniKani's own default daily lesson limit. */
export const DEFAULT_DAILY_LESSON_LIMIT = 15;
export const MIN_DAILY_LESSON_LIMIT = 5;
export const MAX_DAILY_LESSON_LIMIT = 999;
export const DAILY_LESSON_LIMIT_STEP = 5;

const KEY = "daily_lesson_limit";

export function clampDailyLessonLimit(n: number): number {
  if (!Number.isFinite(n)) return DEFAULT_DAILY_LESSON_LIMIT;
  return Math.min(MAX_DAILY_LESSON_LIMIT, Math.max(MIN_DAILY_LESSON_LIMIT, Math.round(n)));
}

export async function getDailyLessonLimit(db: Db): Promise<number> {
  const row = await db.getFirstAsync<{ value: string }>("SELECT value FROM settings WHERE key = ?", [KEY]);
  return row ? clampDailyLessonLimit(Number(row.value)) : DEFAULT_DAILY_LESSON_LIMIT;
}

/** Reminder preferences. Times are minutes after local midnight (0–1439). */
export interface ReminderSettings {
  reviewsEnabled: boolean;
  /** Notify about new reviews only once this many are waiting (1 = any). */
  minPile: number;
  lessonEnabled: boolean;
  lessonTime: number;
  summaryEnabled: boolean;
  summaryTime: number;
  quietEnabled: boolean;
  quietStart: number;
  quietEnd: number;
}

export const DEFAULT_REMINDER_SETTINGS: ReminderSettings = {
  reviewsEnabled: true,
  minPile: 1,
  lessonEnabled: false,
  lessonTime: 18 * 60,
  summaryEnabled: false,
  summaryTime: 8 * 60,
  quietEnabled: true,
  quietStart: 22 * 60,
  quietEnd: 7 * 60,
};

export const MIN_PILE_MIN = 1;
export const MIN_PILE_MAX = 999;

const REMINDERS_KEY = "reminders";
const MINUTES_PER_DAY = 24 * 60;

function clampInt(value: unknown, min: number, max: number, fallback: number): number {
  const n = typeof value === "number" ? value : Number.NaN;
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, Math.round(n)));
}

function bool(value: unknown, fallback: boolean): boolean {
  return typeof value === "boolean" ? value : fallback;
}

/** Fills in missing or invalid fields with defaults and keeps numbers in range. */
export function normalizeReminderSettings(input: unknown): ReminderSettings {
  const raw = (input && typeof input === "object" ? input : {}) as Partial<Record<keyof ReminderSettings, unknown>>;
  const d = DEFAULT_REMINDER_SETTINGS;
  const time = (v: unknown, fallback: number) => clampInt(v, 0, MINUTES_PER_DAY - 1, fallback);
  return {
    reviewsEnabled: bool(raw.reviewsEnabled, d.reviewsEnabled),
    minPile: clampInt(raw.minPile, MIN_PILE_MIN, MIN_PILE_MAX, d.minPile),
    lessonEnabled: bool(raw.lessonEnabled, d.lessonEnabled),
    lessonTime: time(raw.lessonTime, d.lessonTime),
    summaryEnabled: bool(raw.summaryEnabled, d.summaryEnabled),
    summaryTime: time(raw.summaryTime, d.summaryTime),
    quietEnabled: bool(raw.quietEnabled, d.quietEnabled),
    quietStart: time(raw.quietStart, d.quietStart),
    quietEnd: time(raw.quietEnd, d.quietEnd),
  };
}

export async function getReminderSettings(db: Db): Promise<ReminderSettings> {
  const row = await db.getFirstAsync<{ value: string }>("SELECT value FROM settings WHERE key = ?", [REMINDERS_KEY]);
  if (!row) return { ...DEFAULT_REMINDER_SETTINGS };
  try {
    return normalizeReminderSettings(JSON.parse(row.value));
  } catch {
    return { ...DEFAULT_REMINDER_SETTINGS };
  }
}

/** Merges the change into the stored settings and returns what was saved. */
export async function setReminderSettings(db: Db, change: Partial<ReminderSettings>): Promise<ReminderSettings> {
  const value = normalizeReminderSettings({ ...(await getReminderSettings(db)), ...change });
  await db.runAsync(
    "INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
    [REMINDERS_KEY, JSON.stringify(value)],
  );
  return value;
}

/** Saves the limit (clamped to the allowed range) and returns what was saved. */
export async function setDailyLessonLimit(db: Db, n: number): Promise<number> {
  const value = clampDailyLessonLimit(n);
  await db.runAsync(
    "INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
    [KEY, String(value)],
  );
  return value;
}
