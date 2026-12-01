import { createReview, getAssignment, startAssignment, WKApiError, type ReviewPayload } from "../api/client";
import type { WKAssignment, WKCollectionItem, WKReviewStatistic } from "../api/types";
import { upsert } from "../db/repository";
import type { Db } from "../db/types";
import { recordSkipped } from "./skipped";

/** A result that gets this many server errors in a row is given up on, so it stops blocking the rest. */
export const MAX_SERVER_ATTEMPTS = 10;

export interface FlushResult {
  /** Accepted by WaniKani. */
  sent: number;
  /**
   * Will never be sent: refused by WaniKani (e.g. already done on the website)
   * or given up after repeated server errors. Logged in skipped_log; the
   * server's version of the item is kept.
   */
  dropped: number;
  /** Still waiting (offline, or not handled yet). */
  pending: number;
}

interface OutboxRow {
  id: number;
  kind: "start_assignment" | "review";
  payload: string;
  created_at: string;
  attempts: number;
}

async function countPending(db: Db) {
  return (await db.getFirstAsync<{ n: number }>("SELECT COUNT(*) AS n FROM outbox", []))?.n ?? 0;
}

/**
 * Sends queued results to WaniKani, oldest first.
 * - success → remove from the outbox and store the server's updated assignment
 *   (and, for reviews, the updated review statistics)
 * - refused (4xx) → remove, log it as skipped, and take the server's version of that assignment
 * - server error (5xx) → stop and count the attempt; after MAX_SERVER_ATTEMPTS it is
 *   given up like a refusal, so one broken item can't block the queue forever
 * - offline / rate limited → stop without counting; everything stays queued for the next sync
 * - token rejected (401) → thrown, so the caller can sign out
 */
export async function flushOutbox(db: Db, token: string): Promise<FlushResult> {
  const rows = await db.getAllAsync<OutboxRow>("SELECT id, kind, payload, created_at, attempts FROM outbox ORDER BY id", []);
  let sent = 0;
  let dropped = 0;

  for (const row of rows) {
    const assignmentId = (JSON.parse(row.payload) as { assignment_id: number }).assignment_id;

    try {
      const { assignment, reviewStatistic } = await send(token, row);
      await db.withTransactionAsync(async () => {
        await db.runAsync("DELETE FROM outbox WHERE id = ?", [row.id]);
        await upsert.assignments(db, [assignment]);
        if (reviewStatistic) await upsert.review_statistics(db, [reviewStatistic]);
      });
      sent++;
    } catch (e) {
      if (!(e instanceof WKApiError) || e.kind === "unauthorized") throw e;

      const gaveUp = e.kind === "server" && row.attempts + 1 >= MAX_SERVER_ATTEMPTS;
      if (e.kind === "client" || gaveUp) {
        await db.withTransactionAsync(async () => {
          await db.runAsync("DELETE FROM outbox WHERE id = ?", [row.id]);
          await recordSkipped(db, {
            kind: row.kind, assignmentId, reason: gaveUp ? "gave_up" : "refused",
            error: e.message, createdAt: row.created_at,
          });
        });
        dropped++;
        await refreshAssignment(db, token, assignmentId);
        continue;
      }

      // Keep it and try again later. Only server errors count towards giving up:
      // being offline or rate limited says nothing about this particular item.
      await db.runAsync(
        "UPDATE outbox SET attempts = attempts + ?, last_error = ? WHERE id = ?",
        [e.kind === "server" ? 1 : 0, e.message, row.id],
      );
      break;
    }
  }

  return { sent, dropped, pending: await countPending(db) };
}

/** Sends one outbox row; returns the records WaniKani updated. */
async function send(token: string, row: OutboxRow): Promise<{
  assignment: WKCollectionItem<WKAssignment>;
  reviewStatistic?: WKCollectionItem<WKReviewStatistic>;
}> {
  if (row.kind === "start_assignment") {
    const { assignment_id: id, started_at: startedAt } = JSON.parse(row.payload) as {
      assignment_id: number; started_at: string;
    };
    return { assignment: await startAssignment(token, id, startedAt) };
  }
  const updated = (await createReview(token, JSON.parse(row.payload) as ReviewPayload)).resources_updated;
  return { assignment: updated.assignment, reviewStatistic: updated.review_statistic };
}

/**
 * Replaces the local copy of one assignment with WaniKani's. If that fails,
 * the next sync re-downloads all assignments so the phone can't stay wrong.
 */
async function refreshAssignment(db: Db, token: string, assignmentId: number) {
  try {
    await upsert.assignments(db, [await getAssignment(token, assignmentId)]);
  } catch {
    await db.runAsync("UPDATE sync_state SET updated_after = NULL WHERE resource = 'assignments'", []);
  }
}
