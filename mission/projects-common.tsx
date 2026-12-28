import React, { createContext, useContext, useEffect, useRef, useState } from "react";
import { Check, Loader2, Undo2 } from "lucide-react";
import { postJson, emitChanged, useChanged } from "./changes";

// Shared by the Projects pages: GET with reload, and "preview, then apply" for file edits.

export const tokenText = (n: number) => (n >= 1000 ? (n / 1000).toFixed(1) + "k" : String(n || 0));

// Words for a refused request; `error` is only a code, `message` the server's own words.
export const messageOf = (r: { body: any; error: string }) =>
  r.body?.error === "home"
    ? "That's your home folder or above it. Pick a project folder."
    : r.body?.error === "broken-block"
      ? `${r.body.rel || "A file"} has a Mission Control block with a missing start or end marker. Fix it by hand, then preview again.`
      : r.body?.message || r.error;

export function useGet<T = any>(url: string) {
  const [state, setState] = useState<{ url: string; data: T | null; status: number; error: string }>({ url, data: null, status: 0, error: "" });
  const [n, setN] = useState(0);
  const reload = () => setN((x) => x + 1);
  useChanged(reload);
  useEffect(() => {
    let live = true;
    fetch(url)
      .then(async (r) => {
        const body = await r.json().catch(() => null);
        if (!live) return;
        if (r.ok && body) setState({ url, data: body, status: r.status, error: "" });
        // A failed reload keeps the last good data.
        else setState((s) => ({ url, data: r.status === 404 ? null : s.url === url ? s.data : null, status: r.status, error: body?.message || `Failed (${r.status}).` }));
      })
      .catch(() => live && setState((s) => ({ url, data: s.url === url ? s.data : null, status: 0, error: "Could not reach the local server." })));
    return () => {
      live = false;
    };
  }, [url, n]);
  const current = state.url === url ? state : { url, data: null, status: 0, error: "" };
  return { ...current, reload };
}

export function LoadState({ error, reload, text }: { error: string; reload: () => void; text: string }) {
  if (!error) return <p className="empty-line">{text}</p>;
  return (
    <div className="notice" role="alert">
      {error}{" "}
      <button type="button" className="ghost small" onClick={reload}>
        Try again
      </button>
    </div>
  );
}

// ---- diff ----
type Line = [op: " " | "+" | "-" | "…", text: string, ending?: string];
// Each line keeps its terminator, so a change of line ending alone still counts as a change.
const lines = (s: string | null) => (s ? s.split(/(?<=\n)/) : []);
const bare = (s: string) => s.replace(/\r?\n$/, "");
const endingOf = (s: string) => (s.endsWith("\r\n") ? "CRLF" : s.endsWith("\n") ? "LF" : "none");

// Removed and added lines with the same words differ only in their ending: say which.
function markEndings(diff: Line[]) {
  for (let i = 0; i < diff.length; ) {
    let j = i;
    while (j < diff.length && diff[j][0] !== " ") j++;
    const added = new Map<string, Line[]>();
    for (const line of diff.slice(i, j)) if (line[0] === "+") added.set(bare(line[1]), [...(added.get(bare(line[1])) || []), line]);
    for (const line of diff.slice(i, j)) {
      const match = line[0] === "-" && added.get(bare(line[1]))?.shift();
      if (!match || match[1] === line[1]) continue;
      line[2] = endingOf(line[1]);
      match[2] = endingOf(match[1]);
    }
    i = j + 1;
  }
}

export function diffLines(before: string | null, after: string | null, context = 3): Line[] {
  let a = lines(before),
    b = lines(after);
  let start = 0;
  while (start < a.length && start < b.length && a[start] === b[start]) start++;
  let end = 0;
  while (end < a.length - start && end < b.length - start && a[a.length - 1 - end] === b[b.length - 1 - end]) end++;
  const head = a.slice(0, start),
    tail = a.slice(a.length - end);
  a = a.slice(start, a.length - end);
  b = b.slice(start, b.length - end);
  const mid: Line[] = [];
  // Longest common subsequence; very large rewrites are shown as remove all, add all.
  if (a.length * b.length <= 1_000_000) {
    const t = Array.from({ length: a.length + 1 }, () => new Int32Array(b.length + 1));
    for (let i = a.length - 1; i >= 0; i--) for (let j = b.length - 1; j >= 0; j--) t[i][j] = a[i] === b[j] ? t[i + 1][j + 1] + 1 : Math.max(t[i + 1][j], t[i][j + 1]);
    let i = 0,
      j = 0;
    while (i < a.length || j < b.length) {
      if (i < a.length && j < b.length && a[i] === b[j]) mid.push([" ", a[i++]]), j++;
      else if (i < a.length && (j >= b.length || t[i + 1][j] >= t[i][j + 1])) mid.push(["-", a[i++]]);
      else mid.push(["+", b[j++]]);
    }
  } else mid.push(...a.map((x): Line => ["-", x]), ...b.map((x): Line => ["+", x]));
  const all: Line[] = [...head.map((x): Line => [" ", x]), ...mid, ...tail.map((x): Line => [" ", x])];
  markEndings(all);
  const near = all.map((_, i) => all.slice(Math.max(0, i - context), i + context + 1).some(([op]) => op !== " "));
  const out: Line[] = [];
  all.forEach(([op, text, ending], i) => {
    if (near[i]) out.push([op, bare(text), ending]);
    else if (out.at(-1)?.[0] !== "…") out.push(["…", ""]);
  });
  return out;
}

function Diff({ file }: { file: { rel: string; created?: boolean; before: string | null; after: string | null } }) {
  return (
    <div className="projects-file">
      <p className="projects-file-name">
        <code dir="ltr">{file.rel}</code>
        {file.created && <span className="badge">New file</span>}
      </p>
      <div className="table-scroll projects-diff" tabIndex={0} role="region" aria-label={"Changes to " + file.rel}>
        <pre dir="ltr">
          {diffLines(file.before, file.after).map(([op, text, ending], i) => (
            <span key={i} className={op === "+" ? "add" : op === "-" ? "del" : op === "…" ? "gap" : undefined}>
              {op === "…" ? "…" : op + " " + text}
              {ending && <small className="projects-eol"> line ending: {ending}</small>}
              {"\n"}
            </span>
          ))}
        </pre>
      </div>
    </div>
  );
}

// ---- preview and apply ----
export type Written = { changeId: string; files: string[]; label: string };
export const ProjectContext = createContext<{ id: string; wrote: (w: Written) => void }>({ id: "", wrote: () => {} });

// A button that previews one server-side edit; nothing is written until Apply.
export function Change({
  action,
  params,
  label,
  target,
  extra,
  blocked = false,
  confirm,
  disabled = false,
  onApplied,
}: {
  action: string;
  params: any;
  label: React.ReactNode; // the button's text
  target: string; // names what changes, for Apply and Undo
  extra?: any; // params sent with Apply only
  blocked?: boolean;
  confirm?: React.ReactNode;
  disabled?: boolean;
  onApplied?: () => void;
}) {
  const { id, wrote } = useContext(ProjectContext);
  const [preview, setPreview] = useState<any>(null);
  const [busy, setBusy] = useState("");
  const [error, setError] = useState<{ text: string; again?: boolean } | null>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const seq = useRef(0);
  const key = JSON.stringify([action, params]);
  // An edit to what would be written closes the preview.
  useEffect(() => {
    seq.current++;
    setPreview(null);
    setError(null);
    setBusy("");
  }, [key]);
  useEffect(() => {
    if (preview) heading.current?.focus();
  }, [preview]);
  const ask = async () => {
    const mine = ++seq.current;
    setBusy("preview");
    setError(null);
    setPreview(null);
    const r = await postJson("/projects/preview", { id, action, params });
    if (mine !== seq.current) return;
    setBusy("");
    if (!r.ok) setError({ text: messageOf(r) });
    else setPreview(r.body);
  };
  const apply = async () => {
    const mine = seq.current;
    setBusy("apply");
    setError(null);
    const r = await postJson("/projects/apply", { id, action, params: { ...params, ...extra }, base: preview.base });
    // A write is on disk even if the form was edited meanwhile: always record it, so Undo is there.
    const written = r.ok && !!r.body?.changeId;
    if (written) {
      wrote({ changeId: r.body.changeId, files: r.body.files || [], label: target });
      emitChanged("project", "projects");
    }
    if (mine !== seq.current) return;
    setBusy("");
    // The files already read that way by the time of Apply: nothing was written.
    if (r.ok && !written) return setPreview({ noop: true, files: [] });
    if (r.ok) {
      setPreview(null);
      onApplied?.();
      return;
    }
    const rel = r.body?.rel || preview.files?.[0]?.rel || "the file";
    if (r.body?.error === "conflict") {
      setPreview(null);
      setError({ text: `${rel} changed since this preview.`, again: true });
    } else if (r.body?.error === "write-failed") setError({ text: `Couldn't write ${rel}: ${r.body.message}. Nothing changed.` });
    else setError({ text: messageOf(r) });
  };
  const close = () => {
    seq.current++;
    setPreview(null);
    setError(null);
    setBusy("");
    setTimeout(() => trigger.current?.focus(), 0);
  };
  return (
    <div className="projects-change">
      <div className="projects-actions">
        <button type="button" className="small" ref={trigger} disabled={disabled || !!busy} onClick={ask}>
          {busy === "preview" && <Loader2 size={14} className="spin" aria-hidden="true" />}
          {label}
        </button>
      </div>
      {error && (
        <p className="idea-error" role="alert">
          {error.text}{" "}
          {error.again && (
            <button type="button" className="ghost small" onClick={ask}>
              Preview again
            </button>
          )}
        </p>
      )}
      {preview && (
        <div className="projects-preview">
          <h3 tabIndex={-1} ref={heading}>
            Preview: {target}
          </h3>
          {preview.noop ? (
            <p className="empty-line">Nothing to change.</p>
          ) : (
            (preview.files || []).map((f: any) => <Diff key={f.rel} file={f} />)
          )}
          {!preview.noop && confirm}
          <div className="projects-actions">
            {!preview.noop && (
              <button type="button" className="small approve" aria-label={"Apply: " + target} disabled={blocked || !!busy} onClick={apply}>
                {busy === "apply" ? <Loader2 size={14} className="spin" aria-hidden="true" /> : <Check size={14} aria-hidden="true" />} Apply
              </button>
            )}
            <button type="button" className="ghost small" disabled={busy === "apply"} onClick={close}>
              Cancel
            </button>
          </div>
        </div>
      )}
    </div>
  );
}

// What was written on this page, with Undo. Outlives the button that wrote it.
export function WrittenList({ items }: { items: Written[] }) {
  const [state, setState] = useState<Record<string, { undone?: boolean; busy?: boolean; error?: string }>>({});
  const box = useRef<HTMLDivElement>(null);
  const latest = items[0]?.changeId;
  useEffect(() => {
    if (latest) box.current?.focus();
  }, [latest]);
  const undo = async (w: Written) => {
    const set = (v: any) => setState((s) => ({ ...s, [w.changeId]: v }));
    set({ busy: true });
    const r = await postJson("/projects/undo", { changeId: w.changeId });
    if (r.ok) {
      set({ undone: true });
      box.current?.focus();
      emitChanged("project", "projects");
    } else set({ error: r.body?.error === "edited" ? `${r.body.rel} was edited after this change, so it wasn't undone.` : messageOf(r) });
  };
  return (
    <div className="projects-written" role="status" tabIndex={-1} ref={box}>
      {items.map((w) => {
        const s = state[w.changeId] || {};
        return (
          <div className="notice ok" key={w.changeId}>
            <span>
              {s.undone ? "Undone: " + w.label : "Written to "}
              {!s.undone && <bdi dir="ltr">{w.files.join(", ")}</bdi>}
            </span>
            {!s.undone && (
              <button type="button" className="ghost small" aria-label={"Undo: " + w.label} disabled={s.busy} onClick={() => undo(w)}>
                <Undo2 size={14} aria-hidden="true" /> Undo
              </button>
            )}
            {s.error && <span className="idea-error">{s.error}</span>}
          </div>
        );
      })}
    </div>
  );
}
