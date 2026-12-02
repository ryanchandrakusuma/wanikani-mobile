import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { AppState } from "react-native";
import { WKApiError } from "../api/client";
import { useAuth } from "./AuthContext";
import { getDatabase } from "../db/database";
import {
  claimForUser, countPendingOutbox, getLastFullSync, getStoredCounts, type StoredCounts,
} from "../db/repository";
import type { Db } from "../db/types";
import { rescheduleReminders } from "../notifications/reschedule";
import { flushOutbox } from "../outbox/sender";
import { dismissSkipped as dismissSkippedRows, getSkippedItems, type SkippedItem } from "../outbox/skipped";
import { prefetchRadicalImages } from "../subjects/radicalImages";
import { SYNC_RESOURCE_NAMES, syncAll, type SyncProgress } from "../sync/syncEngine";

/** Coming back to the app re-syncs at most this often. */
export const FOREGROUND_SYNC_INTERVAL_MS = 60_000;

/**
 * While results are waiting to be sent and the app is open, sync again after
 * these delays (1, 2, 4, 8, then every 10 minutes). Any other sync — pull to
 * refresh, finishing a session, reopening the app — starts again from 1 minute.
 */
export const RETRY_DELAYS_MS = [60_000, 120_000, 240_000, 480_000, 600_000];

export type SyncPhase = "idle" | "syncing" | "error";

interface SyncState {
  phase: SyncPhase;
  progress: SyncProgress | null;
  /** When every endpoint last finished syncing (null = never). */
  lastSyncedAt: string | null;
  error: string | null;
  counts: StoredCounts | null;
  /** Starts a sync, or joins the one already running. */
  sync: () => Promise<void>;
  pendingOutboxCount: () => Promise<number>;
  /** Results waiting to be sent to WaniKani, as of the last sync or local change. */
  pendingCount: number;
  /** Results WaniKani will never get (done elsewhere, or kept failing) that the user hasn't dismissed. */
  skipped: SkippedItem[];
  dismissSkipped: () => Promise<void>;
}

const SyncContext = createContext<SyncState | null>(null);

export function SyncProvider({ children }: { children: ReactNode }) {
  const { token, user, signOut } = useAuth();
  const userId = user?.id ?? null;

  const [db, setDb] = useState<Db | null>(null);
  const [phase, setPhase] = useState<SyncPhase>("idle");
  const [progress, setProgress] = useState<SyncProgress | null>(null);
  const [lastSyncedAt, setLastSyncedAt] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [counts, setCounts] = useState<StoredCounts | null>(null);
  const [pendingCount, setPendingCount] = useState(0);
  const [skipped, setSkipped] = useState<SkippedItem[]>([]);
  const [appActive, setAppActive] = useState(true);
  /** Bumped when a sync finishes, so the retry timer re-arms even if nothing else visibly changed. */
  const [finishedSyncs, setFinishedSyncs] = useState(0);

  const inFlight = useRef<Promise<void> | null>(null);
  const lastAttemptAt = useRef(0);
  const retryStep = useRef(0);

  const refreshLocal = useCallback(async (database: Db) => {
    setCounts(await getStoredCounts(database));
    setLastSyncedAt(await getLastFullSync(database, SYNC_RESOURCE_NAMES));
    setPendingCount(await countPendingOutbox(database));
    setSkipped(await getSkippedItems(database));
  }, []);

  // Open the database once and show what's already stored (works offline).
  useEffect(() => {
    let cancelled = false;
    getDatabase()
      .then(async (database) => {
        if (cancelled) return;
        setDb(database);
        await refreshLocal(database);
      })
      .catch(() => {
        if (!cancelled) {
          setPhase("error");
          setError("Couldn't open the local database.");
        }
      });
    return () => { cancelled = true; };
  }, [refreshLocal]);

  const runSync = useCallback((): Promise<void> => {
    if (inFlight.current) return inFlight.current;
    if (!db || !token || !userId) return Promise.resolve();

    lastAttemptAt.current = Date.now();
    const run = (async () => {
      setPhase("syncing");
      setError(null);
      try {
        // Different account than last time → wipe before downloading.
        await claimForUser(db, userId);
        // Send finished lessons and reviews first, so the download below brings back WaniKani's view of them.
        const sent = await flushOutbox(db, token);
        if (sent.sent > 0) retryStep.current = 0; // the connection works again
        await syncAll(db, token, { onProgress: setProgress });
        setPhase("idle");
        void prefetchRadicalImages(db); // in the background; never fails the sync
      } catch (e) {
        setPhase("error");
        setError(e instanceof WKApiError ? e.message : "Sync failed. Pull down to try again.");
        if (e instanceof WKApiError && e.kind === "unauthorized") await signOut();
      } finally {
        setProgress(null);
        await refreshLocal(db).catch(() => {});
        // Reminders follow the local data, so they stay right even when offline.
        void rescheduleReminders(db).catch(() => {});
        inFlight.current = null;
        setFinishedSyncs((n) => n + 1);
      }
    })();
    inFlight.current = run;
    return run;
  }, [db, token, userId, signOut, refreshLocal]);

  /** Starts a sync (or joins the running one) and resets the retry back-off. */
  const sync = useCallback((): Promise<void> => {
    retryStep.current = 0;
    return runSync();
  }, [runSync]);

  // Sync as soon as we know who is signed in (app start or fresh sign-in).
  useEffect(() => {
    if (db && token && userId) void sync();
  }, [db, token, userId, sync]);

  // Sync again when the app returns to the foreground.
  useEffect(() => {
    const sub = AppState.addEventListener("change", (state) => {
      if (state === "active") setAppActive(true);
      if (state === "background") setAppActive(false);
      if (state === "active" && Date.now() - lastAttemptAt.current >= FOREGROUND_SYNC_INTERVAL_MS) {
        void sync();
      }
    });
    return () => sub.remove();
  }, [sync]);

  // Results still waiting after a sync (usually: offline) → try again later,
  // waiting longer each time. Paused while the app is in the background.
  // Re-armed after every finished sync.
  useEffect(() => {
    if (pendingCount === 0) {
      retryStep.current = 0;
      return;
    }
    if (!appActive || phase === "syncing" || !token || !userId) return;
    const delay = RETRY_DELAYS_MS[Math.min(retryStep.current, RETRY_DELAYS_MS.length - 1)];
    const timer = setTimeout(() => {
      retryStep.current++;
      void runSync();
    }, delay);
    return () => clearTimeout(timer);
  }, [pendingCount, appActive, phase, finishedSyncs, token, userId, runSync]);

  const pendingOutboxCount = useCallback(
    async () => (db ? countPendingOutbox(db) : 0),
    [db],
  );

  const dismissSkipped = useCallback(async () => {
    if (!db) return;
    await dismissSkippedRows(db);
    setSkipped(await getSkippedItems(db));
  }, [db]);

  const value = useMemo(
    () => ({
      phase, progress, lastSyncedAt, error, counts, sync, pendingOutboxCount, pendingCount, skipped, dismissSkipped,
    }),
    [phase, progress, lastSyncedAt, error, counts, sync, pendingOutboxCount, pendingCount, skipped, dismissSkipped],
  );

  return <SyncContext.Provider value={value}>{children}</SyncContext.Provider>;
}

export function useSync() {
  const ctx = useContext(SyncContext);
  if (!ctx) throw new Error("useSync must be used inside SyncProvider");
  return ctx;
}
