import type { Db } from "../db/types";
import type { SubjectObject } from "../subjects/model";

export type SkipReason = "refused" | "gave_up";

export interface SkippedItem {
  id: number;
  kind: "start_assignment" | "review";
  reason: SkipReason;
  /** What to show: the item's characters, or its name for image-only radicals. */
  label: string;
  /** Item type, for its colour; null if the item isn't stored locally. */
  object: SubjectObject | null;
}

/** Remembers a result that will never reach WaniKani, so Home can tell the user. */
export async function recordSkipped(db: Db, item: {
  kind: "start_assignment" | "review";
  assignmentId: number;
  reason: SkipReason;
  error: string;
  createdAt: string;
  now?: Date;
}): Promise<void> {
  await db.runAsync(
    `INSERT INTO skipped_log (kind, assignment_id, reason, error, created_at, skipped_at)
     VALUES (?, ?, ?, ?, ?, ?)`,
    [item.kind, item.assignmentId, item.reason, item.error, item.createdAt, (item.now ?? new Date()).toISOString()],
  );
}

/** Skipped items the user hasn't dismissed yet, oldest first. */
export async function getSkippedItems(db: Db): Promise<SkippedItem[]> {
  const rows = await db.getAllAsync<{
    id: number; kind: SkippedItem["kind"]; reason: SkipReason;
    characters: string | null; slug: string | null; object: SubjectObject | null;
  }>(
    `SELECT k.id, k.kind, k.reason, s.characters, json_extract(s.data, '$.slug') AS slug, s.object
       FROM skipped_log k
       LEFT JOIN assignments a ON a.id = k.assignment_id
       LEFT JOIN subjects s ON s.id = a.subject_id
      WHERE k.dismissed = 0
      ORDER BY k.id`,
    [],
  );
  return rows.map((r) => ({
    id: r.id, kind: r.kind, reason: r.reason, object: r.object,
    label: r.characters ?? r.slug ?? "?",
  }));
}

/** Hides every skipped item currently shown (the ✕ on the Home notice). */
export async function dismissSkipped(db: Db): Promise<void> {
  await db.runAsync("UPDATE skipped_log SET dismissed = 1 WHERE dismissed = 0", []);
}
