import * as Notifications from "expo-notifications";
import type { WKAssignment } from "../../src/api/types";
import { toWkTime } from "../../src/db/queries";
import { upsert } from "../../src/db/repository";
import { setDailyLessonLimit, setReminderSettings } from "../../src/db/settings";
import {
  buildReminderPlan, CHANNEL_ID, ensureNotificationPermission, rescheduleReminders,
} from "../../src/notifications/reschedule";
import { assignment, subject } from "../helpers/fixtures";
import { createMigratedTestDb } from "../helpers/testDb";

jest.mock("expo-notifications", () => ({
  getPermissionsAsync: jest.fn(),
  requestPermissionsAsync: jest.fn(),
  cancelAllScheduledNotificationsAsync: jest.fn(async () => {}),
  setNotificationChannelAsync: jest.fn(async () => null),
  scheduleNotificationAsync: jest.fn(async () => "id"),
  AndroidImportance: { DEFAULT: "default" },
  SchedulableTriggerInputTypes: { DATE: "date" },
}));

const N = jest.mocked(Notifications);
const granted = { granted: true, canAskAgain: true, status: "granted" } as never;
const undetermined = { granted: false, canAskAgain: true, status: "undetermined" } as never;
const deniedForGood = { granted: false, canAskAgain: false, status: "denied" } as never;

// Local time, 2 Dec 2026 10:30.
const NOW = new Date(2026, 11, 2, 10, 30);
const inHours = (h: number) => toWkTime(new Date(NOW.getTime() + h * 3_600_000));

type TestDb = Awaited<ReturnType<typeof createMigratedTestDb>>;
let nextId = 1;
async function add(db: TestDb, a: Partial<WKAssignment>) {
  const id = nextId++;
  await upsert.subjects(db, [subject(id)]);
  await upsert.assignments(db, [assignment(id, a)]);
}
const review = (hours: number) => ({
  srs_stage: 3, started_at: "2026-11-01T00:00:00.000000Z", available_at: inHours(hours),
});
const lesson = { srs_stage: 0, started_at: null, available_at: null, unlocked_at: "2026-11-01T00:00:00.000000Z" };

describe("buildReminderPlan", () => {
  it("plans from the stored assignments, settings and daily limit", async () => {
    const db = await createMigratedTestDb();
    await add(db, review(-1)); // waiting now
    await add(db, review(1.5)); // unlocks at 12:00
    for (let i = 0; i < 3; i++) await add(db, lesson);
    await setDailyLessonLimit(db, 5);
    await setReminderSettings(db, { lessonEnabled: true, lessonTime: 18 * 60, quietEnabled: false });

    const plan = await buildReminderPlan(db, NOW);

    expect(plan.map((n) => [n.at.getHours(), n.body]).slice(0, 2)).toEqual([
      [12, "2 reviews waiting"],
      [18, "3 lessons left for today"],
    ]);
  });

  it("looks a week ahead for reviews", async () => {
    const db = await createMigratedTestDb();
    await add(db, review(24 * 6 + 2));

    const plan = await buildReminderPlan(db, NOW);

    expect(plan).toHaveLength(1);
  });
});

describe("ensureNotificationPermission", () => {
  it("does not ask again once granted", async () => {
    N.getPermissionsAsync.mockResolvedValue(granted);

    expect(await ensureNotificationPermission()).toBe(true);
    expect(N.requestPermissionsAsync).not.toHaveBeenCalled();
  });

  it("asks when the user hasn't answered yet", async () => {
    N.getPermissionsAsync.mockResolvedValue(undetermined);
    N.requestPermissionsAsync.mockResolvedValue(granted);

    expect(await ensureNotificationPermission()).toBe(true);
    expect(N.requestPermissionsAsync).toHaveBeenCalledTimes(1);
  });

  it("never asks again after a permanent no", async () => {
    N.getPermissionsAsync.mockResolvedValue(deniedForGood);

    expect(await ensureNotificationPermission()).toBe(false);
    expect(N.requestPermissionsAsync).not.toHaveBeenCalled();
  });
});

describe("rescheduleReminders", () => {
  it("replaces all scheduled reminders with the new plan", async () => {
    N.getPermissionsAsync.mockResolvedValue(granted);
    const db = await createMigratedTestDb();
    await add(db, review(1.5));
    await add(db, review(3.5));
    await setReminderSettings(db, { quietEnabled: false });

    const result = await rescheduleReminders(db, NOW);

    expect(result).toEqual({ status: "scheduled", count: 2 });
    expect(N.cancelAllScheduledNotificationsAsync).toHaveBeenCalledTimes(1);
    expect(N.scheduleNotificationAsync).toHaveBeenCalledTimes(2);
    expect(N.scheduleNotificationAsync.mock.calls[0][0]).toEqual({
      identifier: expect.stringMatching(/^reviews-/),
      content: { title: "Reviews ready", body: "1 review waiting" },
      trigger: { type: "date", date: new Date(2026, 11, 2, 12), channelId: CHANNEL_ID },
    });
  });

  it("only cancels when every reminder is turned off", async () => {
    const db = await createMigratedTestDb();
    await add(db, review(1.5));
    await setReminderSettings(db, { reviewsEnabled: false });

    expect(await rescheduleReminders(db, NOW)).toEqual({ status: "off" });
    expect(N.cancelAllScheduledNotificationsAsync).toHaveBeenCalledTimes(1);
    expect(N.getPermissionsAsync).not.toHaveBeenCalled();
    expect(N.scheduleNotificationAsync).not.toHaveBeenCalled();
  });

  it("schedules nothing without permission", async () => {
    N.getPermissionsAsync.mockResolvedValue(deniedForGood);
    const db = await createMigratedTestDb();
    await add(db, review(1.5));

    expect(await rescheduleReminders(db, NOW)).toEqual({ status: "no-permission" });
    expect(N.scheduleNotificationAsync).not.toHaveBeenCalled();
  });
});
