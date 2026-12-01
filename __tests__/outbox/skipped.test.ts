import { upsert } from "../../src/db/repository";
import { dismissSkipped, getSkippedItems, recordSkipped } from "../../src/outbox/skipped";
import { assignment, subject } from "../helpers/fixtures";
import { createMigratedTestDb } from "../helpers/testDb";

type TestDb = Awaited<ReturnType<typeof createMigratedTestDb>>;

async function skip(db: TestDb, assignmentId: number) {
  await recordSkipped(db, {
    kind: "review", assignmentId, reason: "refused", error: "Not available", createdAt: "2026-03-01T10:00:00.000Z",
    now: new Date("2026-03-01T11:00:00.000Z"),
  });
}

it("shows the item's characters, oldest first", async () => {
  const db = await createMigratedTestDb();
  await upsert.subjects(db, [subject(1, { characters: "大" }), subject(2, { characters: "口" })]);
  await upsert.assignments(db, [assignment(1), assignment(2)]);
  await skip(db, 2);
  await skip(db, 1);

  expect((await getSkippedItems(db)).map((i) => i.label)).toEqual(["口", "大"]);
});

it("falls back to the item's name for image-only radicals, and '?' when the item is unknown", async () => {
  const db = await createMigratedTestDb();
  await upsert.subjects(db, [subject(1, { characters: null, slug: "gun" })]);
  await upsert.assignments(db, [assignment(1)]);
  await skip(db, 1);
  await skip(db, 99);

  expect((await getSkippedItems(db)).map((i) => i.label)).toEqual(["gun", "?"]);
});

it("hides dismissed items but keeps them in the log, and shows new ones", async () => {
  const db = await createMigratedTestDb();
  await skip(db, 1);

  await dismissSkipped(db);
  expect(await getSkippedItems(db)).toEqual([]);
  expect(await db.getFirstAsync("SELECT COUNT(*) AS n FROM skipped_log", [])).toEqual({ n: 1 });

  await skip(db, 2);
  expect(await getSkippedItems(db)).toHaveLength(1);
});
