import type { ReactNode } from "react";
import { act, renderHook, waitFor } from "@testing-library/react-native";
import { getDatabase } from "../../src/db/database";
import {
  DEFAULT_REMINDER_SETTINGS, getDailyLessonLimit, getReminderSettings, setDailyLessonLimit, setReminderSettings,
} from "../../src/db/settings";
import { SettingsProvider, useSettings } from "../../src/contexts/SettingsContext";
import { rescheduleReminders } from "../../src/notifications/reschedule";
import { createMigratedTestDb } from "../helpers/testDb";

jest.mock("../../src/db/database", () => ({ getDatabase: jest.fn() }));
jest.mock("../../src/notifications/reschedule", () => ({ rescheduleReminders: jest.fn() }));

const mockReschedule = jest.mocked(rescheduleReminders);
const wrapper = ({ children }: { children: ReactNode }) => <SettingsProvider>{children}</SettingsProvider>;

let db: Awaited<ReturnType<typeof createMigratedTestDb>>;

beforeEach(async () => {
  db = await createMigratedTestDb();
  jest.mocked(getDatabase).mockResolvedValue(db);
  mockReschedule.mockReset().mockResolvedValue({ status: "scheduled", count: 0 });
});

describe("reminders", () => {
  it("starts with the defaults and loads saved ones", async () => {
    await setReminderSettings(db, { summaryEnabled: true });

    const { result } = await renderHook(() => useSettings(), { wrapper });

    await waitFor(() => expect(result.current.reminders.summaryEnabled).toBe(true));
    expect(result.current.reminders.minPile).toBe(DEFAULT_REMINDER_SETTINGS.minPile);
  });

  it("saves a change and reschedules", async () => {
    const { result } = await renderHook(() => useSettings(), { wrapper });

    await act(() => result.current.updateReminders({ lessonEnabled: true, lessonTime: 19 * 60 }));

    expect(result.current.reminders).toMatchObject({ lessonEnabled: true, lessonTime: 1140 });
    expect((await getReminderSettings(db)).lessonTime).toBe(1140);
    expect(mockReschedule).toHaveBeenCalledWith(db);
  });

  it("reschedules when the daily lesson limit changes", async () => {
    const { result } = await renderHook(() => useSettings(), { wrapper });

    await act(() => result.current.setDailyLessonLimit(25));

    expect(mockReschedule).toHaveBeenCalledTimes(1);
  });

  it("flags blocked notifications and clears the flag once allowed", async () => {
    mockReschedule.mockResolvedValueOnce({ status: "no-permission" });
    const { result } = await renderHook(() => useSettings(), { wrapper });

    await act(() => result.current.updateReminders({ reviewsEnabled: true }));
    expect(result.current.notificationsBlocked).toBe(true);

    await act(() => result.current.updateReminders({ minPile: 5 }));
    expect(result.current.notificationsBlocked).toBe(false);
  });

  it("still saves when scheduling fails", async () => {
    mockReschedule.mockRejectedValue(new Error("native module missing"));
    const { result } = await renderHook(() => useSettings(), { wrapper });

    await act(() => result.current.updateReminders({ quietEnabled: false }));

    expect((await getReminderSettings(db)).quietEnabled).toBe(false);
  });
});

it("starts at the default of 15", async () => {
  const { result } = await renderHook(() => useSettings(), { wrapper });

  expect(result.current.dailyLessonLimit).toBe(15);
});

it("loads the saved limit", async () => {
  await setDailyLessonLimit(db, 30);

  const { result } = await renderHook(() => useSettings(), { wrapper });

  await waitFor(() => expect(result.current.dailyLessonLimit).toBe(30));
});

it("saves a new limit to the database", async () => {
  const { result } = await renderHook(() => useSettings(), { wrapper });

  await act(() => result.current.setDailyLessonLimit(20));

  expect(result.current.dailyLessonLimit).toBe(20);
  expect(await getDailyLessonLimit(db)).toBe(20);
});

it("clamps values outside 5–999", async () => {
  const { result } = await renderHook(() => useSettings(), { wrapper });

  await act(() => result.current.setDailyLessonLimit(0));

  expect(result.current.dailyLessonLimit).toBe(5);
});

it("keeps the default if the database can't be opened", async () => {
  jest.mocked(getDatabase).mockRejectedValue(new Error("no db"));

  const { result } = await renderHook(() => useSettings(), { wrapper });

  await waitFor(() => expect(getDatabase).toHaveBeenCalled());
  expect(result.current.dailyLessonLimit).toBe(15);
});

it("throws a clear error outside SettingsProvider", async () => {
  jest.spyOn(console, "error").mockImplementation(() => {});

  await expect(async () => {
    await renderHook(() => useSettings());
  }).rejects.toThrow("useSettings must be used inside SettingsProvider");
});
