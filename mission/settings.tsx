import React, { useEffect, useState } from "react";
import { X, Bell, ShieldCheck, Route, Send, Loader2, Check, Wrench, KeyRound } from "lucide-react";
import { Modal } from "./shell";

// Settings (GET/POST /settings): notifications, reading your messages for learned
// rules, and auto-routing advisors around usage limits.

async function save(patch: any) {
  const r = await fetch("/settings", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(patch) });
  const d = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(d.error || "Could not save");
  return d;
}

function Toggle({ label, help, checked, onChange, disabled }: any) {
  return (
    <label className="toggle">
      <input type="checkbox" checked={!!checked} disabled={disabled} onChange={(e) => onChange(e.target.checked)} />
      <span>
        <b>{label}</b>
        {help && <small className="muted">{help}</small>}
      </span>
    </label>
  );
}

function UrlField({ label, help, current, onSave }: { label: string; help: string; current: string; onSave: (v: string) => Promise<any> }) {
  const [v, setV] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const go = (value: string) => {
    setBusy(true);
    setError("");
    onSave(value)
      .then(() => setV(""))
      .catch((e) => setError(e.message))
      .finally(() => setBusy(false));
  };
  return (
    <div className="url-field">
      <b>{label}</b>
      <small className="muted">{help}</small>
      {current ? (
        <p className="notice ok">
          <Check size={14} /> Set: <code>{current}</code>
          <button type="button" className="ghost small" disabled={busy} onClick={() => go("")}>
            Remove
          </button>
        </p>
      ) : (
        <div className="rule-edit">
          <input type="url" placeholder="https://…" value={v} onChange={(e) => setV(e.target.value)} aria-label={label} />
          <button type="button" className="small" disabled={busy || !v.trim()} onClick={() => go(v.trim())}>
            Save
          </button>
        </div>
      )}
      {error && <p className="notice">{error}</p>}
    </div>
  );
}

async function postJson(path: string, body: any) {
  const r = await fetch(path, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  const d = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(d.error || `Request failed (${r.status})`);
  return d;
}

// API keys and the OpenCode set-up. Keys go straight to their store and are never shown again.
function ProvidersSection() {
  const [p, setP] = useState<any>(null);
  const [provider, setProvider] = useState("");
  const [model, setModel] = useState("");
  const [key, setKey] = useState("");
  const [paid, setPaid] = useState("");
  const [busy, setBusy] = useState("");
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const show = (d: any) => {
    setP(d);
    setProvider(d.opencode.provider || "nvidia");
    setModel(d.opencode.model || "");
  };
  useEffect(() => {
    fetch("/providers")
      .then((r) => r.json())
      .then(show, () => setMsg({ ok: false, text: "Could not load providers." }));
  }, []);
  const run = (what: string, fn: () => Promise<any>, done: string) => {
    setBusy(what);
    setMsg(null);
    fn()
      .then(
        (d) => {
          if (d?.opencode) show(d);
          setMsg({ ok: true, text: done });
        },
        (e) => setMsg({ ok: false, text: e.message }),
      )
      .finally(() => setBusy(""));
  };
  if (!p) return <p className="empty-line">{msg?.text || "Loading…"}</p>;
  const o = p.opencode;
  // OpenCode 2 keeps keys in its own store, which Mission Control doesn't write to.
  const ownStore = o.keyStore === "opencode";
  return (
    <>
      <div className="url-field">
        <b>OpenCode (small advisor tasks)</b>
        <small className="muted">
          Small tasks can go to any OpenCode provider, such as nvidia (free tier), openrouter or groq. {o.silent ? "OpenCode didn't answer, so Mission Control can't tell where it keeps keys; try again in a minute. " : ownStore ? "Add and remove API keys in OpenCode's provider settings; OpenCode 2 keeps them in its own store. " : <>The key is written to OpenCode's own <code>{o.authFile}</code>. </>}The provider and model are saved to <code>{p.modelsFile}</code>. Per-role small-task models are on Models → Routing.
        </small>
        {o.unknown && <p className="notice">OpenCode didn't say which providers are connected. Open OpenCode, then reopen Settings in a minute.</p>}
        {o.routingError && <p className="notice">{o.routingError}</p>}
        {o.authError && <p className="notice">{o.authError}</p>}
        <div className="provider-grid">
          <label>
            Provider
            <input value={provider} placeholder="nvidia" spellCheck={false} onChange={(e) => setProvider(e.target.value.trim())} />
          </label>
          <label>
            Model
            <input value={model} placeholder="nvidia/nemotron-3-ultra-550b-a55b" spellCheck={false} onChange={(e) => setModel(e.target.value.trim())} />
          </label>
          {!ownStore && (
            <label>
              API key {o.connected.includes(provider) ? "(saved; enter a new one to replace it)" : ""}
              <input type="password" autoComplete="off" value={key} placeholder={o.connected.includes(provider) ? "••••••••" : "Paste the provider's API key"} onChange={(e) => setKey(e.target.value)} />
            </label>
          )}
        </div>
        <div className="tip-actions">
          <button
            type="button"
            className="small"
            disabled={!!busy || !provider}
            onClick={() =>
              run(
                "opencode",
                () => postJson("/providers/opencode", { provider, model, key: key || undefined }).finally(() => setKey("")),
                key ? "Saved. The key went to OpenCode and the model to models.json." : "Saved the OpenCode provider and model.",
              )
            }
          >
            {busy === "opencode" ? <Loader2 size={14} className="spin" /> : <Check size={14} />} Save
          </button>
        </div>
        {o.connected.length > 0 && (
          <p className="muted small-print">
            {ownStore ? "Connected in OpenCode:" : "Keys saved in OpenCode:"}{" "}
            {o.connected.map((c: string) => (
              <span key={c} className="skill-chip">
                {c}
                {!ownStore && (
                  <button type="button" aria-label={"Remove the " + c + " key"} title="Remove key" disabled={!!busy} onClick={() => run("rm", () => postJson("/providers/opencode/remove-key", { provider: c }), `Removed the ${c} key.`)}>
                    <X size={11} />
                  </button>
                )}
              </span>
            ))}
          </p>
        )}
      </div>
      <div className="url-field">
        <b>Paid fallback (Anthropic API key)</b>
        <small className="muted">Used only when every subscription has hit its limit and the coordinator allows it. Stored encrypted on this machine (Windows DPAPI, macOS Keychain, or a 0600 file).</small>
        {p.paidKey.saved && (
          <p className="notice ok">
            <Check size={14} /> Saved{p.paidKey.where ? ` (${p.paidKey.where})` : ""}
          </p>
        )}
        <div className="rule-edit">
          <input type="password" autoComplete="off" placeholder="sk-ant-…" value={paid} onChange={(e) => setPaid(e.target.value)} aria-label="Anthropic API key" />
          <button
            type="button"
            className="small"
            disabled={!!busy || !paid.trim()}
            onClick={() =>
              run(
                "paid",
                () =>
                  postJson("/setup/paid-key", { key: paid })
                    .then(() => fetch("/providers").then((r) => r.json()))
                    .finally(() => setPaid("")),
                "Paid fallback key saved.",
              )
            }
          >
            {busy === "paid" ? <Loader2 size={14} className="spin" /> : null} {p.paidKey.saved ? "Replace key" : "Save key"}
          </button>
        </div>
      </div>
      {msg && (
        <p className={"notice" + (msg.ok ? " ok" : "")} role={msg.ok ? "status" : "alert"}>
          {msg.text}
        </p>
      )}
    </>
  );
}

export function SettingsDialog({ onClose, openSetup, onSetupChange }: { onClose: () => void; openSetup?: () => void; onSetupChange?: () => void }) {
  const [s, setS] = useState<any>(null);
  const [error, setError] = useState("");
  const [test, setTest] = useState<any>(null);
  const [confirmUninstall, setConfirmUninstall] = useState(false);
  const [uninstalling, setUninstalling] = useState(false);
  const [uninstallResult, setUninstallResult] = useState<any>(null);
  const [uninstallError, setUninstallError] = useState("");
  useEffect(() => {
    fetch("/settings")
      .then((r) => r.json())
      .then(setS, () => setError("Could not load settings."));
  }, []);
  const set = (patch: any) =>
    save(patch).then(
      (d) => {
        setS(d);
        setError("");
        return d;
      },
      (e) => {
        setError(e.message);
        throw e;
      },
    );
  const n = s?.notify || {};
  const sendTest = () => {
    setTest("busy");
    fetch("/settings/test-notify", { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" })
      .then((r) => r.json())
      .then((d) => setTest(d.sent || {}), () => setTest({ error: true }));
  };
  return (
    <Modal className="settings" onClose={onClose} aria-labelledby="settings-title">
      <button className="icon close-x" aria-label="Close" onClick={onClose}>
        <X />
      </button>
      <h2 id="settings-title">Settings</h2>
      {!s ? (
        <p className="empty-line">{error || "Loading…"}</p>
      ) : (
        <>
          <section>
            <h3>
              <Bell size={15} /> Notifications
            </h3>
            <p className="muted small-print">Sent while Mission Control is running, for items that appear in Needs attention.</p>
            <Toggle label="Desktop notifications" help="A system notification on this computer." checked={n.desktop} onChange={(v: boolean) => set({ notify: { desktop: v } })} />
            <div className="toggle-group">
              <Toggle label="An agent is waiting on you" help="A question or a plan to approve." checked={n.needsYou} onChange={(v: boolean) => set({ notify: { needsYou: v } })} />
              <Toggle label="Usage limit ahead" help="A provider is expected to hit its limit before it resets." checked={n.forecasts} onChange={(v: boolean) => set({ notify: { forecasts: v } })} />
              <Toggle label="Problems" help="Failed runs, advisors with no answer." checked={n.problems} onChange={(v: boolean) => set({ notify: { problems: v } })} />
              {"checkIns" in n && (
                <Toggle label="Results of your changes" help="When there is enough data to compare before and after." checked={n.checkIns} onChange={(v: boolean) => set({ notify: { checkIns: v } })} />
              )}
            </div>
            <UrlField
              label="Phone (ntfy)"
              help="Install the ntfy app, subscribe to a topic with a hard-to-guess name, and paste its URL, e.g. https://ntfy.sh/your-topic. Only the alert title is sent, like 'Waiting for your answer'."
              current={n.ntfyUrl}
              onSave={(v) => set({ notify: { ntfyUrl: v } })}
            />
            <UrlField
              label="Slack or Discord webhook"
              help="An incoming-webhook URL. Only the alert title is sent."
              current={n.webhookUrl}
              onSave={(v) => set({ notify: { webhookUrl: v } })}
            />
            <div className="tip-actions">
              <button type="button" className="small" onClick={sendTest} disabled={test === "busy"}>
                {test === "busy" ? <Loader2 size={14} className="spin" /> : <Send size={14} />} Send a test
              </button>
              {test && test !== "busy" && (
                <span className="muted small-print" aria-live="polite">
                  {test.error
                    ? "Test failed."
                    : Object.keys(test).length
                      ? Object.entries(test)
                          .map(([k, ok]) => `${k}: ${ok ? "sent" : "failed"}`)
                          .join(" · ")
                      : "Nothing is switched on."}
                </span>
              )}
            </div>
          </section>
          <section>
            <h3>
              <KeyRound size={15} /> Providers &amp; keys
            </h3>
            <ProvidersSection />
          </section>
          <section>
            <h3>
              <ShieldCheck size={15} /> Privacy
            </h3>
            <Toggle
              label="Learn from my corrections"
              help="Reads your own messages in agent logs on this machine to find corrections you repeat, and drafts rules for them. Nothing is sent anywhere."
              checked={s.readMessages}
              onChange={(v: boolean) => set({ readMessages: v })}
            />
          </section>
          <section>
            <h3>
              <Route size={15} /> Usage limits
            </h3>
            <Toggle
              label="Auto-route advisors around limits"
              help="When a provider is about to hit its limit, move the advisor roles that try it first to their fallbacks, and put them back after the reset. Needs the team workflow (advisor.py)."
              checked={s.autoRoute}
              onChange={(v: boolean) => set({ autoRoute: v })}
            />
          </section>
          {openSetup && (
            <section>
              <h3>
                <Wrench size={15} /> Setup
              </h3>
              <p className="muted small-print">Check which agent CLIs are installed and signed in, install the team skills, and set up advisor routes.</p>
              <div className="tip-actions">
                <button type="button" className="small" onClick={openSetup}>
                  Open setup
                </button>
                {!confirmUninstall && (
                  <button
                    type="button"
                    className="ghost small"
                    disabled={uninstalling}
                    onClick={() => {
                      setConfirmUninstall(true);
                      setUninstallError("");
                    }}
                  >
                    Remove team workflow
                  </button>
                )}
              </div>
              {confirmUninstall && (
                <div className="setup-actions">
                  <span className="small-print">Removes the team skill links and the marked rules blocks; your other rules stay.</span>
                  <button
                    type="button"
                    className="small primary-btn"
                    disabled={uninstalling}
                    onClick={() => {
                      setUninstalling(true);
                      setUninstallError("");
                      setUninstallResult(null);
                      postJson("/setup/uninstall", {})
                        .then(
                          (r) => {
                            setUninstallResult(r);
                            setConfirmUninstall(false);
                            onSetupChange?.();
                          },
                          (e) => setUninstallError(e.message),
                        )
                        .finally(() => setUninstalling(false));
                    }}
                  >
                    {uninstalling ? <Loader2 size={14} className="spin" /> : null} Remove
                  </button>
                  <button type="button" className="ghost small" disabled={uninstalling} onClick={() => setConfirmUninstall(false)}>
                    Cancel
                  </button>
                </div>
              )}
              {uninstallResult && (
                <>
                  <p className={"notice" + (uninstallResult.ok ? " ok" : "")} role={uninstallResult.ok ? "status" : "alert"}>
                    {uninstallResult.ok && <Check size={14} />} {uninstallResult.ok ? "Team workflow removed." : "Could not remove team workflow:"}
                  </p>
                  {uninstallResult.output && (
                    <pre className="setup-output" role="status">
                      {uninstallResult.output.trim()}
                    </pre>
                  )}
                </>
              )}
              {uninstallError && (
                <p className="notice" role="alert">
                  {uninstallError}
                </p>
              )}
            </section>
          )}
          {error && <p className="notice">{error}</p>}
        </>
      )}
    </Modal>
  );
}
