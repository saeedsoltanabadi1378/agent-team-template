// The only module that deletes from the event log (docs/platform/storage-schema.md, Retention).
// Each deletion is recorded in the log itself as a `retention.applied` event in MC's system
// scope (counts only, never paths or ids of what was removed) and marks the projections dirty,
// so the next ensureProjections() rebuilds them from what is left.
import { makeEvent } from "../events/envelope.mjs";
import { appendEvents, setMeta, SYSTEM_PROJECT, SYSTEM_SESSION } from "./events-store.mjs";

// Removes whole sessions: their events and their session rows. Runs inside the caller's
// transaction when there is one (the caller commits), else in its own BEGIN IMMEDIATE.
// `kind` and `reason` describe the deletion in the retention.applied record.
// Returns { sessions, deleted } (sessions that had events or a row; events deleted).
export function forgetSessions(db, ids = [], { kind = "sessions", reason = null, now = Date.now() } = {}) {
  const list = [...new Set(ids.filter((x) => typeof x === "string" && x))];
  const out = { sessions: 0, deleted: 0 };
  if (!list.length) return out;
  const own = !db.isTransaction;
  if (own) db.exec("BEGIN IMMEDIATE");
  try {
    const delEvents = db.prepare("DELETE FROM events WHERE session_id = ?");
    const delSession = db.prepare("DELETE FROM sessions WHERE id = ?");
    for (const id of list) {
      const n = Number(delEvents.run(id).changes);
      const m = Number(delSession.run(id).changes);
      if (n || m) out.sessions++;
      out.deleted += n;
    }
    if (out.sessions) {
      setMeta(db, "projection_dirty", 1); // project rows (counts, first/last seen) are rebuilt
      const r = appendEvents(
        db,
        makeEvent({
          type: "retention.applied",
          ts: now,
          project: SYSTEM_PROJECT,
          session: SYSTEM_SESSION,
          source: { kind: "mc", tool: "mc", ref: null },
          data: { kind, ...(reason ? { reason } : {}), sessions: out.sessions, deleted: out.deleted },
        }),
      );
      if (r.inserted !== 1) throw new Error("could not record retention.applied: " + (r.error || "not inserted"));
    }
    if (own) db.exec("COMMIT");
  } catch (e) {
    if (own && db.isTransaction) db.exec("ROLLBACK");
    throw e;
  }
  return out;
}
