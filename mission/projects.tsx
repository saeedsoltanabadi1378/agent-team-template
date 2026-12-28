import React, { useContext, useEffect, useRef, useState } from "react";
import { ChevronLeft, ChevronRight, Plus, FolderGit2 } from "lucide-react";
import { PageHeader } from "./shell";
import { Panel } from "./kit";
import { postJson, shortDay } from "./changes";
import { Change, LoadState, ProjectContext, WrittenList, Written, messageOf, useGet } from "./projects-common";
import { FilesTab, Filter, OverviewTab, ProblemsTab, SharedTab, useKnowledge } from "./projects-knowledge";

// #projects (the list) and #project:<id>[/problems|/files|/profile|/shared].

const ADD_ERROR: Record<string, string> = { missing: "That folder doesn't exist.", "not-dir": "That's a file. Enter a folder.", duplicate: "Already added." };
const addFolder = async (path: string) => {
  const r = await postJson("/projects/add", { path });
  return r.ok ? "" : ADD_ERROR[r.body?.error] || messageOf(r);
};
const lastSeen = (t: any) => (t ? "Last session " + shortDay(new Date(t).getTime()) : "No sessions yet");

function AddProject({ close }: { close: (added: boolean) => void }) {
  const [path, setPath] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => input.current?.focus(), []);
  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!path.trim()) return setError("Enter a folder path.");
    setBusy(true);
    const failed = await addFolder(path.trim());
    setBusy(false);
    if (failed) setError(failed);
    else close(true);
  };
  return (
    <Panel title="Add project" id="add-project-panel" aria-label="Add project">
      <form className="projects-add" onSubmit={submit}>
        <label htmlFor="project-path">Folder path</label>
        <input id="project-path" ref={input} dir="ltr" value={path} aria-invalid={!!error} aria-describedby={error ? "project-path-error" : undefined} onChange={(e) => (setPath(e.target.value), setError(""))} />
        <div className="projects-actions">
          <button type="submit" className="small approve" disabled={busy}>
            Add
          </button>
          <button type="button" className="ghost small" onClick={() => close(false)}>
            Cancel
          </button>
        </div>
        {error && (
          <p className="idea-error" id="project-path-error" role="alert">
            {error}
          </p>
        )}
      </form>
    </Panel>
  );
}

function ProjectList({ open }: { open: (id: string) => void }) {
  const list = useGet("/projects");
  const [adding, setAdding] = useState(false);
  const [error, setError] = useState("");
  const addButton = useRef<HTMLButtonElement>(null);
  const projects: any[] = list.data?.projects || [];
  const suggestions: any[] = list.data?.suggestions || [];
  const add = async (path: string) => {
    setError("");
    const failed = await addFolder(path);
    if (failed) setError(failed);
    list.reload();
  };
  return (
    <div className="projects-page">
      <PageHeader
        title="Projects"
        subtitle="What your agents read in each project."
        actions={
          <button type="button" className="small" ref={addButton} aria-expanded={adding} aria-controls={adding ? "add-project-panel" : undefined} onClick={() => setAdding(!adding)}>
            <Plus size={14} aria-hidden="true" /> Add project
          </button>
        }
      />
      {adding && (
        <AddProject
          close={(added) => {
            setAdding(false);
            addButton.current?.focus();
            if (added) list.reload();
          }}
        />
      )}
      {!list.data ? (
        <LoadState error={list.error} reload={list.reload} text="Reading projects…" />
      ) : (
        <>
          <Panel title="Your projects" aria-label="Your projects">
            {projects.length ? (
              <ul className="projects-list">
                {projects.map((p) => (
                  <li key={p.id}>
                    <button type="button" onClick={() => open(p.id)}>
                      <b>
                        <FolderGit2 size={14} aria-hidden="true" /> {p.name}
                        {!p.exists && <span className="badge failed">Folder is missing</span>}
                        {p.findings > 0 && <span className="badge waiting">{p.findings === 1 ? "1 finding" : p.findings + " findings"}</span>}
                      </b>
                      <small className="muted">{lastSeen(p.lastActivity)}</small>
                      <ChevronRight size={14} className="rtl-flip" aria-hidden="true" />
                      <span className="projects-path" dir="ltr" title={p.path}>
                        {p.path}
                      </span>
                    </button>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="empty-line">No projects yet. Add a folder, or pick one your sessions worked in.</p>
            )}
          </Panel>
          <Panel title="Folders your sessions worked in" aria-label="Folders your sessions worked in">
            {error && (
              <p className="idea-error" role="alert">
                {error}
              </p>
            )}
            {suggestions.length ? (
              <ul className="projects-suggestions">
                {suggestions.map((s) => (
                  <li key={s.path}>
                    <span className="projects-path" dir="ltr" title={s.path}>
                      {s.path}
                    </span>
                    <small className="muted">
                      {s.sessions ? `${s.sessions === 1 ? "1 session" : s.sessions + " sessions"} · ${lastSeen(s.lastActivity)}` : "From T3, no recent sessions"}
                    </small>
                    <button type="button" className="ghost small" aria-label={"Add " + s.path} onClick={() => add(s.path)}>
                      <Plus size={14} aria-hidden="true" /> Add
                    </button>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="empty-line">No other folders found in your session history.</p>
            )}
          </Panel>
        </>
      )}
    </div>
  );
}

// ---- Profile ----
const FIELDS = [
  ["what", "What it is"],
  ["stack", "Stack"],
  ["build", "Build"],
  ["test", "Test"],
  ["lint", "Lint"],
  ["keyPaths", "Key paths"],
  ["doNotTouch", "Do not touch"],
] as const;
const LISTS = new Set(["keyPaths", "doNotTouch"]);
type Draft = Record<string, string>;
const toDraft = (profile: any): Draft => Object.fromEntries(FIELDS.map(([k]) => [k, LISTS.has(k) ? [profile?.[k] || []].flat().join("\n") : profile?.[k] || ""]));
const toFields = (d: Draft) =>
  Object.fromEntries(
    FIELDS.map(([k]) => [
      k,
      LISTS.has(k)
        ? d[k]
            .split("\n")
            .map((x) => x.trim())
            .filter(Boolean)
        : d[k].trim(),
    ]),
  );
const drafts = new Map<string, Draft>(); // unsaved edits, per project

const WIDE = new Set(["what", "keyPaths", "doNotTouch"]);

function ProfileTab({ detail, draft, edit, applied, dirty }: { detail: any; draft: Draft; edit: (d: Draft) => void; applied: () => void; dirty: boolean }) {
  return (
    <Panel title="Project profile" aria-label="Project profile">
      <p className="muted small-print">What agents should know first. Saved in a marked block at the top of AGENTS.md.</p>
      {!detail.hasAgents && <p className="notice info">No AGENTS.md yet. Saving creates it.</p>}
      <div className="profile-grid">
        {FIELDS.map(([k, name]) => {
          const found = detail.detected?.[k];
          const hint = !detail.saved && found && draft[k] === toDraft({ [k]: found.value })[k];
          const describedBy = hint ? "profile-" + k + "-hint" : undefined;
          const props = { id: "profile-" + k, value: draft[k], maxLength: 4096, "aria-describedby": describedBy, onChange: (e: any) => edit({ ...draft, [k]: e.target.value }) };
          return (
            <div key={k} className={"profile-field" + (WIDE.has(k) ? " wide" : "")}>
              <div className="profile-label">
                <label htmlFor={"profile-" + k}>
                  {name}
                  {LISTS.has(k) && <small className="muted"> (one per line)</small>}
                </label>
                {hint && (
                  <span id={describedBy} className="profile-chip" title={"Detected from " + found.from}>
                    Detected · <bdi dir="ltr">{found.from}</bdi>
                  </span>
                )}
              </div>
              {LISTS.has(k) || k === "what" ? (
                <textarea rows={k === "what" ? 2 : 3} dir={LISTS.has(k) ? "ltr" : "auto"} placeholder={k === "what" ? "One or two sentences: what this project is and who uses it." : undefined} {...props} />
              ) : (
                <input dir="auto" {...props} />
              )}
            </div>
          );
        })}
      </div>
      <div className={"profile-save" + (dirty ? " dirty" : "")}>
        <span className="muted small-print">{dirty ? "Unsaved changes." : detail.saved ? "Saved in AGENTS.md." : "Not saved yet: these values were detected."}</span>
        <Change action="profile" params={{ fields: toFields(draft) }} label="Preview changes" target="project profile" onApplied={applied} />
      </div>
    </Panel>
  );
}

// ---- one project ----
const TABS = [
  ["overview", "Overview"],
  ["problems", "Problems"],
  ["files", "Files"],
  ["profile", "Profile"],
  ["shared", "Shared knowledge"],
] as const;
// Older links to the Knowledge tab open Problems.
const tabOf = (t: string) => (t === "knowledge" ? "problems" : TABS.some(([x]) => x === t) ? t : "overview");

function ProjectView({ id, tab, goto }: { id: string; tab: string; goto: (hash: string) => void }) {
  const detail = useGet("/projects/detail?id=" + encodeURIComponent(id));
  const kn = useKnowledge(id);
  const [filter, setFilter] = useState<Filter>({});
  const [draft, setDraft] = useState<Draft | null>(() => drafts.get(id) || null);
  const [written, setWritten] = useState<Written[]>([]);
  const [error, setError] = useState("");
  const clearDraft = useRef(false);
  const visited = useRef(new Set<string>());
  visited.current.add(tab);
  const edit = (d: Draft | null) => {
    if (d) drafts.set(id, d);
    else drafts.delete(id);
    setDraft(d);
  };
  // After a save, show what the server now reads back.
  useEffect(() => {
    if (!clearDraft.current) return;
    clearDraft.current = false;
    edit(null);
  }, [detail.data]);
  const d: any = detail.data;
  const remove = async () => {
    const r = await postJson("/projects/remove", { id });
    if (r.ok) goto("projects");
    else setError(messageOf(r));
  };
  if (detail.status === 404)
    return (
      <div className="placeholder">
        <h1>Project not found</h1>
        <p>
          <button type="button" className="link" onClick={() => goto("projects")}>
            Back to projects
          </button>
        </p>
      </div>
    );
  if (!d) return <LoadState error={detail.error} reload={detail.reload} text="Reading project…" />;
  const saved = toDraft(d.profile);
  const current = draft || saved;
  const dirty = !!draft && JSON.stringify(toFields(draft)) !== JSON.stringify(toFields(saved));
  const select = (t: string) => goto("project:" + id + (t === "overview" ? "" : "/" + t));
  const go = (t: string, f?: Filter) => {
    if (f) setFilter(f);
    else if (t === "problems") setFilter({});
    select(t);
  };
  const counts: Record<string, number | null> = { problems: kn.data ? kn.open.length : null, files: kn.data ? kn.files.length : null };
  const keys = (e: React.KeyboardEvent) => {
    const i = TABS.findIndex(([t]) => t === tab);
    const j = e.key === "ArrowRight" ? i + 1 : e.key === "ArrowLeft" ? i - 1 : e.key === "Home" ? 0 : e.key === "End" ? TABS.length - 1 : null;
    if (j === null) return;
    e.preventDefault();
    const next = TABS[(j + TABS.length) % TABS.length][0];
    select(next);
    setTimeout(() => document.getElementById("ptab-" + next)?.focus(), 0);
  };
  const panel = (t: string, content: () => React.ReactNode) => (
    <div className="tabpanel" id={"ppanel-" + t} role="tabpanel" aria-labelledby={"ptab-" + t} hidden={tab !== t}>
      {visited.current.has(t) && content()}
    </div>
  );
  return (
    <ProjectContext.Provider value={{ id, wrote: (w) => setWritten((list) => [w, ...list]) }}>
      <div className="projects-page">
        <PageHeader
          title={d.name}
          actions={
            <button type="button" className="ghost small" onClick={() => goto("projects")}>
              <ChevronLeft size={14} className="rtl-flip" aria-hidden="true" /> All projects
            </button>
          }
          meta={
            <>
              <span dir="ltr">{d.path}</span>
              <span>{d.git ? d.branch || "No branch" : "Not a git repo"}</span>
            </>
          }
        />
        {!d.exists ? (
          <div className="notice">
            Folder is missing{" "}
            <button type="button" className="ghost small" onClick={remove}>
              Remove from list
            </button>
            {error && (
              <span className="idea-error" role="alert">
                {error}
              </span>
            )}
          </div>
        ) : (
          <>
            {error && (
              <p className="idea-error" role="alert">
                {error}
              </p>
            )}
            {!d.git && <p className="notice info">Not a git repository. Changes aren't versioned or shared; Undo still works here.</p>}
            {detail.error && <LoadState error={detail.error} reload={detail.reload} text="" />}
            <WrittenList items={written} />
            <div className="tabbar" role="tablist" aria-label="Project sections" onKeyDown={keys}>
              {TABS.map(([t, name]) => (
                <button key={t} id={"ptab-" + t} type="button" role="tab" aria-selected={tab === t} aria-controls={"ppanel-" + t} tabIndex={tab === t ? 0 : -1} onClick={() => select(t)}>
                  {name}
                  {counts[t] != null && <span className={"tab-count" + (t === "problems" && counts[t] ? " warn" : "")}>{counts[t]}</span>}
                  {t === "profile" && dirty && (
                    <>
                      <i className="tab-dot accent" aria-hidden="true" />
                      <span className="sr-only">unsaved changes</span>
                    </>
                  )}
                </button>
              ))}
            </div>
            {panel("overview", () => (
              <OverviewTab kn={kn} detail={d} go={go} remove={remove} />
            ))}
            {panel("problems", () => (
              <ProblemsTab kn={kn} filter={filter} setFilter={setFilter} />
            ))}
            {panel("files", () => (
              <FilesTab kn={kn} setUp={() => select("shared")} />
            ))}
            {panel("profile", () => (
              <ProfileTab detail={d} draft={current} edit={edit} dirty={dirty} applied={() => (clearDraft.current = true)} />
            ))}
            {panel("shared", () => (
              <SharedTab />
            ))}
          </>
        )}
      </div>
    </ProjectContext.Provider>
  );
}

// `route` is the hash: "projects" or "project:<id>[/tab]".
export function ProjectsPage({ route }: { route: string }) {
  const goto = (hash: string) => {
    location.hash = hash;
    window.scrollTo(0, 0);
  };
  if (route === "projects") return <ProjectList open={(id) => goto("project:" + id)} />;
  const [id, tab] = route.slice("project:".length).split("/");
  return <ProjectView key={id} id={id} tab={tabOf(tab || "")} goto={goto} />;
}
