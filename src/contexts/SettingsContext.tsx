import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from "react";
import { getDatabase } from "../db/database";
import {
  clampDailyLessonLimit, DEFAULT_DAILY_LESSON_LIMIT, DEFAULT_REMINDER_SETTINGS, getDailyLessonLimit,
  getReminderSettings, normalizeReminderSettings, setDailyLessonLimit as saveDailyLessonLimit,
  setReminderSettings, type ReminderSettings,
} from "../db/settings";
import type { Db } from "../db/types";
import { rescheduleReminders } from "../notifications/reschedule";

interface SettingsState {
  dailyLessonLimit: number;
  setDailyLessonLimit: (n: number) => Promise<void>;
  reminders: ReminderSettings;
  updateReminders: (change: Partial<ReminderSettings>) => Promise<void>;
  /** True when reminders are on but the phone doesn't allow notifications. */
  notificationsBlocked: boolean;
}

const SettingsContext = createContext<SettingsState | null>(null);

/** Device preferences, stored in SQLite so they survive restarts and account switches. */
export function SettingsProvider({ children }: { children: ReactNode }) {
  const [dailyLessonLimit, setLimit] = useState(DEFAULT_DAILY_LESSON_LIMIT);
  const [reminders, setReminders] = useState<ReminderSettings>(DEFAULT_REMINDER_SETTINGS);
  const [notificationsBlocked, setBlocked] = useState(false);

  useEffect(() => {
    let cancelled = false;
    getDatabase()
      .then(async (db) => {
        const [limit, saved] = await Promise.all([getDailyLessonLimit(db), getReminderSettings(db)]);
        if (cancelled) return;
        setLimit(limit);
        setReminders(saved);
      })
      .catch(() => { /* keep the defaults */ });
    return () => { cancelled = true; };
  }, []);

  /** Applies saved settings to the scheduled reminders; never fails the save. */
  const reschedule = useCallback(async (db: Db) => {
    try {
      setBlocked((await rescheduleReminders(db)).status === "no-permission");
    } catch {
      /* reminders are best-effort */
    }
  }, []);

  const setDailyLessonLimit = useCallback(async (n: number) => {
    setLimit(clampDailyLessonLimit(n)); // update the UI immediately
    const db = await getDatabase();
    setLimit(await saveDailyLessonLimit(db, n));
    await reschedule(db); // the lesson reminder counts against the limit
  }, [reschedule]);

  const updateReminders = useCallback(async (change: Partial<ReminderSettings>) => {
    setReminders((current) => normalizeReminderSettings({ ...current, ...change })); // update the UI immediately
    const db = await getDatabase();
    setReminders(await setReminderSettings(db, change));
    await reschedule(db);
  }, [reschedule]);

  const value = useMemo(
    () => ({ dailyLessonLimit, setDailyLessonLimit, reminders, updateReminders, notificationsBlocked }),
    [dailyLessonLimit, setDailyLessonLimit, reminders, updateReminders, notificationsBlocked],
  );
  return <SettingsContext.Provider value={value}>{children}</SettingsContext.Provider>;
}

export function useSettings() {
  const ctx = useContext(SettingsContext);
  if (!ctx) throw new Error("useSettings must be used inside SettingsProvider");
  return ctx;
}
