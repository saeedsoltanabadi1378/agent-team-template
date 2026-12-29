// Worker thread: reads and maps changed sessions for the event log (see watch.mjs).
// It never opens the database; the server appends what it posts back.
import { parentPort } from "node:worker_threads";
import { snapshot } from "../sources.mjs";
import { selectDue, collectBatches } from "./ingest.mjs";

const memo = new Map(); // session key -> stamp of its last mapped read (see collectBatches)

parentPort.on("message", ({ id, home, watermark = 0, now, days, activeMs, limit, projects = [], forget = [] } = {}) => {
  // Sessions the server failed to store must be sent again in full, not as "unchanged".
  for (const k of forget) memo.delete(k);
  try {
    const { catalog = [] } = snapshot(home, "") || {};
    const due = selectDue(catalog, { watermark, now: now ?? Date.now(), days, activeMs, limit });
    parentPort.postMessage({ id, batches: collectBatches(home, due, { snap: snapshot, projects, memo }) });
  } catch (e) {
    parentPort.postMessage({ id, error: String(e?.message || e) });
  }
});
