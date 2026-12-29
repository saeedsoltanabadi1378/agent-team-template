#!/usr/bin/env node
// agent-mission: see how your coding agents are really doing, from the logs you already have.
//   agent-mission                 start the dashboard and open it in your browser
//   agent-mission report          print your report card in the terminal
//   agent-mission setup           start the dashboard on its first-run Setup page
//   agent-mission install         install the team skills and host rules from the terminal
//   agent-mission doctor          check the team installation and agent CLIs
//   agent-mission init <path>     prepare a project repo for the team workflow
// Reads Claude Code, Codex, Gemini CLI, OpenCode and T3 Code history on this machine. Nothing is uploaded.
import { spawn } from "node:child_process";
import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { formatReport } from "./report-text.mjs";

const pkg = JSON.parse(readFileSync(new URL("./package.json", import.meta.url), "utf8"));
const args = process.argv.slice(2);
const flag = (name) => args.includes(name);
const value = (name, d) => {
  const eq = args.find((a) => a.startsWith(name + "="));
  if (eq) return eq.slice(name.length + 1);
  const i = args.indexOf(name);
  return i >= 0 && args[i + 1] && !args[i + 1].startsWith("--") ? args[i + 1] : d;
};

const HELP = `agent-mission ${pkg.version}: see how your coding agents are doing, from the logs already on this machine.

Usage
  agent-mission [start] [--port 4178] [--no-open]   start the dashboard (http://127.0.0.1:4178)
  agent-mission report [--days 7|30|90] [--json]    print your report card
  agent-mission setup [--port 4178]                 open Setup: find your agent CLIs, sign in, install skills
  agent-mission install [--hosts claude,codex] [--dry-run] [--replace]
                                                    install team skills and rules without opening a browser
  agent-mission doctor [--hosts claude,codex]       check team installation and agent CLIs
  agent-mission init <path> [--dry-run] [--force]   bootstrap a project repo for the team workflow

Reads Claude Code, Codex, Gemini CLI, OpenCode and T3 Code logs locally. Nothing leaves this machine
unless you turn on phone or webhook notifications in Settings.`;

const [major] = process.versions.node.split(".").map(Number);
if (major < 24) {
  console.error(`agent-mission needs Node.js 24 or newer (you have ${process.versions.node}).`);
  process.exit(1);
}

function openBrowser(url) {
  const [cmd, a] =
    process.platform === "win32"
      ? ["rundll32", ["url.dll,FileProtocolHandler", url]]
      : process.platform === "darwin"
        ? ["open", [url]]
        : ["xdg-open", [url]];
  try {
    spawn(cmd, a, { stdio: "ignore", detached: true, windowsHide: true }).on("error", () => {}).unref();
  } catch {}
}

async function runReport() {
  const days = [7, 30, 90].includes(Number(value("--days", 30))) ? Number(value("--days", 30)) : 30;
  const { report, forecast } = await import("./report-data.mjs");
  const { loadSettings } = await import("./settings.mjs");
  const home = homedir();
  const readMessages = loadSettings(home).readMessages;
  let r;
  const began = Date.now();
  for (;;) {
    r = await report(home, days, { readMessages });
    if (r.scan.complete || Date.now() - began > 5 * 60e3) break;
    if (process.stderr.isTTY) process.stderr.write(`\rReading logs… ${r.scan.sessionsFound - r.scan.pending} of ${r.scan.sessionsFound} sessions`);
    await new Promise((ok) => setTimeout(ok, 4200));
  }
  if (process.stderr.isTTY) process.stderr.write("\r\x1b[K");
  r.forecasts = (await forecast(home)).forecasts;
  if (flag("--json")) console.log(JSON.stringify(r, null, 2));
  else console.log(formatReport(r));
  process.exit(0);
}

async function runStart(page = "report") {
  const port = Number(value("--port", process.env.MISSION_PORT || 4178));
  const { start } = await import("./server.mjs");
  try {
    const { url } = await start({ port });
    if (!flag("--no-open")) openBrowser(url + "/#" + page);
    else if (page === "setup") console.log(`Open ${url}/#setup to set up.`);
    console.log("Press Ctrl+C to stop.");
  } catch (e) {
    console.error(e?.code === "EADDRINUSE" ? `Port ${port} is in use. Is Mission Control already running? Try --port ${port + 1}.` : e?.message || String(e));
    process.exit(1);
  }
}

// Split --hosts and refuse typos instead of dropping them.
function parseHosts(arg, CLIS) {
  if (arg === null) return undefined;
  const known = CLIS.map((c) => c.host);
  const list = arg.split(",").map((h) => h.trim().toLowerCase()).filter(Boolean);
  const bad = list.filter((h) => !known.includes(h));
  if (bad.length) {
    console.error(`Unknown host: ${bad.join(", ")}. Use ${known.join(", ")}.`);
    process.exit(1);
  }
  return list;
}

async function runCliInstall() {
  const { CLIS, resolveCli, runInstall } = await import("./setup.mjs");
  const home = homedir();
  const hostsArg = value("--hosts", null);
  let hosts;
  if (hostsArg !== null) {
    hosts = parseHosts(hostsArg, CLIS);
  } else {
    const found = CLIS.filter((c) => resolveCli(c, home)).map((c) => c.host);
    hosts = found.length ? found : CLIS.map((c) => c.host);
  }
  try {
    const r = await runInstall(home, { hosts, dryRun: flag("--dry-run"), replace: flag("--replace") });
    if (r.output) console.log(r.output.trimEnd());
    process.exit(r.ok ? 0 : 1);
  } catch (e) {
    console.error(e?.message || String(e));
    process.exit(1);
  }
}

async function runCliDoctor() {
  const { CLIS, runDoctor } = await import("./setup.mjs");
  try {
    const r = await runDoctor(homedir(), { hosts: parseHosts(value("--hosts", null), CLIS) });
    if (r.output) console.log(r.output.trimEnd());
    process.exit(r.ok ? 0 : 1);
  } catch (e) {
    console.error(e?.message || String(e));
    process.exit(1);
  }
}

async function runCliInit() {
  const target = args.slice(1).find((a) => !a.startsWith("-"));
  if (!target) {
    console.error("Usage: agent-mission init <path> [--dry-run] [--force]");
    process.exit(1);
  }
  const { initProject } = await import("./setup.mjs");
  try {
    const r = await initProject(homedir(), { path: target, dryRun: flag("--dry-run"), force: flag("--force") });
    if (r.output) console.log(r.output.trimEnd());
    process.exit(r.ok ? 0 : 1);
  } catch (e) {
    console.error(e?.message || String(e));
    process.exit(1);
  }
}

if (flag("--help") || flag("-h")) console.log(HELP);
else if (flag("--version") || flag("-v")) console.log(pkg.version);
else if (args[0] === "report") runReport();
else if (args[0] === "setup") runStart("setup");
else if (args[0] === "install") runCliInstall();
else if (args[0] === "doctor") runCliDoctor();
else if (args[0] === "init") runCliInit();
else if (!args[0] || args[0] === "start" || args[0].startsWith("--")) runStart();
else {
  console.error(`Unknown command "${args[0]}".\n\n${HELP}`);
  process.exit(1);
}
