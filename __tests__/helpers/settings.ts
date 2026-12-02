import type { useSettings } from "../../src/contexts/SettingsContext";
import { DEFAULT_REMINDER_SETTINGS } from "../../src/db/settings";

type SettingsValue = ReturnType<typeof useSettings>;

/** A complete useSettings() value for screen tests; override only what the test cares about. */
export function mockSettings(over: Partial<SettingsValue> = {}): SettingsValue {
  return {
    dailyLessonLimit: 15,
    setDailyLessonLimit: jest.fn(),
    reminders: { ...DEFAULT_REMINDER_SETTINGS },
    updateReminders: jest.fn(),
    notificationsBlocked: false,
    ...over,
  };
}
