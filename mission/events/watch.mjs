// Near-real-time ingest (Phase 1.2): watch the folders agent tools write to, and read the
// changed sessions in a worker thread so log parsing never blocks the server's event loop.
// Only the worker reads logs; only the server's writer connection appends (single writer).
import fs from "node:fs";
import { join } from "node:path";
import { Worker } from "node:worker_threads";

// [name, folder, file filter]: no filter = watch the folder tree; a filter = one database file.
export function sourceDirs(home, env = process.env) {
  return [
    ["claude", join(env.CLAUDE_CONFIG_DIR || join(home, ".claude"), "projects"), null],
    ["codex", join(env.CODEX_HOME || join(home, ".codex"), "sessions"), null],
    ["gemini", join(home, ".gemini", "tmp"), null],
    // The database and its WAL only: our own read-only reads touch the -shm file.
    ["t3", join(home, ".t3", "userdata"), /^statev2\.sqlite(-wal)?$/],
    ["opencode", join(home, ".local", "share", "opencode"), /^opencode\.db(-wal)?$/],
  ];
}

// Runs fn after `ms` of quiet, but at least every `maxWait` ms while calls keep coming (an agent
// that is busy writing its log would otherwise reset the timer forever).
export function debounce(fn, ms, { maxWait = Infinity } = {}) {
  let timer = null;
  let first = null;
  const fire = () => {
    clearTimeout(timer);
    timer = null;
    first = null;
    fn();
  };
  const d = () => {
    const now = Date.now();
    first ??= now;
    clearTimeout(timer);
    const wait = Math.max(0, Math.min(ms, first + maxWait - now));
    timer = setTimeout(fire, wait);
    timer.unref?.();
  };
  d.cancel = () => {
    clearTimeout(timer);
    timer = null;
    first = null;
  };
  return d;
}

// Calls onChange(name) when a watched source changes. Missing folders and platforms without
// recursive watching are skipped quietly; the minute timer still covers them.
export function watchSources(home, onChange, { dirs = sourceDirs(home), watch = fs.watch, onError = () => {} } = {}) {
  const watchers = [];
  const reported = new Set();
  const report = (name, e) => {
    if (reported.has(name)) return;
    reported.add(name);
    onError(name, e);
  };
  for (const [name, dir, filter] of dirs) {
    try {
      if (!fs.existsSync(dir)) continue;
      const w = watch(dir, { recursive: !filter, persistent: false }, (_kind, file) => {
        if (!filter || (file && filter.test(String(file)))) onChange(name);
      });
      w.on?.("error", (e) => report(name, e));
      watchers.push(w);
    } catch (e) {
      report(name, e);
    }
  }
  return {
    count: watchers.length,
    close() {
      for (const w of watchers)
        try {
          w.close();
        } catch {}
    },
  };
}

// One long-lived worker (it keeps sources.mjs caches warm between runs). A crashed worker is
// replaced on the next call.
export function createIngestWorker({ url = new URL("./ingest-worker.mjs", import.meta.url), WorkerImpl = Worker, timeoutMs = 120e3 } = {}) {
  let worker = null;
  let seq = 0;
  const waiting = new Map();
  const failAll = (err) => {
    for (const p of waiting.values()) p.reject(err);
    waiting.clear();
    worker = null;
  };
  const start = () => {
    const w = new WorkerImpl(url);
    w.unref?.();
    w.on("message", (m) => {
      const p = waiting.get(m?.id);
      if (!p) return;
      waiting.delete(m.id);
      if (m.error) p.reject(new Error(m.error));
      else p.resolve(m.batches || []);
    });
    w.on("error", (e) => failAll(e));
    w.on("exit", () => worker === w && failAll(new Error("ingest worker exited")));
    worker = w;
  };
  return {
    collect(opts = {}) {
      if (!worker) start();
      const id = ++seq;
      const w = worker;
      return new Promise((resolve, reject) => {
        // A hung worker is replaced instead of stopping ingest for good.
        const timer = setTimeout(() => {
          if (!waiting.has(id)) return;
          failAll(new Error("ingest worker timed out"));
          w.terminate();
        }, timeoutMs);
        timer.unref?.();
        const done = (fn) => (v) => (clearTimeout(timer), fn(v));
        waiting.set(id, { resolve: done(resolve), reject: done(reject) });
        w.postMessage({ id, ...opts });
      });
    },
    terminate() {
      const w = worker;
      failAll(new Error("ingest worker stopped"));
      return w ? w.terminate() : Promise.resolve();
    },
  };
}
