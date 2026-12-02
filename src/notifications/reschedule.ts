import * as Notifications from "expo-notifications";
import { AndroidImportance } from "expo-notifications";
import { Platform } from "react-native";
import { getForecast, getTodoCounts } from "../db/queries";
import { getDailyLessonLimit, getReminderSettings, type ReminderSettings } from "../db/settings";
import type { Db } from "../db/types";
import { startOfLocalDay } from "../utils/time";
import { DAILY_DAYS_AHEAD, planNotifications, type PlannedNotification } from "./schedule";

export const CHANNEL_ID = "reminders";

export type RescheduleResult =
  | { status: "scheduled"; count: number }
  | { status: "off" }
  | { status: "no-permission" };

const anyEnabled = (s: ReminderSettings) => s.reviewsEnabled || s.lessonEnabled || s.summaryEnabled;

/** Builds the reminder plan from what is stored on the device. */
export async function buildReminderPlan(db: Db, now: Date = new Date()): Promise<PlannedNotification[]> {
  const [settings, dailyLessonLimit, counts] = await Promise.all([
    getReminderSettings(db),
    getDailyLessonLimit(db),
    getTodoCounts(db, now, startOfLocalDay(now)),
  ]);
  const forecast = await getForecast(db, now, counts.reviewsAvailable, (DAILY_DAYS_AHEAD + 1) * 24);
  return planNotifications({
    now,
    settings,
    reviewsNow: counts.reviewsAvailable,
    forecast,
    lessonsAvailable: counts.lessonsAvailable,
    lessonsStartedToday: counts.lessonsStartedToday,
    dailyLessonLimit,
  });
}

/**
 * Returns true when notifications may be shown. Asks the user only if they
 * haven't answered yet; never nags after a "no".
 */
export async function ensureNotificationPermission(): Promise<boolean> {
  const current = await Notifications.getPermissionsAsync();
  if (current.granted) return true;
  if (!current.canAskAgain) return false;
  return (await Notifications.requestPermissionsAsync()).granted;
}

/** Replaces every scheduled reminder with a fresh plan. Safe to call often. */
export async function rescheduleReminders(db: Db, now: Date = new Date()): Promise<RescheduleResult> {
  const settings = await getReminderSettings(db);
  await Notifications.cancelAllScheduledNotificationsAsync();
  if (!anyEnabled(settings)) return { status: "off" };
  if (!(await ensureNotificationPermission())) return { status: "no-permission" };

  if (Platform.OS === "android") {
    await Notifications.setNotificationChannelAsync(CHANNEL_ID, {
      name: "Reminders",
      importance: AndroidImportance.DEFAULT,
    });
  }

  const plan = await buildReminderPlan(db, now);
  for (const n of plan) {
    await Notifications.scheduleNotificationAsync({
      identifier: n.id,
      content: { title: n.title, body: n.body },
      trigger: { type: Notifications.SchedulableTriggerInputTypes.DATE, date: n.at, channelId: CHANNEL_ID },
    });
  }
  return { status: "scheduled", count: plan.length };
}
