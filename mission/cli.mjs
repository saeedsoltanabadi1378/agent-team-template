#!/usr/bin/env node
// agent-mission: see how your coding agents are really doing, from the logs you already have.
//   agent-mission                 start the dashboard and open it in your browser
//   agent-mission report          print your report card in the terminal
//   agent-mission setup           start the dashboard on its first-run Setup page
// Reads Claude Code, Codex, Gemini CLI, OpenCode and T3 Code history on this machine. Nothing is uploaded.
import { spawn } from "node:child_process";
import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { formatReport } from "./report-text.mjs";

const pkg = JSON.parse(readFileSync(new URL("./package.json", import.meta.url), "utf8"));
const args = process.argv.slice(2);
const flag = (name) => args.includes(name);
const value = (name, d) => {
  const i = args.indexOf(name);
  return i >= 0 && args[i + 1] ? args[i + 1] : d;
};

const HELP = `agent-mission ${pkg.version}: see how your coding agents are doing, from the logs already on this machine.

Usage
  agent-mission [start] [--port 4178] [--no-open]   start the dashboard (http://127.0.0.1:4178)
  agent-mission report [--days 7|30|90] [--json]    print your report card
  agent-mission setup [--port 4178]                 open Setup: find your agent CLIs, sign in, install skills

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

if (flag("--help") || flag("-h")) console.log(HELP);
else if (flag("--version") || flag("-v")) console.log(pkg.version);
else if (args[0] === "report") runReport();
else if (args[0] === "setup") runStart("setup");
else if (!args[0] || args[0] === "start" || args[0].startsWith("--")) runStart();
else {
  console.error(`Unknown command "${args[0]}".\n\n${HELP}`);
  process.exit(1);
}
