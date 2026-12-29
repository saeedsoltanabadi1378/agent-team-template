import React, { useEffect, useRef, useState } from "react";
import {
  Check,
  Loader2,
  Terminal,
  Copy,
  ExternalLink,
  RefreshCw,
  TriangleAlert,
  FolderGit2,
  Route,
  PackageCheck,
  LogIn,
  Sparkles,
  ChevronDown,
  ChevronRight,
  ArrowLeft,
  ArrowRight,
  SlidersHorizontal,
  CheckCircle2,
  Circle,
} from "lucide-react";
import { PageHeader } from "./shell";

// First-run setup (GET /setup, POST /setup/*): 4-step wizard + Finish screen.

const STEP_STORAGE_KEY = "mission.setup.step";

async function post(path: string, body: any = {}) {
  const r = await fetch(path, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  const d = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(d.error || "Request failed");
  return d;
}

const SUBS = ["antigravity", "claude", "codex"];
const HOST_NAMES: Record<string, string> = { claude: "Claude Code", codex: "Codex", antigravity: "Antigravity", opencode: "OpenCode" };
const STATE: Record<string, [string, string]> = {
  ok: ["Signed in", "ok"],
  signin: ["Needs sign-in", "warn"],
  unknown: ["Can't tell", "warn"],
  missing: ["Not installed", "off"],
  warn: ["Check", "warn"],
};

const STEPS = [
  {
    id: "agents",
    title: "Connect your agents",
    description: "Check which agent CLIs are installed and signed in on this computer.",
    icon: Terminal,
  },
  {
    id: "skills",
    title: "Install team skills",
    description: "Copy the team workflow to your home folder and link its skills into the hosts you use.",
    icon: PackageCheck,
  },
  {
    id: "advisors",
    title: "Set up & test advisors",
    description: "Match advisor routes to your signed-in subscriptions and pick your main host.",
    icon: Route,
  },
  {
    id: "personalize",
    title: "Personalize",
    description: "Choose whether Mission Control learns from your corrections, and optionally prepare a project.",
    icon: SlidersHorizontal,
  },
] as const;

function readStoredStep(): number | null {
  try {
    const raw = localStorage.getItem(STEP_STORAGE_KEY);
    if (!raw) return null;
    const n = Number.parseInt(raw, 10);
    if (Number.isInteger(n) && n >= 1 && n <= STEPS.length) return n - 1;
  } catch {}
  return null;
}

function writeStoredStep(index: number | null) {
  try {
    if (index === null) localStorage.removeItem(STEP_STORAGE_KEY);
    else localStorage.setItem(STEP_STORAGE_KEY, String(index + 1));
  } catch {}
}

function CopyCommand({ command }: { command: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <span className="setup-cmd">
      <code>{command}</code>
      <button
        type="button"
        className="icon"
        aria-label={"Copy " + command}
        title="Copy"
        onClick={() =>
          navigator.clipboard?.writeText(command).then(() => {
            setCopied(true);
            setTimeout(() => setCopied(false), 1500);
          })
        }
      >
        {copied ? <Check size={14} /> : <Copy size={14} />}
      </button>
    </span>
  );
}

function Output({ text }: { text?: string }) {
  if (!text) return null;
  return (
    <pre className="setup-output" role="status">
      {text.trim()}
    </pre>
  );
}

function PrereqStrip({ prereqs }: { prereqs: any[] }) {
  const allOk = prereqs.every((p: any) => p.state === "ok");
  const [expanded, setExpanded] = useState(!allOk);
  useEffect(() => {
    if (!allOk) setExpanded(true);
  }, [allOk]);
  const issues = prereqs.filter((p: any) => p.state !== "ok");
  return (
    <div className={"setup-prereqs" + (allOk ? " ok" : " warn")}>
      <button
        type="button"
        className="setup-prereq-toggle"
        aria-expanded={expanded}
        onClick={() => setExpanded((v) => !v)}
      >
        <span className={"setup-badge " + (allOk ? "ok" : "warn")}>
          {allOk ? <Check size={12} /> : <TriangleAlert size={12} />}
          {allOk ? "Prerequisites ready" : `${issues.length} prerequisite ${issues.length === 1 ? "check" : "checks"}`}
        </span>
        <span className="muted small-print setup-prereq-summary">
          {prereqs.map((p: any) => p.name).join(" · ")}
        </span>
        {expanded ? <ChevronDown size={14} aria-hidden="true" className="push" /> : <ChevronRight size={14} aria-hidden="true" className="push" />}
      </button>
      {expanded && (
        <ul className="setup-list setup-prereq-list">
          {prereqs.map((p: any) => (
            <li key={p.id}>
              <span className={"setup-badge " + (STATE[p.state] || STATE.warn)[1]}>
                {p.state === "ok" ? <Check size={12} /> : p.state === "missing" ? "Missing" : "Check"}
              </span>{" "}
              <b>{p.name}</b> <span className="muted">{p.detail}</span>
              {p.docs && p.state !== "ok" && (
                <a className="small-link" href={p.docs} target="_blank" rel="noreferrer">
                  Download <ExternalLink size={12} />
                </a>
              )}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

function CliRow({ cli, onUpdate }: { cli: any; onUpdate: (c: any) => void }) {
  const [confirm, setConfirm] = useState(false);
  const [waiting, setWaiting] = useState<any>(null); // { opened, command, until }
  const [checking, setChecking] = useState(false);
  const [error, setError] = useState("");
  const timer = useRef<any>(null);
  useEffect(() => () => clearInterval(timer.current), []);
  const recheck = () => {
    setChecking(true);
    return fetch("/setup/cli?id=" + cli.id)
      .then((r) => r.json())
      .then((c) => {
        if (c && c.id) onUpdate(c);
        return c;
      })
      .finally(() => setChecking(false));
  };
  const stopWaiting = () => {
    clearInterval(timer.current);
    setWaiting(null);
  };
  const signIn = () => {
    setConfirm(false);
    setError("");
    post("/setup/login", { id: cli.id }).then(
      (r) => {
        const until = Date.now() + 5 * 60e3;
        setWaiting({ ...r, until });
        clearInterval(timer.current);
        timer.current = setInterval(() => {
          if (Date.now() > until) return stopWaiting();
          fetch("/setup/cli?id=" + cli.id)
            .then((x) => x.json())
            .then((c) => {
              if (c?.id) onUpdate(c);
              if (c?.state === "ok") stopWaiting();
            }, () => {});
        }, 3000);
      },
      (e) => setError(e.message),
    );
  };
  const [label, tone] = STATE[cli.state] || STATE.unknown;
  return (
    <li className="setup-cli">
      <div className="setup-cli-head">
        <b>{cli.name}</b>
        <span className={"setup-badge " + tone}>{label}</span>
        {cli.version && <small className="muted">v{cli.version}</small>}
        <button type="button" className="ghost small push" onClick={recheck} disabled={checking} aria-label={"Check " + cli.name + " again"}>
          {checking ? <Loader2 size={14} className="spin" /> : <RefreshCw size={14} />} Check again
        </button>
      </div>
      <p className="muted small-print">
        {cli.detail}
        {cli.path && (
          <>
            {" · "}
            <code>{cli.path}</code>
          </>
        )}
        {cli.optional && <> · {cli.optional}</>}
      </p>
      {cli.state === "missing" && (
        <div className="setup-actions">
          {cli.install ? (
            <>
              <span className="muted small-print">Install it in a terminal:</span> <CopyCommand command={cli.install} />
            </>
          ) : (
            <span className="muted small-print">Install it from the vendor's site.</span>
          )}
          <a className="small-link" href={cli.docs} target="_blank" rel="noreferrer">
            Instructions <ExternalLink size={12} />
          </a>
        </div>
      )}
      {(cli.state === "signin" || cli.state === "unknown") && !waiting && (
        <div className="setup-actions">
          {confirm ? (
            <>
              <span className="small-print">
                Open a terminal window and run <code>{cli.loginCommand}</code>? You finish signing in there, usually in your browser.
              </span>
              <button type="button" className="small primary-btn" onClick={signIn}>
                <Terminal size={14} /> Open terminal
              </button>
              <button type="button" className="ghost small" onClick={() => setConfirm(false)}>
                Cancel
              </button>
            </>
          ) : (
            <button type="button" className="small primary-btn" onClick={() => setConfirm(true)}>
              <LogIn size={14} /> {cli.id === "opencode" ? "Connect NVIDIA" : "Sign in"}
            </button>
          )}
        </div>
      )}
      {waiting && (
        <div className="setup-actions" role="status">
          <Loader2 size={14} className="spin" />
          {waiting.opened ? (
            <span className="small-print">Finish signing in in the terminal window. This updates by itself.</span>
          ) : (
            <span className="small-print">
              Couldn't open a terminal here. Run this yourself, then wait: <CopyCommand command={waiting.command} />
            </span>
          )}
          <button type="button" className="ghost small" onClick={stopWaiting}>
            Stop waiting
          </button>
        </div>
      )}
      {error && (
        <p className="notice" role="alert">
          {error}
        </p>
      )}
    </li>
  );
}

function InstallStep({ state, clis, reload }: any) {
  const install = state.install || {};
  const found = clis.filter((c: any) => c.state !== "missing").map((c: any) => c.id);
  const [hosts, setHosts] = useState<string[]>(found);
  const [busy, setBusy] = useState("");
  const [result, setResult] = useState<any>(null);
  const [error, setError] = useState("");
  useEffect(() => setHosts((h) => (h.length ? h : found)), [found.join()]);
  const go = (opts: any) => {
    setBusy(opts.dryRun ? "preview" : "install");
    setError("");
    post("/setup/install", { hosts, ...opts })
      .then((r) => {
        setResult(r);
        if (!r.dryRun && r.ok) reload();
      }, (e) => setError(e.message))
      .finally(() => setBusy(""));
  };
  if (!install.available)
    return (
      <p className="notice" role="alert">
        The agent-team template is not available in this copy of Mission Control, so team skills cannot be installed here. Reinstall <code>agent-team-mission-control</code> or start Mission Control from a clone of the template repository.
      </p>
    );
  const toggle = (h: string) => setHosts(hosts.includes(h) ? hosts.filter((x) => x !== h) : [...hosts, h]);
  const updateAvailable = Boolean(install.updateAvailable);
  const versionDiff =
    install.installedVersion && install.bundledVersion
      ? `${install.installedVersion} → ${install.bundledVersion}`
      : install.bundledVersion
        ? `v${install.bundledVersion}`
        : "";
  return (
    <>
      <div className="setup-install-meta">
        {install.root && (
          <p className="muted small-print">
            Installs from: <code>{install.root}</code>
          </p>
        )}
        {install.source === "bundled" && (
          <p className="muted small-print">
            Copies the team template to <code>~/.agents/agent-team-template</code>
          </p>
        )}
        <p className="muted small-print">
          Links the team skills into each host and adds a marked rules block to its global rules file. Text outside the block is never changed, and you can remove it any time from Settings.
        </p>
      </div>
      {updateAvailable && (
        <p className="notice info" role="status">
          A newer version of the team skills is bundled{versionDiff ? ` (${versionDiff})` : ""}. Update to refresh your template and skill links.
        </p>
      )}
      <fieldset className="setup-hosts">
        <legend className="small-print">Set up these hosts</legend>
        {Object.keys(HOST_NAMES).map((h) => {
          const cli = clis.find((c: any) => c.id === h);
          return (
            <label key={h} className="setup-check">
              <input type="checkbox" checked={hosts.includes(h)} onChange={() => toggle(h)} />
              <span>
                {HOST_NAMES[h]}
                {install.rules?.[h] && <small className="muted"> · rules installed</small>}
                {cli?.state === "missing" && <small className="muted"> · not installed</small>}
              </span>
            </label>
          );
        })}
      </fieldset>
      <div className="setup-actions">
        <button type="button" className="small primary-btn" disabled={!!busy || !hosts.length} onClick={() => go({ dryRun: false })}>
          {busy === "install" ? <Loader2 size={14} className="spin" /> : <PackageCheck size={14} />}{" "}
          {updateAvailable ? (versionDiff ? `Update team skills (${versionDiff})` : "Update team skills") : "Install skills"}
        </button>
        <button type="button" className="small" disabled={!!busy || !hosts.length} onClick={() => go({ dryRun: true })}>
          {busy === "preview" ? <Loader2 size={14} className="spin" /> : null} Preview changes
        </button>
      </div>
      {result && !result.ok && result.needsReplace && (
        <div className="setup-actions">
          <span className="notice" role="alert">
            Some skill folders already exist and aren't links.
          </span>
          <button type="button" className="small" disabled={!!busy} onClick={() => go({ dryRun: false, replace: true })}>
            Replace them (backed up first)
          </button>
        </div>
      )}
      {result && (
        <p className={"notice" + (result.ok ? " ok" : "")} role={result.ok ? "status" : "alert"}>
          {result.ok && <Check size={14} />}{" "}
          {result.dryRun
            ? result.ok
              ? "Preview only. Nothing was written:"
              : "The preview found a problem:"
            : result.ok
              ? "Installed. Restart your hosts so they load the new skills."
              : "Install stopped:"}
        </p>
      )}
      <Output text={result?.output} />
      {error && (
        <p className="notice" role="alert">
          {error}
        </p>
      )}
    </>
  );
}

function RoutesStep({
  providers,
  onReady,
  onGoConnect,
}: {
  providers: string[];
  onReady: (ready: boolean) => void;
  onGoConnect: () => void;
}) {
  const [plan, setPlan] = useState<any>(null);
  const [error, setError] = useState("");
  const [saved, setSaved] = useState<any>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    let active = true;
    setPlan(null);
    setSaved(null);
    setError("");
    post("/setup/routes", { providers }).then(
      (p) => {
        if (!active) return;
        setPlan(p);
        onReady(Boolean(p?.usable?.length && p?.changes?.length === 0));
      },
      (e) => {
        if (!active) return;
        setError(e.message);
        onReady(false);
      },
    );
    return () => {
      active = false;
    };
  }, [providers.join()]);
  const save = () => {
    setBusy(true);
    setError("");
    post("/setup/routes", { providers, write: true })
      .then((r) => {
        setSaved(r);
        onReady(true);
      }, (e) => setError(e.message))
      .finally(() => setBusy(false));
  };
  if (error)
    return (
      <p className="notice" role="alert">
        {error}
      </p>
    );
  if (!plan)
    return (
      <p className="empty-line" role="status">
        <Loader2 size={14} className="spin" /> Reading advisor routes…
      </p>
    );
  if (!plan.usable.length)
    return (
      <p className="notice" role="status">
        Sign in to at least one of Claude Code, Codex or Antigravity first. Advisors are other hosts' CLIs, so they need a subscription that's signed in.{" "}
        <button type="button" className="link" onClick={onGoConnect}>
          Back to step 1
        </button>
      </p>
    );
  return (
    <div className="setup-substep">
      <h3 className="setup-substep-title">Advisor routes</h3>
      <p className="muted small-print">
        Each advisor role tries a chain of providers. Using: {plan.usable.map((p: string) => HOST_NAMES[p]).join(", ")}.{" "}
        {plan.usable.length < 2 && "With one subscription, advisors only run when you coordinate from a different host."}
      </p>
      {plan.changes.length === 0 ? (
        <p className="notice ok" role="status">
          <Check size={14} /> Every role already uses signed-in providers. Nothing to change.
        </p>
      ) : (
        <>
          <ul className="setup-list">
            {plan.changes.map((c: any) => (
              <li key={c.role}>
                <b>{c.role}</b> <span className="muted">skips {c.removed.map((p: string) => HOST_NAMES[p] || p).join(", ")} (not signed in)</span>
              </li>
            ))}
          </ul>
          <div className="setup-actions">
            <button type="button" className="small primary-btn" disabled={busy || !!saved} onClick={save}>
              {busy ? <Loader2 size={14} className="spin" /> : <Route size={14} />} Save routes
            </button>
            <span className="muted small-print">
              Writes <code>{plan.target}</code>
              {plan.modelsFile ? " and keeps the old one as models.json.bak" : ""}. You can change it later on the Models page, Routing tab.
            </span>
          </div>
        </>
      )}
      {saved && (
        <p className="notice ok" role="status">
          <Check size={14} /> Saved to {saved.models_file}.
        </p>
      )}
    </div>
  );
}

function CoordinatorStep({ clis, initial, installed, onChecked }: any) {
  const options = clis.filter((c: any) => c.state === "ok");
  const [pick, setPick] = useState(initial || options[0]?.id || "");
  const [busy, setBusy] = useState("");
  const [result, setResult] = useState<any>(null);
  const [confirmLive, setConfirmLive] = useState(false);
  const [error, setError] = useState("");
  useEffect(() => {
    if (!pick && options[0]) setPick(options[0].id);
  }, [options.length]);
  const go = (live: boolean) => {
    setConfirmLive(false);
    setBusy(live ? "live" : "dry");
    setError("");
    setResult(null);
    post("/setup/coordinator", { coordinator: pick, live })
      .then((r) => {
        setResult(r);
        if (r.ok) onChecked(pick);
      }, (e) => setError(e.message))
      .finally(() => setBusy(""));
  };
  if (!options.length) return <p className="muted small-print">Sign in to a host first.</p>;
  return (
    <div className="setup-substep">
      <h3 className="setup-substep-title">Your main host</h3>
      <p className="muted small-print">
        The coordinator is the host you usually chat in. It runs the workflow and never calls its own provider as an advisor. You can coordinate from any host later; this is just to test one.
      </p>
      <div className="setup-hosts" role="radiogroup" aria-label="Coordinator">
        {options.map((c: any) => (
          <label key={c.id} className="setup-check">
            <input type="radio" name="coordinator" checked={pick === c.id} onChange={() => setPick(c.id)} />
            <span>{c.name}</span>
          </label>
        ))}
      </div>
      {!installed && (
        <p className="notice" role="status">
          Install the team skills in step 2 first: the check runs the installed <code>advisor.py</code>.
        </p>
      )}
      <div className="setup-actions">
        <button type="button" className="small" disabled={!!busy || !pick || !installed} onClick={() => go(false)}>
          {busy === "dry" ? <Loader2 size={14} className="spin" /> : null} Show advisor routes
        </button>
        {confirmLive ? (
          <>
            <span className="small-print">This sends one short message to the first advisor in line and uses a little of its usage.</span>
            <button type="button" className="small primary-btn" onClick={() => go(true)}>
              Send it
            </button>
            <button type="button" className="ghost small" onClick={() => setConfirmLive(false)}>
              Cancel
            </button>
          </>
        ) : (
          <button type="button" className="small primary-btn" disabled={!!busy || !pick || !installed} onClick={() => setConfirmLive(true)}>
            {busy === "live" ? <Loader2 size={14} className="spin" /> : <Sparkles size={14} />} Send a test call
          </button>
        )}
      </div>
      {busy === "live" && (
        <p className="muted small-print" role="status">
          Waiting for the advisor. This can take a minute or two.
        </p>
      )}
      {result && (
        <p className={"notice" + (result.ok ? " ok" : "")} role={result.ok ? "status" : "alert"}>
          {result.ok ? <Check size={14} /> : <TriangleAlert size={14} />}{" "}
          {result.ok
            ? result.live
              ? "An advisor answered. The workflow works."
              : "These advisors will be tried, in this order:"
            : result.verdict === "none-left"
              ? "No advisor was left to answer: each one failed or hit its limit. Check your sign-ins in step 1."
              : `The check failed (exit ${result.exit}).`}
        </p>
      )}
      <Output text={result?.output} />
      {error && (
        <p className="notice" role="alert">
          {error}
        </p>
      )}
    </div>
  );
}

function PersonalizeStep({ settings, setSettings, hasTemplate }: any) {
  const [path, setPath] = useState("");
  const [project, setProject] = useState<any>(null);
  const [busy, setBusy] = useState("");
  const [toggleError, setToggleError] = useState("");
  const runProject = (dryRun: boolean, force = false) => {
    setBusy(dryRun ? "preview" : "project");
    post("/setup/project", { path, dryRun, force })
      .then(setProject, (e) => setProject({ error: e.message }))
      .finally(() => setBusy(""));
  };
  return (
    <div className="setup-extras">
      <section>
        <label className="toggle">
          <input
            type="checkbox"
            checked={!!settings?.readMessages}
            onChange={(e) => {
              setToggleError("");
              post("/settings", { readMessages: e.target.checked }).then(setSettings, (err) => setToggleError(err.message));
            }}
          />
          <span>
            <b>Learn from my corrections</b>
            <small className="muted">
              Lets Mission Control read your own messages in agent logs on this machine, to find corrections you repeat and draft rules for them. Nothing is sent anywhere. Off by default.
            </small>
          </span>
        </label>
        {toggleError && (
          <p className="notice" role="alert">
            {toggleError}
          </p>
        )}
      </section>
      {hasTemplate && (
        <section>
          <b>
            <FolderGit2 size={14} /> Set up a project
          </b>
          <small className="muted">Adds AGENTS.md, CLAUDE.md and .agents/skills.json to a repository, fitted to its stack. Existing files are kept.</small>
          <div className="rule-edit">
            <input type="text" placeholder="C:\path\to\repo or ~/code/app" value={path} onChange={(e) => setPath(e.target.value)} aria-label="Project folder" />
            <button type="button" className="small" disabled={!!busy || !path.trim()} onClick={() => runProject(true)}>
              {busy === "preview" ? <Loader2 size={14} className="spin" /> : null} Preview
            </button>
            <button type="button" className="small primary-btn" disabled={!!busy || !path.trim() || !project?.dryRun || !project?.ok} onClick={() => runProject(false)}>
              {busy === "project" ? <Loader2 size={14} className="spin" /> : null} Apply
            </button>
          </div>
          {project?.error && (
            <p className="notice" role="alert">
              {project.error}
            </p>
          )}
          {project && !project.error && (
            <p className={"notice" + (project.ok ? " ok" : "")} role={project.ok ? "status" : "alert"}>
              {project.ok ? <Check size={14} /> : null} {project.dryRun ? "Preview only. Nothing was written:" : project.ok ? "Project set up." : "It stopped:"}
            </p>
          )}
          <Output text={project?.output} />
        </section>
      )}
    </div>
  );
}

export function SetupPage({ goto, onDone, onChanged }: { goto: (v: string) => void; onDone?: () => void; onChanged?: () => void }) {
  const [state, setState] = useState<any>(null);
  const [settings, setSettings] = useState<any>(null);
  const [error, setError] = useState("");
  const [routesReady, setRoutesReady] = useState(false);
  const [checked, setChecked] = useState(false);
  const [step, setStep] = useState<number>(0);
  const [initialized, setInitialized] = useState(false);
  const [finished, setFinished] = useState(false);
  const [savingDone, setSavingDone] = useState(false);
  const headingRef = useRef<HTMLHeadingElement>(null);
  const shouldFocus = useRef(false);

  const load = () =>
    fetch("/setup")
      .then((r) => r.json())
      .then((d) => {
        if (d.error) setError(d.error);
        else {
          setState(d);
          if (d?.setup?.coordinator) setChecked(true);
        }
      }, () => setError("Could not check this computer."));

  useEffect(() => {
    load();
    fetch("/settings")
      .then((r) => r.json())
      .then(setSettings, () => {});
  }, []);

  // Pick initial step once /setup has loaded: stored step if valid, else update step or first incomplete step.
  useEffect(() => {
    if (!state || initialized) return;
    const stored = readStoredStep();
    // An update waiting wins over the stored step: the sidebar's "Update skills" opens step 2.
    if (state.install?.updateAvailable) {
      setStep(1);
    } else if (stored !== null) {
      setStep(stored);
    } else {
      const signed = (state.clis || []).filter((c: any) => c.state === "ok" && SUBS.includes(c.id));
      const s1 = signed.length > 0;
      const s2 = Boolean(state.install?.skills);
      const s3 = Boolean(state.setup?.coordinator);
      if (!s1) setStep(0);
      else if (!s2) setStep(1);
      else if (!s3) setStep(2);
      else setStep(3);
    }
    setInitialized(true);
  }, [state, initialized]);

  // Step 3 counts as done on load too (not only once its card has mounted): preview the routes
  // for the signed-in subscriptions, which writes nothing.
  const loadedSubs = (state?.clis || []).filter((c: any) => c.state === "ok" && SUBS.includes(c.id)).map((c: any) => c.id).join();
  useEffect(() => {
    if (!loadedSubs) return setRoutesReady(false);
    let active = true;
    post("/setup/routes", { providers: loadedSubs.split(",") }).then(
      (p) => active && setRoutesReady(Boolean(p?.usable?.length && p?.changes?.length === 0)),
      () => {},
    );
    return () => {
      active = false;
    };
  }, [loadedSubs, state?.install?.skills]);

  useEffect(() => {
    if (!shouldFocus.current) return;
    shouldFocus.current = false;
    headingRef.current?.focus();
  }, [step, finished]);

  const goStep = (next: number) => {
    const clamped = Math.max(0, Math.min(STEPS.length - 1, next));
    shouldFocus.current = true;
    setFinished(false);
    setStep(clamped);
    writeStoredStep(clamped);
    window.scrollTo({ top: 0, behavior: "instant" as ScrollBehavior });
  };

  const updateCli = (c: any) => setState((s: any) => ({ ...s, clis: s.clis.map((x: any) => (x.id === c.id ? c : x)) }));

  const finishMode = (mode: "full" | "dashboard") => {
    setSavingDone(true);
    setError("");
    post("/setup/done", { mode })
      .then(
        () => {
          writeStoredStep(null);
          onDone?.();
          if (mode === "dashboard") {
            goto("report");
          } else {
            shouldFocus.current = true;
            setFinished(true);
            window.scrollTo({ top: 0, behavior: "instant" as ScrollBehavior });
          }
        },
        (e) => setError(e.message),
      )
      .finally(() => setSavingDone(false));
  };

  if (!state)
    return (
      <div className="setup-page">
        <p className="empty-line" role={error ? "alert" : "status"}>
          {error || (
            <>
              <Loader2 size={14} className="spin" /> Looking for agent CLIs on this computer…
            </>
          )}
        </p>
      </div>
    );

  const signedIn = (state.clis || []).filter((c: any) => c.state === "ok");
  const subs = signedIn.map((c: any) => c.id).filter((id: string) => SUBS.includes(id));
  const installed = Boolean(state.install?.skills);
  const stepDone = [subs.length > 0, installed, routesReady && checked, true];
  const isFirstRun = !state.setup?.completedAt;
  const activeStep = STEPS[step];
  const ActiveIcon = activeStep.icon;

  const summaryItems = [
    {
      label: "Connect your agents",
      detail: subs.length ? signedIn.map((c: any) => c.name).join(", ") : "No signed-in agent CLI yet",
      ready: stepDone[0],
      stepIndex: 0,
    },
    {
      label: "Install team skills",
      detail: installed
        ? state.install?.updateAvailable
          ? "Installed (update available)"
          : "Skills and rules linked"
        : "Not installed yet",
      ready: stepDone[1],
      stepIndex: 1,
    },
    {
      label: "Advisor routes & main host",
      detail: stepDone[2] ? "Routes matched and coordinator checked" : "Not tested yet",
      ready: stepDone[2],
      stepIndex: 2,
    },
    {
      label: "Learn from corrections",
      detail: settings?.readMessages ? "Enabled" : "Off by default",
      ready: Boolean(settings?.readMessages),
      stepIndex: 3,
    },
  ];
  const readyItems = summaryItems.filter((i) => i.ready);
  const skippedItems = summaryItems.filter((i) => !i.ready);

  return (
    <div className="setup-page">
      <PageHeader
        title="Set up"
        subtitle="Connect the agent CLIs on this computer and install the team workflow. Each step says what it changes before it changes it, and you can come back here any time from Settings."
        actions={
          isFirstRun && !finished ? (
            <button type="button" className="ghost small" disabled={savingDone} onClick={() => finishMode("dashboard")}>
              {savingDone ? <Loader2 size={14} className="spin" /> : null} Use dashboard only
            </button>
          ) : undefined
        }
      />

      <nav className="setup-stepper" aria-label="Setup steps">
        <ol>
          {STEPS.map((s, i) => {
            const isActive = !finished && step === i;
            const isDone = stepDone[i];
            return (
              <li key={s.id} className={(isActive ? "active " : "") + (isDone ? "done" : "")}>
                <button type="button" aria-current={isActive ? "step" : undefined} onClick={() => goStep(i)}>
                  <span className="step-num" aria-hidden="true">
                    {isDone ? <Check size={13} /> : i + 1}
                  </span>
                  <span className="setup-stepper-label">{s.title}</span>
                  {isDone && <span className="sr-only"> (done)</span>}
                </button>
              </li>
            );
          })}
        </ol>
        {!finished && (
          <p className="setup-stepper-caption muted small-print" aria-hidden="true">
            Step {step + 1} of {STEPS.length} — {activeStep.title}
          </p>
        )}
      </nav>

      {finished ? (
        <section className="card setup-step setup-step-card setup-finish-card">
          <h2 ref={headingRef} tabIndex={-1} className="card-title setup-step-heading">
            <CheckCircle2 size={18} className="tone-good" aria-hidden="true" /> Setup complete
          </h2>
          <p className="muted small-print setup-step-desc">
            You can revisit any step later from Settings → Setup.
          </p>
          <div className="setup-finish-lists">
            <div className="setup-finish-group">
              <h3>Ready</h3>
              {readyItems.length ? (
                <ul className="setup-list">
                  {readyItems.map((item) => (
                    <li key={item.label}>
                      <Check size={14} className="tone-good" aria-hidden="true" />
                      <b>{item.label}</b>
                      <span className="muted">{item.detail}</span>
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="muted small-print">No steps completed yet.</p>
              )}
            </div>
            {skippedItems.length > 0 && (
              <div className="setup-finish-group">
                <h3>Skipped</h3>
                <ul className="setup-list">
                  {skippedItems.map((item) => (
                    <li key={item.label}>
                      <Circle size={12} className="muted" aria-hidden="true" />
                      <b>{item.label}</b>
                      <span className="muted">{item.detail}</span>
                      <button type="button" className="ghost small push" onClick={() => goStep(item.stepIndex)}>
                        Set up
                      </button>
                    </li>
                  ))}
                </ul>
              </div>
            )}
          </div>
          <div className="setup-actions setup-finish-actions">
            <button type="button" className="small primary-btn" onClick={() => goto("report")}>
              Open Report
            </button>
            <button type="button" className="small" onClick={() => goto("projects")}>
              Add a project
            </button>
            <button type="button" className="small" onClick={() => goto("skills")}>
              Skills
            </button>
          </div>
        </section>
      ) : (
        <>
          <section className={"card setup-step setup-step-card" + (stepDone[step] ? " done" : "")}>
            <h2 ref={headingRef} tabIndex={-1} className="card-title setup-step-heading">
              <span className="step-num" aria-hidden="true">
                {stepDone[step] ? <Check size={14} /> : step + 1}
              </span>
              <ActiveIcon size={16} aria-hidden="true" /> {activeStep.title}
              {stepDone[step] && <span className="sr-only"> (done)</span>}
            </h2>
            <p className="muted small-print setup-step-desc">{activeStep.description}</p>

            {step === 0 && (
              <>
                <PrereqStrip prereqs={state.prereqs || []} />
                <p className="muted small-print">
                  {signedIn.length} of {(state.clis || []).length} connected. One host is enough to start; two or more give you reviews from a different model family and failover when one hits its limit.
                </p>
                <ul className="setup-clis">
                  {(state.clis || []).map((c: any) => (
                    <CliRow key={c.id} cli={c} onUpdate={updateCli} />
                  ))}
                </ul>
              </>
            )}

            {step === 1 && (
              <InstallStep
                state={state}
                clis={state.clis || []}
                reload={() => {
                  load();
                  onChanged?.();
                }}
              />
            )}

            {step === 2 && (
              <>
                <RoutesStep providers={subs} onReady={setRoutesReady} onGoConnect={() => goStep(0)} />
                <hr className="setup-divider" />
                <CoordinatorStep
                  clis={state.clis || []}
                  initial={state.setup?.coordinator}
                  installed={installed}
                  onChecked={() => setChecked(true)}
                />
              </>
            )}

            {step === 3 && <PersonalizeStep settings={settings} setSettings={setSettings} hasTemplate={Boolean(state.install?.available)} />}
          </section>

          {error && (
            <p className="notice" role="alert">
              {error}
            </p>
          )}

          <div className="save-bar dirty setup-footer">
            {step > 0 && (
              <button type="button" className="ghost small setup-footer-back" onClick={() => goStep(step - 1)}>
                <ArrowLeft size={14} aria-hidden="true" /> Back
              </button>
            )}
            <div className="setup-footer-right">
              {!stepDone[step] && step < STEPS.length - 1 && (
                <button type="button" className="ghost small" onClick={() => goStep(step + 1)}>
                  Skip for now
                </button>
              )}
              {step < STEPS.length - 1 ? (
                <button type="button" className="small primary-btn" onClick={() => goStep(step + 1)}>
                  Continue <ArrowRight size={14} aria-hidden="true" />
                </button>
              ) : (
                <button type="button" className="small primary-btn" disabled={savingDone} onClick={() => finishMode("full")}>
                  {savingDone ? <Loader2 size={14} className="spin" /> : <Check size={14} />} Finish setup
                </button>
              )}
            </div>
          </div>
        </>
      )}
    </div>
  );
}
