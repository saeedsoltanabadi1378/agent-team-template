// Append-only history of the changes Mission Control made (or noticed), one JSON row per
// line in ~/.config/agent-team/mission-changes.jsonl. Metadata only: kinds, ids, provider
// and model names, route chains and times. Never rule text, prompts or absolute paths.
// The state files (mission-applied/learned/route.json) stay the source of truth for undo;
// this is history, and writing it never fails the change itself.
import fs from "node:fs";
import { dirname, join } from "node:path";
import { createHash, randomBytes } from "node:crypto";

export const KINDS = ["fix", "route", "auto", "rule", "skill", "project"];
export const ACTIONS = ["apply", "undo", "set", "reset", "restore", "restore-skipped", "create", "keep", "announce", "snapshot"];
export const SOURCES = ["mission", "auto", "external", "setup", "backfill", "suggestion"];
// Actions that make a change (the others close or annotate one).
export const MAKES = new Set(["apply", "set", "reset", "create"]);

export const ledgerPath = (home) => join(home, ".config/agent-team/mission-changes.jsonl");
const seenPath = (home) => join(home, ".config/agent-team/mission-seen.json");

// MISSION_READONLY=1: probes and checks must not write anything just by reading.
export const readOnly = () => process.env.MISSION_READONLY === "1";

// Stable id for rows that may be noticed twice (backfill, hand edits).
export const hashId = (prefix, ...parts) => prefix + "_" + createHash("sha256").update(parts.join("|")).digest("hex").slice(0, 16);

const valid = (r) =>
  !!r && typeof r === "object" && r.v === 1 && typeof r.id === "string" && Number.isFinite(r.at) && KINDS.includes(r.kind) && ACTIONS.includes(r.action);

// Rows in the order written; broken or foreign lines are skipped.
export function readRows(home) {
  let text;
  try {
    text = fs.readFileSync(ledgerPath(home), "utf8");
  } catch {
    return [];
  }
  const rows = [];
  for (const line of text.split("\n")) {
    if (!line.trim()) continue;
    try {
      const r = JSON.parse(line);
      if (valid(r)) rows.push(r);
    } catch {}
  }
  return rows;
}

// A crash can leave half a line: start the next row on its own line.
function midLine(path) {
  let fd;
  try {
    fd = fs.openSync(path, "r");
    const { size } = fs.fstatSync(fd);
    if (!size) return false;
    const last = Buffer.alloc(1);
    fs.readSync(fd, last, 0, 1, size - 1);
    return last[0] !== 10;
  } catch {
    return false;
  } finally {
    if (fd !== undefined) fs.closeSync(fd);
  }
}

// Append one row. Returns it, or null when nothing was written. `passive` marks rows
// written only because something was read (skipped under MISSION_READONLY).
export function appendRow(home, row, { passive = false } = {}) {
  if (passive && readOnly()) return null;
  try {
    const full = { v: 1, ...row, id: row.id || "c_" + randomBytes(8).toString("hex"), at: Number.isFinite(row.at) ? row.at : Date.now() };
    const path = ledgerPath(home);
    fs.mkdirSync(dirname(path), { recursive: true });
    fs.appendFileSync(path, (midLine(path) ? "\n" : "") + JSON.stringify(full) + "\n", "utf8");
    return full;
  } catch {
    return null;
  }
}

// The newest change of this target that has not been undone or restored.
export function activeRow(rows, kind, ref) {
  const closed = new Set();
  for (const r of rows) {
    if (r.action === "undo" && r.undoOf) closed.add(r.undoOf);
    if ((r.action === "restore" || r.action === "restore-skipped") && r.of) closed.add(r.of);
  }
  for (let i = rows.length - 1; i >= 0; i--) {
    const r = rows[i];
    if (r.kind === kind && r.ref === ref && MAKES.has(r.action)) return closed.has(r.id) ? null : r;
  }
  return null;
}

// What Mission Control last saw in files other tools can edit (for hand-edit detection).
export function readSeen(home) {
  try {
    return JSON.parse(fs.readFileSync(seenPath(home), "utf8")) || {};
  } catch {
    return {};
  }
}

export function writeSeen(home, patch) {
  try {
    const p = seenPath(home);
    fs.mkdirSync(dirname(p), { recursive: true });
    const tmp = `${p}.${process.pid}.${Date.now()}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify({ ...readSeen(home), ...patch }, null, 2) + "\n", "utf8");
    fs.renameSync(tmp, p);
  } catch {}
}
