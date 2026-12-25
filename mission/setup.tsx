import React, { useEffect, useRef, useState } from "react";
import { Check, Loader2, Terminal, Copy, ExternalLink, RefreshCw, TriangleAlert, KeyRound, FolderGit2, Route, Users, PackageCheck, Cpu, LogIn, CircleDashed, Sparkles } from "lucide-react";

// First-run setup (GET /setup, POST /setup/*): find the agent CLIs, sign in, install the team
// skills and rules, write advisor routes, check the coordinator, and a few optional extras.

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
  return <pre className="setup-output">{text.trim()}</pre>;
}

function Step({ n, title, icon: Icon, done, optional, children }: any) {
  return (
    <li className={"card setup-step" + (done ? " done" : "")}>
      <h2 className="card-title">
        <span className="step-num" aria-hidden="true">
          {done ? <Check size={14} /> : n}
        </span>
        <Icon size={16} /> {title}
        {optional && <small>Optional</small>}
        {done && <span className="sr-only">(done)</span>}
      </h2>
      {children}
    </li>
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
        <div className="setup-actions" aria-live="polite">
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
      {error && <p className="notice">{error}</p>}
    </li>
  );
}

function InstallStep({ state, clis, reload }: any) {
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
  if (!state.install.available)
    return <p className="muted small-print">This copy of Mission Control came without the agent-team template, so there are no skills to install. Clone the template and start Mission Control from its <code>mission</code> folder to do this step.</p>;
  const toggle = (h: string) => setHosts(hosts.includes(h) ? hosts.filter((x) => x !== h) : [...hosts, h]);
  return (
    <>
      <p className="muted small-print">
        Links the team skills into each host and adds a marked rules block to its global rules file. Text outside the block is never changed, and <code>install.py --uninstall</code> takes it all back out.
      </p>
      <fieldset className="setup-hosts">
        <legend className="small-print">Set up these hosts</legend>
        {Object.keys(HOST_NAMES).map((h) => {
          const cli = clis.find((c: any) => c.id === h);
          return (
            <label key={h} className="setup-check">
              <input type="checkbox" checked={hosts.includes(h)} onChange={() => toggle(h)} />
              <span>
                {HOST_NAMES[h]}
                {state.install.rules?.[h] && <small className="muted"> · rules installed</small>}
                {cli?.state === "missing" && <small className="muted"> · not installed</small>}
              </span>
            </label>
          );
        })}
      </fieldset>
      <div className="setup-actions">
        <button type="button" className="small" disabled={!!busy || !hosts.length} onClick={() => go({ dryRun: true })}>
          {busy === "preview" ? <Loader2 size={14} className="spin" /> : null} Preview changes
        </button>
        <button type="button" className="small primary-btn" disabled={!!busy || !hosts.length} onClick={() => go({ dryRun: false })}>
          {busy === "install" ? <Loader2 size={14} className="spin" /> : <PackageCheck size={14} />} {state.install.skills ? "Install again" : "Install"}
        </button>
      </div>
      {result && !result.ok && result.needsReplace && (
        <div className="setup-actions">
          <span className="notice">Some skill folders already exist and aren't links.</span>
          <button type="button" className="small" disabled={!!busy} onClick={() => go({ dryRun: false, replace: true })}>
            Replace them (backed up first)
          </button>
        </div>
      )}
      {result && (
        <p className={"notice" + (result.ok ? " ok" : "")} role="status">
          {result.ok && <Check size={14} />} {result.dryRun ? (result.ok ? "Preview only. Nothing was written:" : "The preview found a problem:") : result.ok ? "Installed. Restart your hosts so they load the new skills." : "Install stopped:"}
        </p>
      )}
      <Output text={result?.output} />
      {error && <p className="notice">{error}</p>}
    </>
  );
}

function RoutesStep({ providers, onSaved }: { providers: string[]; onSaved: () => void }) {
  const [plan, setPlan] = useState<any>(null);
  const [error, setError] = useState("");
  const [saved, setSaved] = useState<any>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    setPlan(null);
    setError("");
    post("/setup/routes", { providers }).then(setPlan, (e) => setError(e.message));
  }, [providers.join()]);
  const save = () => {
    setBusy(true);
    post("/setup/routes", { providers, write: true })
      .then((r) => {
        setSaved(r);
        onSaved();
      }, (e) => setError(e.message))
      .finally(() => setBusy(false));
  };
  if (error) return <p className="notice">{error}</p>;
  if (!plan) return <p className="empty-line"><Loader2 size={14} className="spin" /> Reading advisor routes…</p>;
  if (!plan.usable.length)
    return <p className="notice">Sign in to at least one of Claude Code, Codex or Antigravity above. Advisors are other hosts' CLIs, so they need a subscription that's signed in.</p>;
  return (
    <>
      <p className="muted small-print">
        Each advisor role tries a chain of providers. Using: {plan.usable.map((p: string) => HOST_NAMES[p]).join(", ")}.{" "}
        {plan.usable.length < 2 && "With one subscription, advisors only run when you coordinate from a different host."}
      </p>
      {plan.changes.length === 0 ? (
        <p className="notice ok">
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
              {plan.modelsFile ? " and keeps the old one as models.json.bak" : ""}. You can change it later on the Advisors page.
            </span>
          </div>
        </>
      )}
      {saved && (
        <p className="notice ok" role="status">
          <Check size={14} /> Saved to {saved.models_file}.
        </p>
      )}
    </>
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
    <>
      <p className="muted small-print">The coordinator is the host you usually chat in. It runs the workflow and never calls its own provider as an advisor. You can coordinate from any host later; this is just to test one.</p>
      <div className="setup-hosts" role="radiogroup" aria-label="Coordinator">
        {options.map((c: any) => (
          <label key={c.id} className="setup-check">
            <input type="radio" name="coordinator" checked={pick === c.id} onChange={() => setPick(c.id)} />
            <span>{c.name}</span>
          </label>
        ))}
      </div>
      {!installed && <p className="notice">Install the skills first: the check runs the installed advisor.py.</p>}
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
      {busy === "live" && <p className="muted small-print">Waiting for the advisor. This can take a minute or two.</p>}
      {result && (
        <p className={"notice" + (result.ok ? " ok" : "")} role="status">
          {result.ok ? <Check size={14} /> : <TriangleAlert size={14} />}{" "}
          {result.ok
            ? result.live
              ? "An advisor answered. The workflow works."
              : "These advisors will be tried, in this order:"
            : result.verdict === "none-left"
              ? "No advisor was left to answer: each one failed or hit its limit. Check the sign-ins above."
              : `The check failed (exit ${result.exit}).`}
        </p>
      )}
      <Output text={result?.output} />
      {error && <p className="notice">{error}</p>}
    </>
  );
}

function ExtrasStep({ settings, setSettings, hasTemplate }: any) {
  const [key, setKey] = useState("");
  const [keyState, setKeyState] = useState<any>(null);
  const [path, setPath] = useState("");
  const [project, setProject] = useState<any>(null);
  const [busy, setBusy] = useState("");
  const saveKey = () => {
    setBusy("key");
    post("/setup/paid-key", { key })
      .then(() => {
        setKey("");
        setKeyState({ ok: true });
      }, (e) => setKeyState({ error: e.message }))
      .finally(() => setBusy(""));
  };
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
            onChange={(e) => post("/settings", { readMessages: e.target.checked }).then(setSettings, () => {})}
          />
          <span>
            <b>Learn from my corrections</b>
            <small className="muted">Lets Mission Control read your own messages in agent logs on this machine, to find corrections you repeat and draft rules for them. Nothing is sent anywhere. Off by default.</small>
          </span>
        </label>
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
              Apply
            </button>
          </div>
          {project?.error && <p className="notice">{project.error}</p>}
          {project && !project.error && (
            <p className={"notice" + (project.ok ? " ok" : "")}>
              {project.ok ? <Check size={14} /> : null} {project.dryRun ? "Preview only. Nothing was written:" : project.ok ? "Project set up." : "It stopped:"}
            </p>
          )}
          <Output text={project?.output} />
        </section>
      )}
      {hasTemplate && (
        <section>
          <b>
            <KeyRound size={14} /> Paid fallback key
          </b>
          <small className="muted">
            An Anthropic API key, used only when every other subscription has hit its limit and the coordinator asks for it. Stored encrypted on this machine (Windows DPAPI or macOS Keychain); Mission Control never shows it again.
          </small>
          <div className="rule-edit">
            <input type="password" autoComplete="off" placeholder="sk-ant-…" value={key} onChange={(e) => setKey(e.target.value)} aria-label="Anthropic API key" />
            <button type="button" className="small" disabled={!!busy || !key.trim()} onClick={saveKey}>
              {busy === "key" ? <Loader2 size={14} className="spin" /> : null} Save key
            </button>
          </div>
          {keyState?.ok && (
            <p className="notice ok">
              <Check size={14} /> Key saved.
            </p>
          )}
          {keyState?.error && <p className="notice">{keyState.error}</p>}
        </section>
      )}
    </div>
  );
}

export function SetupPage({ goto }: { goto: (v: string) => void }) {
  const [state, setState] = useState<any>(null);
  const [settings, setSettings] = useState<any>(null);
  const [error, setError] = useState("");
  const [routesSaved, setRoutesSaved] = useState(false);
  const [checked, setChecked] = useState(false);
  const load = () =>
    fetch("/setup")
      .then((r) => r.json())
      .then((d) => (d.error ? setError(d.error) : setState(d)), () => setError("Could not check this computer."));
  useEffect(() => {
    load();
    fetch("/settings")
      .then((r) => r.json())
      .then(setSettings, () => {});
  }, []);
  const updateCli = (c: any) => setState((s: any) => ({ ...s, clis: s.clis.map((x: any) => (x.id === c.id ? c : x)) }));
  const finish = () => post("/setup/done").then(() => goto("report"), (e) => setError(e.message));
  if (!state)
    return (
      <div className="setup-page">
        <p className="empty-line">{error || (<><Loader2 size={14} className="spin" /> Looking for agent CLIs on this computer…</>)}</p>
      </div>
    );
  const signedIn = state.clis.filter((c: any) => c.state === "ok");
  const subs = signedIn.map((c: any) => c.id).filter((id: string) => SUBS.includes(id));
  const prereqOk = state.prereqs.every((p: any) => p.state !== "missing");
  const installed = state.install.skills;
  return (
    <div className="setup-page">
      <div className="session-header">
        <div className="title-row">
          <h1>Set up</h1>
        </div>
        <p className="meta-row">Connect the agent CLIs on this computer and install the team workflow. Each step says what it changes before it changes it, and you can come back here any time from Settings.</p>
      </div>
      <ol className="setup-steps">
        <Step n={1} title="This computer" icon={Cpu} done={prereqOk}>
          <ul className="setup-list">
            {state.prereqs.map((p: any) => (
              <li key={p.id}>
                <span className={"setup-badge " + (STATE[p.state] || STATE.warn)[1]}>{p.state === "ok" ? <Check size={12} /> : p.state === "missing" ? "Missing" : "Check"}</span> <b>{p.name}</b> <span className="muted">{p.detail}</span>
                {p.docs && p.state !== "ok" && (
                  <a className="small-link" href={p.docs} target="_blank" rel="noreferrer">
                    Download <ExternalLink size={12} />
                  </a>
                )}
              </li>
            ))}
          </ul>
        </Step>
        <Step n={2} title="Agent CLIs" icon={Terminal} done={subs.length > 0}>
          <p className="muted small-print">
            {signedIn.length} of {state.clis.length} connected. One host is enough to start; two or more give you reviews from a different model family and failover when one hits its limit.
          </p>
          <ul className="setup-clis">
            {state.clis.map((c: any) => (
              <CliRow key={c.id} cli={c} onUpdate={updateCli} />
            ))}
          </ul>
        </Step>
        <Step n={3} title="Install skills and rules" icon={PackageCheck} done={installed}>
          <InstallStep state={state} clis={state.clis} reload={load} />
        </Step>
        <Step n={4} title="Advisor routes" icon={Route} done={routesSaved}>
          <RoutesStep providers={subs} onSaved={() => setRoutesSaved(true)} />
        </Step>
        <Step n={5} title="Your main host" icon={Users} done={checked}>
          <CoordinatorStep clis={state.clis} initial={state.setup?.coordinator} installed={installed} onChecked={() => setChecked(true)} />
        </Step>
        <Step n={6} title="Extras" icon={CircleDashed} optional>
          <ExtrasStep settings={settings} setSettings={setSettings} hasTemplate={state.install.available} />
        </Step>
      </ol>
      {error && <p className="notice">{error}</p>}
      <div className="save-bar dirty setup-finish">
        <span className="muted">{state.setup?.completedAt ? "Setup was finished before. Change anything you like." : "You can skip steps and come back later."}</span>
        <button type="button" className="small primary-btn" onClick={finish}>
          <Check size={14} /> {state.setup?.completedAt ? "Done" : "Finish setup"}
        </button>
      </div>
    </div>
  );
}
