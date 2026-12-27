// Notifications for Needs-attention items, so nobody has to keep the dashboard open.
//   desktop  Windows toast (PowerShell), macOS Notification Center (osascript), Linux notify-send
//   ntfy     POST the title to an ntfy topic URL (phone push via the ntfy app)
//   webhook  POST JSON { text, content } (Slack and Discord incoming webhooks accept it)
// Phone and webhook messages carry only the item's title ("Waiting for your answer"),
// never question text or session names. Nothing is sent for items that existed when
// the server started.
import { spawn } from "node:child_process";

const LABEL = { action: "Needs you", warn: "Problem", info: "Check" };

// Which items to send now: new ones whose kind is switched on.
export function pickNew(items, seen, settings) {
  const n = settings?.notify || {};
  const out = [];
  for (const x of Array.isArray(items) ? items : []) {
    if (!x?.id || seen.has(x.id) || x.announced) continue;
    // Check-ins have their own switch, whatever their severity.
    const want = x.kind === "check-in" ? n.checkIns : x.kind === "limit-forecast" ? n.forecasts : x.severity === "action" ? n.needsYou : x.severity === "warn" ? n.problems : false;
    if (want) out.push(x);
  }
  return out;
}

const clip = (s, n) => {
  const t = String(s || "").replace(/\s+/g, " ").trim();
  return t.length > n ? t.slice(0, n - 1) + "…" : t;
};

// The command for a desktop notification. Text goes in as data (argv or env), never as code.
export function desktopCommand(title, body, platform = process.platform) {
  const t = clip(title, 120),
    b = clip(body, 240);
  if (platform === "win32")
    return {
      cmd: "powershell.exe",
      args: [
        "-NoProfile",
        "-NonInteractive",
        "-Command",
        "$ErrorActionPreference='Stop';" +
          "[Windows.UI.Notifications.ToastNotificationManager,Windows.UI.Notifications,ContentType=WindowsRuntime]>$null;" +
          "[Windows.Data.Xml.Dom.XmlDocument,Windows.Data.Xml.Dom.XmlDocument,ContentType=WindowsRuntime]>$null;" +
          "$e=[Security.SecurityElement];" +
          "$x=New-Object Windows.Data.Xml.Dom.XmlDocument;" +
          "$x.LoadXml('<toast><visual><binding template=\"ToastGeneric\"><text>'+$e::Escape($env:MC_TITLE)+'</text><text>'+$e::Escape($env:MC_BODY)+'</text></binding></visual></toast>');" +
          "$id='{1AC14E77-02E7-4E5D-B744-2EB1AE5198B7}\\WindowsPowerShell\\v1.0\\powershell.exe';" +
          "[Windows.UI.Notifications.ToastNotificationManager]::CreateToastNotifier($id).Show([Windows.UI.Notifications.ToastNotification]::new($x))",
      ],
      env: { MC_TITLE: t, MC_BODY: b },
    };
  if (platform === "darwin")
    return {
      cmd: "osascript",
      args: ["-e", "on run argv", "-e", "display notification (item 2 of argv) with title (item 1 of argv)", "-e", "end run", t, b],
      env: {},
    };
  return { cmd: "notify-send", args: ["--app-name=Mission Control", t, b], env: {} };
}

function run({ cmd, args, env }) {
  return new Promise((resolve) => {
    let child;
    try {
      child = spawn(cmd, args, { env: { ...process.env, ...env }, windowsHide: true, stdio: "ignore" });
    } catch {
      return resolve(false);
    }
    const timer = setTimeout(() => {
      child.kill();
      resolve(false);
    }, 15000);
    child.on("error", () => {
      clearTimeout(timer);
      resolve(false);
    });
    child.on("exit", (code) => {
      clearTimeout(timer);
      resolve(code === 0);
    });
  });
}

async function post(url, body, headers) {
  try {
    const r = await fetch(url, { method: "POST", body, headers, signal: AbortSignal.timeout(10000), redirect: "error" });
    return r.ok;
  } catch {
    return false;
  }
}

export function remoteText(item) {
  const who = { "limit-forecast": "Usage", "check-in": "Check-in" }[item.kind] || LABEL[item.severity] || "Mission Control";
  return clip(`${who}: ${item.title}`, 200);
}

// Send one item on every switched-on channel. Returns { desktop, ntfy, webhook } results.
export async function send(item, settings, { runner = run, poster = post } = {}) {
  const n = settings?.notify || {};
  const out = {};
  const title = item.kind === "check-in" ? clip(item.title, 100) : `${LABEL[item.severity] || "Mission Control"}: ${clip(item.title, 100)}`;
  if (n.desktop) out.desktop = await runner(desktopCommand(title, item.detail || ""));
  const text = remoteText(item);
  if (n.ntfyUrl) out.ntfy = await poster(n.ntfyUrl, text, { Title: "Mission Control", Tags: item.severity === "action" ? "bell" : "warning" });
  if (n.webhookUrl) out.webhook = await poster(n.webhookUrl, JSON.stringify({ text, content: text }), { "Content-Type": "application/json" });
  return out;
}

// Polls `getItems` and sends what is new. The first poll only records what is already open,
// except check-ins that were never sent (they carry `announced`): a result reached while
// the server was off is still news. `onSent` lets the caller remember what went out.
export function startNotifier({ getItems, getSettings, intervalMs = 15000, sender = send, log = () => {}, onSent = () => {} }) {
  const seen = new Set();
  let first = true,
    busy = false;
  const tick = async () => {
    if (busy) return;
    busy = true;
    try {
      const items = await getItems();
      const settings = getSettings();
      if (first) {
        for (const x of items) if (x?.id && !(x.kind === "check-in" && x.announced === false)) seen.add(x.id);
        first = false;
      }
      for (const x of pickNew(items, seen, settings).slice(0, 5)) {
        seen.add(x.id);
        const r = await sender(x, settings);
        const results = Object.values(r);
        if (results.some((v) => v === false)) log("notification failed for some channels: " + JSON.stringify(r));
        if (!results.length || results.some((v) => v !== false)) onSent(x);
      }
      for (const x of items) if (x?.id) seen.add(x.id);
      if (seen.size > 5000) {
        seen.clear();
        first = true; // re-baseline instead of re-sending everything
      }
    } catch {
    } finally {
      busy = false;
    }
  };
  tick();
  const timer = setInterval(tick, intervalMs);
  timer.unref?.();
  return { stop: () => clearInterval(timer), tick };
}
