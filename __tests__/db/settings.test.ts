import { claimForUser } from "../../src/db/repository";
import {
  clampDailyLessonLimit, DEFAULT_DAILY_LESSON_LIMIT, DEFAULT_REMINDER_SETTINGS, getDailyLessonLimit,
  getReminderSettings, normalizeReminderSettings, setDailyLessonLimit, setReminderSettings,
} from "../../src/db/settings";
import { createMigratedTestDb } from "../helpers/testDb";

describe("daily lesson limit", () => {
  it("defaults to 15 when never set", async () => {
    const db = await createMigratedTestDb();

    expect(await getDailyLessonLimit(db)).toBe(DEFAULT_DAILY_LESSON_LIMIT);
    expect(DEFAULT_DAILY_LESSON_LIMIT).toBe(15);
  });

  it("saves and reads back a new limit", async () => {
    const db = await createMigratedTestDb();

    await setDailyLessonLimit(db, 25);
    await setDailyLessonLimit(db, 30);

    expect(await getDailyLessonLimit(db)).toBe(30);
  });

  it("keeps the limit inside 5–999", async () => {
    const db = await createMigratedTestDb();

    expect(await setDailyLessonLimit(db, 0)).toBe(5);
    expect(await setDailyLessonLimit(db, 500)).toBe(500);
    expect(await setDailyLessonLimit(db, 5000)).toBe(999);
    expect(await getDailyLessonLimit(db)).toBe(999);
  });

  it.each([
    [NaN, 15],
    [Infinity, 15],
    [12.6, 13],
  ])("clamps %p to %p", (input, expected) => {
    expect(clampDailyLessonLimit(input)).toBe(expected);
  });

  it("falls back to the default if the stored value is garbage", async () => {
    const db = await createMigratedTestDb();
    await db.runAsync("INSERT INTO settings (key, value) VALUES ('daily_lesson_limit', 'abc')", []);

    expect(await getDailyLessonLimit(db)).toBe(15);
  });

  it("survives switching to another WaniKani account", async () => {
    const db = await createMigratedTestDb();
    await claimForUser(db, "user-a");
    await setDailyLessonLimit(db, 40);

    await claimForUser(db, "user-b"); // wipes WaniKani data

    expect(await getDailyLessonLimit(db)).toBe(40);
  });
});

describe("reminder settings", () => {
  it("uses the defaults when never set", async () => {
    const db = await createMigratedTestDb();

    expect(await getReminderSettings(db)).toEqual(DEFAULT_REMINDER_SETTINGS);
    expect(DEFAULT_REMINDER_SETTINGS).toMatchObject({
      reviewsEnabled: true, minPile: 1, lessonEnabled: false, lessonTime: 1080,
      summaryEnabled: false, summaryTime: 480, quietEnabled: true, quietStart: 1320, quietEnd: 420,
    });
  });

  it("merges a change into the stored settings", async () => {
    const db = await createMigratedTestDb();

    await setReminderSettings(db, { lessonEnabled: true });
    const saved = await setReminderSettings(db, { minPile: 10 });

    expect(saved).toEqual({ ...DEFAULT_REMINDER_SETTINGS, lessonEnabled: true, minPile: 10 });
    expect(await getReminderSettings(db)).toEqual(saved);
  });

  it("keeps the minimum pile inside 1–999 and times inside a day", async () => {
    const db = await createMigratedTestDb();

    const saved = await setReminderSettings(db, { minPile: 5000, lessonTime: 2000, summaryTime: -5, quietStart: 61.6 });

    expect(saved.minPile).toBe(999);
    expect(saved.lessonTime).toBe(1439);
    expect(saved.summaryTime).toBe(0);
    expect(saved.quietStart).toBe(62);
    expect(normalizeReminderSettings({ minPile: 0 }).minPile).toBe(1);
  });

  it("falls back to defaults for garbage or partly missing values", async () => {
    const db = await createMigratedTestDb();
    await db.runAsync("INSERT INTO settings (key, value) VALUES ('reminders', 'not json')", []);
    expect(await getReminderSettings(db)).toEqual(DEFAULT_REMINDER_SETTINGS);

    expect(normalizeReminderSettings({ reviewsEnabled: "yes", minPile: "7", quietEnabled: false })).toEqual({
      ...DEFAULT_REMINDER_SETTINGS, quietEnabled: false,
    });
  });

  it("survives switching to another WaniKani account", async () => {
    const db = await createMigratedTestDb();
    await claimForUser(db, "user-a");
    await setReminderSettings(db, { summaryEnabled: true });

    await claimForUser(db, "user-b");

    expect((await getReminderSettings(db)).summaryEnabled).toBe(true);
  });
});
