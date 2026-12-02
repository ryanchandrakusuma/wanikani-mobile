import { Linking, Platform } from "react-native";
import { fireEvent, render, screen } from "@testing-library/react-native";
import { DateTimePickerAndroid } from "@react-native-community/datetimepicker";
import { formatMinutes, RemindersPanel } from "../../src/components/RemindersPanel";
import { useSettings } from "../../src/contexts/SettingsContext";
import { DEFAULT_REMINDER_SETTINGS, type ReminderSettings } from "../../src/db/settings";
import { mockSettings } from "../helpers/settings";

jest.mock("../../src/contexts/SettingsContext", () => ({ useSettings: jest.fn() }));
jest.mock("@react-native-community/datetimepicker", () => {
  const { View } = jest.requireActual("react-native");
  const Picker = (props: object) => <View testID="inline-time-picker" {...props} />;
  return { __esModule: true, default: Picker, DateTimePickerAndroid: { open: jest.fn() } };
});

const mockUpdate = jest.fn();

function setup(reminders: Partial<ReminderSettings> = {}, blocked = false) {
  jest.mocked(useSettings).mockReturnValue(mockSettings({
    reminders: { ...DEFAULT_REMINDER_SETTINGS, ...reminders },
    updateReminders: mockUpdate,
    notificationsBlocked: blocked,
  }));
}

const originalOS = Platform.OS;
beforeEach(() => {
  mockUpdate.mockReset().mockResolvedValue(undefined);
  jest.mocked(DateTimePickerAndroid.open).mockReset();
});
afterEach(() => { Platform.OS = originalOS; });

it("formats minutes after midnight as a 24-hour clock", () => {
  expect(formatMinutes(0)).toBe("00:00");
  expect(formatMinutes(7 * 60 + 5)).toBe("07:05");
  expect(formatMinutes(1439)).toBe("23:59");
});

it("shows the defaults: review reminders on with quiet hours, daily ones off", async () => {
  setup();
  await render(<RemindersPanel />);

  expect(screen.getByLabelText("New reviews unlocked").props.value).toBe(true);
  expect(screen.getByTestId("min-pile").props.value).toBe("1");
  expect(screen.getByLabelText("Daily lesson reminder").props.value).toBe(false);
  expect(screen.queryByLabelText(/Lesson reminder time/)).toBeNull();
  expect(screen.getByLabelText("Daily review summary").props.value).toBe(false);
  expect(screen.getByLabelText("Quiet from, 22:00")).toBeTruthy();
  expect(screen.getByLabelText("Quiet until, 07:00")).toBeTruthy();
});

it("saves toggles", async () => {
  setup();
  await render(<RemindersPanel />);

  await fireEvent(screen.getByLabelText("Daily lesson reminder"), "valueChange", true);
  await fireEvent(screen.getByLabelText("New reviews unlocked"), "valueChange", false);

  expect(mockUpdate).toHaveBeenCalledWith({ lessonEnabled: true });
  expect(mockUpdate).toHaveBeenCalledWith({ reviewsEnabled: false });
});

it("hides the minimum pile when review reminders are off", async () => {
  setup({ reviewsEnabled: false, quietEnabled: false });
  await render(<RemindersPanel />);

  expect(screen.queryByTestId("min-pile")).toBeNull();
  expect(screen.queryByLabelText(/Quiet from/)).toBeNull();
});

it("changes the minimum pile one at a time and by typing", async () => {
  setup({ minPile: 10 });
  await render(<RemindersPanel />);

  await fireEvent.press(screen.getByLabelText("Increase minimum reviews waiting"));
  expect(mockUpdate).toHaveBeenLastCalledWith({ minPile: 11 });

  await fireEvent.changeText(screen.getByTestId("min-pile"), "25");
  await fireEvent(screen.getByTestId("min-pile"), "endEditing");
  expect(mockUpdate).toHaveBeenLastCalledWith({ minPile: 25 });
});

it("disables − at a minimum pile of 1", async () => {
  setup();
  await render(<RemindersPanel />);

  expect(screen.getByLabelText("Decrease minimum reviews waiting")).toBeDisabled();
});

describe("time picking", () => {
  it("opens the clock dialog on Android and saves the picked time", async () => {
    Platform.OS = "android";
    setup({ lessonEnabled: true, lessonTime: 18 * 60 });
    await render(<RemindersPanel />);

    await fireEvent.press(screen.getByLabelText("Lesson reminder time, 18:00"));

    const options = jest.mocked(DateTimePickerAndroid.open).mock.calls[0][0];
    expect(options).toMatchObject({ mode: "time", is24Hour: true });
    expect(options.value.getHours()).toBe(18);
    options.onChange?.({ type: "set", nativeEvent: { timestamp: 0, utcOffset: 0 } }, new Date(2026, 0, 1, 19, 30));
    expect(mockUpdate).toHaveBeenCalledWith({ lessonTime: 19 * 60 + 30 });
  });

  it("ignores a cancelled dialog", async () => {
    Platform.OS = "android";
    setup({ summaryEnabled: true });
    await render(<RemindersPanel />);

    await fireEvent.press(screen.getByLabelText("Summary time, 08:00"));
    const options = jest.mocked(DateTimePickerAndroid.open).mock.calls[0][0];
    options.onChange?.({ type: "dismissed", nativeEvent: { timestamp: 0, utcOffset: 0 } }, new Date());

    expect(mockUpdate).not.toHaveBeenCalled();
  });

  it("shows an inline wheel on iOS", async () => {
    Platform.OS = "ios";
    setup();
    await render(<RemindersPanel />);

    expect(screen.queryByTestId("inline-time-picker")).toBeNull();
    await fireEvent.press(screen.getByLabelText("Quiet until, 07:00"));

    expect(screen.getByTestId("inline-time-picker")).toBeTruthy();
    expect(DateTimePickerAndroid.open).not.toHaveBeenCalled();
  });
});

it("explains blocked notifications and links to the phone's settings", async () => {
  const openSettings = jest.spyOn(Linking, "openSettings").mockResolvedValue(undefined);
  setup({}, true);
  await render(<RemindersPanel />);

  expect(screen.getByText(/Notifications are turned off/)).toBeTruthy();
  await fireEvent.press(screen.getByText("Open phone settings"));
  expect(openSettings).toHaveBeenCalled();
});

it("shows no warning while notifications are allowed", async () => {
  setup();
  await render(<RemindersPanel />);

  expect(screen.queryByText(/Notifications are turned off/)).toBeNull();
});
