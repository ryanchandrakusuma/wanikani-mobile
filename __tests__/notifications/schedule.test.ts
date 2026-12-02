import type { ForecastHour } from "../../src/db/queries";
import { DEFAULT_REMINDER_SETTINGS, type ReminderSettings } from "../../src/db/settings";
import {
  isQuiet, MAX_SCHEDULED, planNotifications, type ScheduleInput,
} from "../../src/notifications/schedule";

// All times are local: 2 Dec 2026 at 10:30.
const NOW = new Date(2026, 11, 2, 10, 30);
const at = (day: number, hour: number, minute = 0) => new Date(2026, 11, 2 + day, hour, minute);

/** Builds forecast hours from [day, hour, count] tuples, starting from `reviewsNow` waiting. */
function forecast(reviewsNow: number, hours: [number, number, number][]): ForecastHour[] {
  let running = reviewsNow;
  return hours.map(([day, hour, count]) => {
    running += count;
    return { hourStart: at(day, hour), count, cumulative: running };
  });
}

const NO_QUIET: Partial<ReminderSettings> = { quietEnabled: false };

function input(over: Partial<ScheduleInput> = {}, settings: Partial<ReminderSettings> = {}): ScheduleInput {
  return {
    now: NOW,
    settings: { ...DEFAULT_REMINDER_SETTINGS, ...settings },
    reviewsNow: 0,
    forecast: [],
    lessonsAvailable: 0,
    lessonsStartedToday: 0,
    dailyLessonLimit: 15,
    ...over,
  };
}

const summary = (list: ReturnType<typeof planNotifications>) =>
  list.map((n) => [n.at.getTime(), n.title, n.body]);

describe("review reminders", () => {
  it("sends one reminder per hour with new reviews, counting everything waiting", () => {
    const plan = planNotifications(input({ reviewsNow: 3, forecast: forecast(3, [[0, 12, 4], [0, 15, 1]]) }, NO_QUIET));

    expect(summary(plan)).toEqual([
      [at(0, 12).getTime(), "Reviews ready", "7 reviews waiting"],
      [at(0, 15).getTime(), "Reviews ready", "8 reviews waiting"],
    ]);
  });

  it("uses the singular for one review", () => {
    const plan = planNotifications(input({ forecast: forecast(0, [[0, 12, 1]]) }, NO_QUIET));

    expect(plan[0].body).toBe("1 review waiting");
  });

  it("waits until the pile reaches the minimum", () => {
    const plan = planNotifications(
      input({ forecast: forecast(0, [[0, 11, 4], [0, 12, 4], [0, 13, 4]]) }, { ...NO_QUIET, minPile: 10 }),
    );

    expect(summary(plan)).toEqual([[at(0, 13).getTime(), "Reviews ready", "12 reviews waiting"]]);
  });

  it("skips hours that are already past", () => {
    const plan = planNotifications(input({ forecast: forecast(0, [[0, 10, 2], [0, 11, 1]]) }, NO_QUIET));

    expect(plan.map((n) => n.at)).toEqual([at(0, 11)]);
  });

  it("sends nothing when turned off", () => {
    const plan = planNotifications(input({ forecast: forecast(0, [[0, 12, 4]]) }, { reviewsEnabled: false }));

    expect(plan).toEqual([]);
  });

  it("rolls overnight hours into one reminder when quiet hours end", () => {
    // Default quiet hours 22:00-07:00.
    const plan = planNotifications(
      input({ forecast: forecast(0, [[0, 21, 1], [0, 23, 2], [1, 3, 3], [1, 7, 1], [1, 9, 1]]) }),
    );

    expect(summary(plan)).toEqual([
      [at(0, 21).getTime(), "Reviews ready", "1 review waiting"],
      [at(1, 7).getTime(), "Reviews ready", "7 reviews waiting"],
      [at(1, 9).getTime(), "Reviews ready", "8 reviews waiting"],
    ]);
  });

  it("caps the number of scheduled reminders", () => {
    const hours: [number, number, number][] = [];
    for (let day = 0; day < 7; day++) for (let hour = 0; hour < 24; hour++) hours.push([day, hour, 1]);

    const plan = planNotifications(input({ forecast: forecast(0, hours) }, NO_QUIET));

    expect(plan).toHaveLength(MAX_SCHEDULED);
    expect(plan[0].at).toEqual(at(0, 11));
  });
});

describe("quiet hours", () => {
  const s = (over: Partial<ReminderSettings>) => ({ ...DEFAULT_REMINDER_SETTINGS, ...over });

  it.each([
    [at(0, 22), true],
    [at(0, 23, 59), true],
    [at(1, 6, 59), true],
    [at(1, 7), false],
    [at(0, 21, 59), false],
  ])("treats %p as quiet: %p (range wrapping midnight)", (time, quiet) => {
    expect(isQuiet(time, s({}))).toBe(quiet);
  });

  it("handles a range inside one day", () => {
    const daytime = s({ quietStart: 13 * 60, quietEnd: 14 * 60 });
    expect(isQuiet(at(0, 13, 30), daytime)).toBe(true);
    expect(isQuiet(at(0, 14), daytime)).toBe(false);
  });

  it("is never quiet when off or when start equals end", () => {
    expect(isQuiet(at(0, 23), s({ quietEnabled: false }))).toBe(false);
    expect(isQuiet(at(0, 23), s({ quietStart: 600, quietEnd: 600 }))).toBe(false);
  });
});

describe("daily lesson reminder", () => {
  const on = { lessonEnabled: true, lessonTime: 18 * 60 };

  it("reminds today with lessons left under the limit, then every day for a week", () => {
    const plan = planNotifications(input({ lessonsAvailable: 40, lessonsStartedToday: 10 }, on));

    expect(plan).toHaveLength(7);
    expect(summary(plan.slice(0, 2))).toEqual([
      [at(0, 18).getTime(), "Lesson time", "5 lessons left for today"],
      [at(1, 18).getTime(), "Lesson time", "15 lessons left for today"],
    ]);
  });

  it("skips today when the limit is already reached", () => {
    const plan = planNotifications(input({ lessonsAvailable: 40, lessonsStartedToday: 15 }, on));

    expect(plan[0].at).toEqual(at(1, 18));
  });

  it("starts tomorrow when today's time has passed", () => {
    const plan = planNotifications(input({ lessonsAvailable: 3 }, { ...on, lessonTime: 9 * 60 }));

    expect(plan[0].at).toEqual(at(1, 9));
    expect(plan[0].body).toBe("3 lessons left for today");
    expect(plan).toHaveLength(7);
  });

  it("sends nothing without lessons or when turned off", () => {
    expect(planNotifications(input({ lessonsAvailable: 0 }, on))).toEqual([]);
    expect(planNotifications(input({ lessonsAvailable: 10 }, { lessonEnabled: false }))).toEqual([]);
  });

  it("fires at the chosen time even inside quiet hours", () => {
    const plan = planNotifications(input({ lessonsAvailable: 5 }, { lessonEnabled: true, lessonTime: 23 * 60 }));

    expect(plan[0].at).toEqual(at(0, 23));
  });
});

describe("daily review summary", () => {
  const on = { summaryEnabled: true, summaryTime: 8 * 60, reviewsEnabled: false };

  it("reports everything waiting at that time", () => {
    const plan = planNotifications(
      input({ reviewsNow: 5, forecast: forecast(5, [[0, 20, 3], [1, 2, 4], [1, 9, 10]]) }, on),
    );

    expect(summary(plan.slice(0, 2))).toEqual([
      [at(1, 8).getTime(), "Daily review summary", "12 reviews waiting"],
      [at(2, 8).getTime(), "Daily review summary", "22 reviews waiting"],
    ]);
    expect(plan).toHaveLength(7);
  });

  it("skips days with nothing waiting", () => {
    const plan = planNotifications(input({ forecast: forecast(0, [[2, 5, 1]]) }, on));

    expect(plan[0].at).toEqual(at(2, 8));
  });
});

it("orders all reminder types by time", () => {
  const plan = planNotifications(input(
    { reviewsNow: 1, forecast: forecast(1, [[0, 19, 2]]), lessonsAvailable: 5 },
    { lessonEnabled: true, summaryEnabled: true, quietEnabled: false },
  ));

  expect(plan.slice(0, 3).map((n) => n.title)).toEqual(["Lesson time", "Reviews ready", "Daily review summary"]);
});
