// The process of one AI run, for the page: the steps with their times, the exact command,
// the prompt, the model's thinking and answer as they stream in, the exit, and which
// suggestions were kept or dropped and why. The run in progress is served live
// (GET /ai/trace polls it); the last run per key is kept in
// ~/.config/agent-team/mission-ai-traces.json. Everything stays on this machine.
import fs from "node:fs";
import { dirname, join } from "node:path";
import { homedir } from "node:os";

const RAW_MAX = 200 * 1024;
const TEXT_MAX = 120 * 1024;
const ERR_MAX = 8 * 1024;
const KEEP = 30;
const statePath = (home) => join(home, ".config/agent-team/mission-ai-traces.json");
const tail = (s, max) => (s.length > max ? "…" + s.slice(s.length - max) : s);

let current = null;

export function startTrace({ key, kind, provider, title, home = homedir() }) {
  current = {
    key,
    kind,
    provider,
    title: title || null,
    home,
    status: "running",
    startedAt: Date.now(),
    endedAt: null,
    steps: [],
    command: null,
    cwd: null,
    envRemoved: [],
    prompt: null,
    thinking: "",
    answer: "",
    raw: "",
    stderr: "",
    exit: null,
    model: null,
    error: null,
    result: null,
    _buf: "",
  };
  step(current, "Started");
  return current;
}

export function step(tr, label, detail) {
  if (!tr) return;
  tr.steps.push({ t: Date.now(), label, ...(detail ? { detail: String(detail).slice(0, 400) } : {}) });
}

// One line of a CLI's JSON event stream: Claude Code stream-json or Codex exec --json.
function readEvent(tr, line) {
  let ev;
  try {
    ev = JSON.parse(line);
  } catch {
    return;
  }
  if (!ev || typeof ev !== "object") return;
  if (typeof ev.model === "string" && ev.model) tr.model = ev.model;
  const firstText = () => {
    if (!tr.answer && !tr.thinking) step(tr, "First output from the model");
  };
  // Claude Code: token deltas, then whole messages, then the result.
  if (ev.type === "stream_event" && ev.event?.type === "content_block_delta") {
    const d = ev.event.delta || {};
    firstText();
    if (d.type === "text_delta" && typeof d.text === "string") tr.answer = tail(tr.answer + d.text, TEXT_MAX);
    if (d.type === "thinking_delta" && typeof d.thinking === "string") tr.thinking = tail(tr.thinking + d.thinking, TEXT_MAX);
    return;
  }
  if (ev.type === "assistant" && Array.isArray(ev.message?.content)) {
    for (const b of ev.message.content) {
      if (b?.type === "text" && typeof b.text === "string" && !tr.answer.includes(b.text)) tr.answer = tail(tr.answer + b.text, TEXT_MAX);
      if (b?.type === "thinking" && typeof b.thinking === "string" && !tr.thinking.includes(b.thinking)) tr.thinking = tail(tr.thinking + b.thinking, TEXT_MAX);
    }
    return;
  }
  if (ev.type === "result") {
    if (typeof ev.result === "string" && ev.result) tr.answer = tail(ev.result, TEXT_MAX);
    if (!tr.model && ev.modelUsage && typeof ev.modelUsage === "object") tr.model = Object.keys(ev.modelUsage)[0] || null;
    const usd = Number(ev.total_cost_usd);
    step(tr, ev.is_error ? "The CLI reported an error" : "Answer complete", [Number.isFinite(ev.num_turns) ? `${ev.num_turns} turn(s)` : "", Number.isFinite(usd) ? `≈$${usd.toFixed(4)} API-equivalent` : ""].filter(Boolean).join(", "));
    return;
  }
  // Codex: completed items (reasoning, the agent's message) and turn events.
  if (ev.type === "item.completed" && ev.item) {
    const text = typeof ev.item.text === "string" ? ev.item.text : "";
    firstText();
    if (ev.item.type === "reasoning" && text) tr.thinking = tail(tr.thinking + (tr.thinking ? "\n\n" : "") + text, TEXT_MAX);
    if ((ev.item.type === "agent_message" || ev.item.type === "assistant_message") && text) tr.answer = tail(text, TEXT_MAX);
    return;
  }
  if (ev.type === "turn.completed") {
    const u = ev.usage || {};
    step(tr, "Answer complete", Number.isFinite(u.output_tokens) ? `${u.input_tokens ?? "?"} tokens in, ${u.output_tokens} out` : "");
  }
  if (ev.type === "turn.failed" || ev.type === "error") step(tr, "The CLI reported an error", ev.error?.message || ev.message || "");
}

export function chunk(tr, stream, text) {
  if (!tr) return;
  if (stream === "stderr") {
    tr.stderr = tail(tr.stderr + text, ERR_MAX);
    return;
  }
  tr.raw = tail(tr.raw + text, RAW_MAX);
  tr._buf += text;
  const lines = tr._buf.split(/\r?\n/);
  tr._buf = lines.pop() || "";
  for (const l of lines) if (l.trim()) readEvent(tr, l.trim());
}

function load(home) {
  try {
    const v = JSON.parse(fs.readFileSync(statePath(home), "utf8"));
    return v && typeof v === "object" ? v : {};
  } catch {
    return {};
  }
}

const publicTrace = (tr) => {
  if (!tr) return null;
  const { home, _buf, ...rest } = tr;
  return { ...rest, now: Date.now() };
};

export function finishTrace(tr, { error = null, result = null, model = null } = {}) {
  if (!tr) return null;
  if (tr._buf.trim()) readEvent(tr, tr._buf.trim());
  tr._buf = "";
  tr.status = error ? "error" : "done";
  tr.error = error ? String(error.message || error).slice(0, 400) : null;
  tr.result = result;
  if (model) tr.model = model;
  tr.endedAt = Date.now();
  step(tr, error ? "Failed" : "Done", tr.error || "");
  if (current === tr) current = null;
  try {
    const all = load(tr.home);
    all[tr.key] = publicTrace(tr);
    const keys = Object.keys(all).sort((a, b) => (all[b].startedAt || 0) - (all[a].startedAt || 0));
    for (const k of keys.slice(KEEP)) delete all[k];
    const p = statePath(tr.home);
    fs.mkdirSync(dirname(p), { recursive: true });
    const tmp = `${p}.${process.pid}.${Date.now()}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(all) + "\n", "utf8");
    fs.renameSync(tmp, p);
  } catch {}
  return publicTrace(tr);
}

// The run in progress for this key, else the last finished one.
export function getTrace(home, key) {
  if (current && current.key === key) return publicTrace(current);
  return load(home)[key] || null;
}

export const activeTrace = () => publicTrace(current);
