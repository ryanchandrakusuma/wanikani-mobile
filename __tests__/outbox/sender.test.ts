import { createReview, getAssignment, startAssignment, WKApiError } from "../../src/api/client";
import { completeLessons, getLessonQueue } from "../../src/db/lessons";
import { completeReview, getReviewQueue } from "../../src/db/reviews";
import { getUpdatedAfter, saveSyncState, upsert } from "../../src/db/repository";
import { flushOutbox, MAX_SERVER_ATTEMPTS } from "../../src/outbox/sender";
import { getSkippedItems } from "../../src/outbox/skipped";
import { assignment, subject } from "../helpers/fixtures";
import { createMigratedTestDb } from "../helpers/testDb";

jest.mock("../../src/api/client", () => ({
  ...jest.requireActual("../../src/api/client"),
  startAssignment: jest.fn(),
  getAssignment: jest.fn(),
  createReview: jest.fn(),
}));

const mockStart = jest.mocked(startAssignment);
const mockGet = jest.mocked(getAssignment);
const mockReview = jest.mocked(createReview);
type TestDb = Awaited<ReturnType<typeof createMigratedTestDb>>;

const NOW = new Date("2026-03-01T10:00:00.000Z");
const SERVER_TIME = "2026-03-01T10:00:01.000000Z";
let n = 0;

/** Adds lesson items and finishes them locally, filling the outbox. */
async function finishLessons(db: TestDb, ids: number[]) {
  for (const id of ids) {
    await upsert.subjects(db, [subject(id, { lesson_position: id })]);
    await upsert.assignments(db, [assignment(id, {
      srs_stage: 0, started_at: null, available_at: null, unlocked_at: "2026-02-01T00:00:00.000000Z",
    })]);
  }
  await completeLessons(db, await getLessonQueue(db, 99), NOW, () => `id-${++n}`);
}

const serverVersion = (id: number, stage = 1) =>
  assignment(id, { srs_stage: stage, started_at: SERVER_TIME, available_at: "2026-03-01T14:00:01.000000Z" }, SERVER_TIME);

const outboxCount = async (db: TestDb) => (await db.getFirstAsync<{ n: number }>("SELECT COUNT(*) AS n FROM outbox", []))!.n;

beforeEach(() => {
  mockStart.mockReset();
  mockGet.mockReset();
  mockReview.mockReset();
});

it("sends finished lessons and stores WaniKani's response", async () => {
  const db = await createMigratedTestDb();
  await finishLessons(db, [1, 2]);
  mockStart.mockImplementation(async (_t, id) => serverVersion(id));

  expect(await flushOutbox(db, "tok")).toEqual({ sent: 2, dropped: 0, pending: 0 });

  expect(mockStart).toHaveBeenNthCalledWith(1, "tok", 1, NOW.toISOString());
  expect(mockStart).toHaveBeenNthCalledWith(2, "tok", 2, NOW.toISOString());
  expect(await db.getFirstAsync("SELECT started_at FROM assignments WHERE id = 1", [])).toEqual({ started_at: SERVER_TIME });
});

it("keeps everything queued when offline, and stops trying after the first failure", async () => {
  const db = await createMigratedTestDb();
  await finishLessons(db, [1, 2]);
  mockStart.mockRejectedValue(new WKApiError("No connection", "network"));

  expect(await flushOutbox(db, "tok")).toEqual({ sent: 0, dropped: 0, pending: 2 });

  expect(mockStart).toHaveBeenCalledTimes(1);
  expect(await db.getFirstAsync("SELECT attempts, last_error FROM outbox ORDER BY id LIMIT 1", []))
    .toEqual({ attempts: 0, last_error: "No connection" }); // being offline doesn't count
  // local progress is kept
  expect(await db.getFirstAsync("SELECT srs_stage FROM assignments WHERE id = 1", [])).toEqual({ srs_stage: 1 });
});

it("sends what's left on the next try", async () => {
  const db = await createMigratedTestDb();
  await finishLessons(db, [1, 2]);
  mockStart
    .mockImplementationOnce(async (_t, id) => serverVersion(id))
    .mockRejectedValueOnce(new WKApiError("Server error", "server", 503));
  expect(await flushOutbox(db, "tok")).toEqual({ sent: 1, dropped: 0, pending: 1 });

  mockStart.mockImplementation(async (_t, id) => serverVersion(id));
  expect(await flushOutbox(db, "tok")).toEqual({ sent: 1, dropped: 0, pending: 0 });
  expect(mockStart).toHaveBeenLastCalledWith("tok", 2, NOW.toISOString());
});

it("drops a lesson WaniKani refuses and takes the server's version", async () => {
  const db = await createMigratedTestDb();
  await finishLessons(db, [1]);
  mockStart.mockRejectedValue(new WKApiError("Already started", "client", 422));
  mockGet.mockResolvedValue(serverVersion(1, 2)); // done on the website meanwhile

  expect(await flushOutbox(db, "tok")).toEqual({ sent: 0, dropped: 1, pending: 0 });

  expect(await db.getFirstAsync("SELECT srs_stage FROM assignments WHERE id = 1", [])).toEqual({ srs_stage: 2 });
});

it("forces a full assignment re-download if the refused item can't be refreshed", async () => {
  const db = await createMigratedTestDb();
  await finishLessons(db, [1]);
  await saveSyncState(db, "assignments", "2026-02-20T00:00:00.000000Z", NOW.toISOString());
  mockStart.mockRejectedValue(new WKApiError("Already started", "client", 422));
  mockGet.mockRejectedValue(new WKApiError("No connection", "network"));

  await flushOutbox(db, "tok");

  expect(await getUpdatedAfter(db, "assignments")).toBeNull();
  expect(await outboxCount(db)).toBe(0);
});

it("throws when the token is rejected, keeping the queue", async () => {
  const db = await createMigratedTestDb();
  await finishLessons(db, [1]);
  mockStart.mockRejectedValue(new WKApiError("Bad token", "unauthorized", 401));

  await expect(flushOutbox(db, "tok")).rejects.toMatchObject({ kind: "unauthorized" });
  expect(await outboxCount(db)).toBe(1);
});

describe("reviews", () => {
  const REVIEWED = new Date("2026-03-01T10:31:00.000Z");

  /** Adds a due review item and finishes it locally with the given mistakes. */
  async function finishReview(db: TestDb, id: number, meaningIncorrect = 0) {
    await upsert.subjects(db, [subject(id)]);
    await upsert.assignments(db, [assignment(id, { srs_stage: 3, available_at: "2026-03-01T10:00:00.000000Z" })]);
    const item = (await getReviewQueue(db, REVIEWED)).find((i) => i.assignmentId === id)!;
    await completeReview(db, item, { id, meaningIncorrect, readingIncorrect: 0 }, REVIEWED, () => `id-${++n}`);
  }

  const reviewResponse = (id: number, stage: number) => ({
    object: "review", url: "", data_updated_at: SERVER_TIME,
    data: {} as never,
    resources_updated: {
      assignment: assignment(id, { srs_stage: stage, available_at: "2026-03-02T09:00:00.000000Z" }, SERVER_TIME),
      review_statistic: {
        id: 500 + id, object: "review_statistic", url: "", data_updated_at: SERVER_TIME,
        data: {
          subject_id: id, subject_type: "kanji" as const, meaning_correct: 3, meaning_incorrect: 1,
          reading_correct: 4, reading_incorrect: 0, percentage_correct: 88, hidden: false,
        },
      },
    },
  });

  it("sends a review with the time it was answered and stores WaniKani's response", async () => {
    const db = await createMigratedTestDb();
    await finishReview(db, 1, 1);
    mockReview.mockResolvedValue(reviewResponse(1, 2));

    expect(await flushOutbox(db, "tok")).toEqual({ sent: 1, dropped: 0, pending: 0 });

    expect(mockReview).toHaveBeenCalledWith("tok", {
      assignment_id: 1, incorrect_meaning_answers: 1, incorrect_reading_answers: 0, created_at: REVIEWED.toISOString(),
    });
    expect(await db.getFirstAsync("SELECT srs_stage, available_at FROM assignments WHERE id = 1", []))
      .toEqual({ srs_stage: 2, available_at: "2026-03-02T09:00:00.000000Z" });
    expect(await db.getFirstAsync("SELECT subject_id, percentage_correct FROM review_statistics", []))
      .toEqual({ subject_id: 1, percentage_correct: 88 });
  });

  it("sends a lesson before a review of the same item", async () => {
    const db = await createMigratedTestDb();
    await finishLessons(db, [1]);
    await db.runAsync(
      "INSERT INTO outbox (kind, payload, created_at, assignment_id) VALUES ('review', ?, ?, 1)",
      [JSON.stringify({ assignment_id: 1, incorrect_meaning_answers: 0, incorrect_reading_answers: 0, created_at: "x" }), "x"],
    );
    const order: string[] = [];
    mockStart.mockImplementation(async (_t, id) => { order.push("lesson"); return serverVersion(id); });
    mockReview.mockImplementation(async () => { order.push("review"); return reviewResponse(1, 2); });

    expect(await flushOutbox(db, "tok")).toEqual({ sent: 2, dropped: 0, pending: 0 });
    expect(order).toEqual(["lesson", "review"]);
  });

  it("drops a review WaniKani refuses (done on the website) and takes the server's version", async () => {
    const db = await createMigratedTestDb();
    await finishReview(db, 1);
    mockReview.mockRejectedValue(new WKApiError("Not available", "client", 422));
    mockGet.mockResolvedValue(assignment(1, { srs_stage: 5 }, SERVER_TIME));

    expect(await flushOutbox(db, "tok")).toEqual({ sent: 0, dropped: 1, pending: 0 });
    expect(await db.getFirstAsync("SELECT srs_stage FROM assignments WHERE id = 1", [])).toEqual({ srs_stage: 5 });
  });

  it("keeps reviews queued when offline", async () => {
    const db = await createMigratedTestDb();
    await finishReview(db, 1);
    mockReview.mockRejectedValue(new WKApiError("No connection", "network"));

    expect(await flushOutbox(db, "tok")).toEqual({ sent: 0, dropped: 0, pending: 1 });
    expect(await db.getFirstAsync("SELECT srs_stage FROM assignments WHERE id = 1", [])).toEqual({ srs_stage: 4 });
  });
});

describe("skipped items", () => {
  const skippedRows = (db: TestDb) =>
    db.getAllAsync("SELECT kind, assignment_id, reason, error, created_at FROM skipped_log", []);

  it("logs a refused lesson as skipped", async () => {
    const db = await createMigratedTestDb();
    await finishLessons(db, [1]);
    mockStart.mockRejectedValue(new WKApiError("Already started", "client", 422));
    mockGet.mockResolvedValue(serverVersion(1, 2));

    await flushOutbox(db, "tok");

    expect(await skippedRows(db)).toEqual([{
      kind: "start_assignment", assignment_id: 1, reason: "refused", error: "Already started", created_at: NOW.toISOString(),
    }]);
    expect(await getSkippedItems(db)).toEqual([
      { id: 1, kind: "start_assignment", reason: "refused", label: "一", object: "kanji" },
    ]);
  });

  it("counts server errors and gives up after the limit, then sends the rest", async () => {
    const db = await createMigratedTestDb();
    await finishLessons(db, [1, 2]);
    await db.runAsync("UPDATE outbox SET attempts = ? WHERE assignment_id = 1", [MAX_SERVER_ATTEMPTS - 2]);
    mockStart.mockImplementation(async (_t, id) => {
      if (id === 1) throw new WKApiError("Server error", "server", 500);
      return serverVersion(id);
    });
    mockGet.mockResolvedValue(serverVersion(1, 0));

    // one below the limit: still queued, nothing behind it is sent
    expect(await flushOutbox(db, "tok")).toEqual({ sent: 0, dropped: 0, pending: 2 });
    expect(await db.getFirstAsync("SELECT attempts FROM outbox WHERE assignment_id = 1", []))
      .toEqual({ attempts: MAX_SERVER_ATTEMPTS - 1 });

    // reaching the limit: given up and logged, the next item goes through
    expect(await flushOutbox(db, "tok")).toEqual({ sent: 1, dropped: 1, pending: 0 });
    expect(await skippedRows(db)).toMatchObject([{ assignment_id: 1, reason: "gave_up", error: "Server error" }]);
  });

  it("never gives up because of being offline or rate limited", async () => {
    const db = await createMigratedTestDb();
    await finishLessons(db, [1]);
    await db.runAsync("UPDATE outbox SET attempts = ?", [MAX_SERVER_ATTEMPTS - 1]);

    mockStart.mockRejectedValueOnce(new WKApiError("No connection", "network"));
    expect(await flushOutbox(db, "tok")).toEqual({ sent: 0, dropped: 0, pending: 1 });
    mockStart.mockRejectedValueOnce(new WKApiError("Slow down", "rate_limited", 429));
    expect(await flushOutbox(db, "tok")).toEqual({ sent: 0, dropped: 0, pending: 1 });

    expect(await db.getFirstAsync("SELECT attempts FROM outbox", [])).toEqual({ attempts: MAX_SERVER_ATTEMPTS - 1 });
    expect(await skippedRows(db)).toEqual([]);
  });
});

it("does nothing with an empty outbox", async () => {
  const db = await createMigratedTestDb();

  expect(await flushOutbox(db, "tok")).toEqual({ sent: 0, dropped: 0, pending: 0 });
});
