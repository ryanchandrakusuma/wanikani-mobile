import { MIGRATIONS, migrate, SCHEMA_VERSION } from "../../src/db/schema";
import { createTestDb } from "../helpers/testDb";

const EXPECTED_TABLES = [
  "activity_log", "assignments", "level_progressions", "meta", "outbox", "review_statistics",
  "settings", "skipped_log", "srs_systems", "study_materials", "subjects", "sync_state",
];

describe("upgrading an existing database", () => {
  it("upgrades a v1 database to the latest version without losing data", async () => {
    const db = createTestDb();
    // Simulate a phone that installed the Step 2 app (schema v1)
    await db.execAsync(MIGRATIONS[0]);
    await db.execAsync("PRAGMA user_version = 1");
    await db.runAsync(
      "INSERT INTO subjects (id, object, level, lesson_position, data) VALUES (1, 'kanji', 1, 0, '{}')", [],
    );

    await migrate(db);

    expect(await db.getFirstAsync("SELECT COUNT(*) AS n FROM subjects", [])).toEqual({ n: 1 });
    expect(await db.getFirstAsync("SELECT COUNT(*) AS n FROM settings", [])).toEqual({ n: 0 });
  });

  it("upgrades v2 to v3, keeping outbox rows and adding assignment_id", async () => {
    const db = createTestDb();
    await db.execAsync(MIGRATIONS[0]);
    await db.execAsync(MIGRATIONS[1]);
    await db.execAsync("PRAGMA user_version = 2");
    await db.runAsync("INSERT INTO outbox (kind, payload, created_at) VALUES ('review', '{}', 'now')", []);

    await migrate(db);

    expect(await db.getAllAsync("SELECT kind, assignment_id FROM outbox", [])).toEqual([
      { kind: "review", assignment_id: null },
    ]);
  });

  it("upgrades v3 to v4, keeping the outbox and adding an empty skipped log", async () => {
    const db = createTestDb();
    for (const sql of MIGRATIONS.slice(0, 3)) await db.execAsync(sql);
    await db.execAsync("PRAGMA user_version = 3");
    await db.runAsync("INSERT INTO outbox (kind, payload, created_at, assignment_id) VALUES ('review', '{}', 'now', 7)", []);

    await migrate(db);

    expect(await db.getFirstAsync("SELECT COUNT(*) AS n FROM outbox", [])).toEqual({ n: 1 });
    expect(await db.getFirstAsync("SELECT COUNT(*) AS n FROM skipped_log", [])).toEqual({ n: 0 });
  });
});

async function tableNames(db: ReturnType<typeof createTestDb>) {
  const rows = await db.getAllAsync<{ name: string }>(
    "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name", [],
  );
  return rows.map((r) => r.name);
}

async function userVersion(db: ReturnType<typeof createTestDb>) {
  return (await db.getFirstAsync<{ user_version: number }>("PRAGMA user_version", []))!.user_version;
}

describe("migrate", () => {
  it("creates every table on a fresh database", async () => {
    const db = createTestDb();

    await migrate(db);

    expect(await tableNames(db)).toEqual(EXPECTED_TABLES);
    expect(await userVersion(db)).toBe(SCHEMA_VERSION);
  });

  it("is safe to run again and keeps existing data", async () => {
    const db = createTestDb();
    await migrate(db);
    await db.runAsync("INSERT INTO meta (key, value) VALUES ('k', 'v')", []);

    await migrate(db);

    expect(await db.getFirstAsync("SELECT value FROM meta WHERE key = 'k'", [])).toEqual({ value: "v" });
    expect(await userVersion(db)).toBe(SCHEMA_VERSION);
  });

  it("refuses to open a database from a newer app version", async () => {
    const db = createTestDb();
    await db.execAsync(`PRAGMA user_version = ${SCHEMA_VERSION + 1}`);

    await expect(migrate(db)).rejects.toThrow(/newer/);
  });

  it("only allows known activity kinds", async () => {
    const db = createTestDb();
    await migrate(db);

    await expect(
      db.runAsync("INSERT INTO activity_log (id, kind, subject_id, created_at) VALUES ('a', 'bogus', 1, 'now')", []),
    ).rejects.toThrow(/CHECK constraint/);
  });
});
