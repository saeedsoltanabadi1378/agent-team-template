import { createServer } from "node:http";
import { build } from "esbuild";
import { snapshot, providers } from "./sources.mjs";
import { team, saveModels, resetModels } from "./team.mjs";
import { attention } from "./attention.mjs";
import { ticketList, ticket } from "./tickets.mjs";
import { skills, skillText, inventory, userRoots, projectRoots } from "./skills.mjs";
import { insights } from "./insights-data.mjs";
import { skillHints, installedSkills, modelRightsize } from "./hints-data.mjs";
import { aiStatus, checkJsonPost, summarize, runAiHints, skillIdeasSummary, runAiSkillIdeas } from "./ai-hints.mjs";
import { createSkill, validateSkill } from "./skill-create.mjs";
import { buildFixes, applyFix, undoFix, appliedAt } from "./model-fixes.mjs";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

const MAX_DRAIN_BYTES = 32 * 1024 * 1024;

function readJsonBody(req, limit = 65536, maxDrain = MAX_DRAIN_BYTES) {
  return new Promise((resolvePromise, reject) => {
    let size = 0;
    let settled = false;
    const chunks = [];
    req.on("data", (chunk) => {
      size += chunk.length;
      if (settled) {
        if (size > maxDrain) req.destroy();
        return;
      }
      if (size > limit) {
        settled = true;
        chunks.length = 0;
        const err = new Error("Request body too large");
        err.code = "too-large";
        reject(err);
        if (size > maxDrain) req.destroy();
        else req.resume();
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => {
      if (settled) return;
      settled = true;
      try {
        resolvePromise(JSON.parse(Buffer.concat(chunks).toString("utf8")));
      } catch {
        const err = new Error("Invalid JSON body");
        err.code = "invalid";
        reject(err);
      }
    });
    req.on("error", () => {
      if (settled) return;
      settled = true;
      reject(new Error("Could not read request body"));
    });
  });
}

function sessionInstalledSkills(cwd, home) {
  const roots = [...userRoots(home), ...(cwd ? projectRoots([cwd]) : [])];
  const byName = new Map();
  for (const s of inventory(roots)) {
    const k = s.name.toLowerCase();
    if (!byName.has(k)) {
      byName.set(k, { id: s.id, name: s.name, description: s.description || "" });
    } else if (!byName.get(k).description && s.description) {
      byName.get(k).description = s.description;
    }
  }
  return [...byName.values()];
}

export function createHandler({ host, home, js = "", css = "", clients = null, update = () => {} }) {
  const getHost = typeof host === "function" ? host : () => host;
  const assets = new Map([
    [
      "/",
      [
        "text/html",
        '<!doctype html><meta charset=utf-8><meta name=viewport content="width=device-width,initial-scale=1"><title>Agent Mission Control</title><link rel=icon href=/favicon.svg><link rel=stylesheet href=/style.css><div id=root></div><script src=/ui.js></script>',
      ],
    ],
    ["/ui.js", ["text/javascript", js]],
    ["/style.css", ["text/css", css]],
    [
      "/favicon.svg",
      [
        "image/svg+xml",
        '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 16"><circle cx="8" cy="8" r="6" fill="none" stroke="#61ebbc" stroke-width="2"/><circle cx="8" cy="8" r="2" fill="#61ebbc"/></svg>',
      ],
    ],
  ]);

  return (req, res) => {
    const expectedHost = getHost();
    res.setHeader("Cache-Control", "no-store");
    res.setHeader(
      "Content-Security-Policy",
      "default-src 'self'; style-src 'self' 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'",
    );
    const path = req.url.split("?")[0];
    const isModelWrite =
      path === "/team/models" && (req.method === "PUT" || req.method === "DELETE");
    const isAiHints = path === "/hints/ai" && req.method === "POST";
    const isSkillCreate = path === "/skills/create" && req.method === "POST";
    const isSkillIdeas = path === "/skills/ai" && req.method === "POST";
    const isModelFix = (path === "/models/fixes/apply" || path === "/models/fixes/undo") && req.method === "POST";
    if (
      (!isModelWrite && !isAiHints && !isSkillCreate && !isSkillIdeas && !isModelFix && req.method !== "GET") ||
      req.headers.host !== expectedHost ||
      (req.headers.origin && req.headers.origin !== "http://" + expectedHost) ||
      req.headers["sec-fetch-site"] === "cross-site" ||
      (isModelWrite &&
        req.headers.origin !== "http://" + expectedHost &&
        req.headers["sec-fetch-site"] !== "same-origin") ||
      ((isAiHints || isSkillCreate || isSkillIdeas || isModelFix) && !checkJsonPost(req, expectedHost))
    ) {
      res.writeHead(403);
      return res.end();
    }
    if (isSkillCreate) {
      res.setHeader("Content-Type", "application/json; charset=utf-8");
      return readJsonBody(req, 65536).then(
        async (payload) => {
          try {
            const result = await createSkill(home, payload);
            res.writeHead(201);
            res.end(JSON.stringify(result));
          } catch (e) {
            const code = e?.code || "io";
            const status = code === "invalid" ? 400 : code === "exists" ? 409 : 500;
            const body = { error: e?.message || "Could not create skill", code };
            if (e?.field) body.field = e.field;
            res.writeHead(status);
            res.end(JSON.stringify(body));
          }
        },
        (e) => {
          if (e?.code === "too-large") {
            res.writeHead(413);
            return res.end(JSON.stringify({ error: e.message, code: "too-large" }));
          }
          res.writeHead(400);
          res.end(JSON.stringify({ error: e?.message || "Invalid request", code: "invalid" }));
        },
      );
    }
    if (isSkillIdeas) {
      res.setHeader("Content-Type", "application/json; charset=utf-8");
      if (!aiStatus().enabled) {
        res.writeHead(403);
        return res.end(JSON.stringify({ error: "AI suggestions are disabled", code: "disabled" }));
      }
      return readJsonBody(req, 4096).then(
        async (payload) => {
          const provider = payload?.provider;
          if (provider !== "claude" && provider !== "codex") {
            res.writeHead(400);
            return res.end(JSON.stringify({ error: "Invalid provider" }));
          }
          try {
            const [hints, installed] = await Promise.all([skillHints(home), Promise.resolve(installedSkills(home))]);
            const summary = skillIdeasSummary(hints.patterns, installed);
            res.end(JSON.stringify(await runAiSkillIdeas({ provider, summary, installed, validate: validateSkill })));
          } catch (e) {
            const code = e?.code || "bad-output";
            const status = code === "busy" ? 409 : code === "timeout" ? 504 : 502;
            res.writeHead(status);
            res.end(JSON.stringify({ error: e?.message || "AI suggestions failed", code }));
          }
        },
        () => {
          res.writeHead(400);
          res.end(JSON.stringify({ error: "Invalid request" }));
        },
      );
    }
    if (isAiHints) {
      res.setHeader("Content-Type", "application/json; charset=utf-8");
      if (!aiStatus().enabled) {
        res.writeHead(403);
        return res.end(JSON.stringify({ error: "AI hints disabled", code: "disabled" }));
      }
      return readJsonBody(req, 4096).then(
        async (payload) => {
          const session = typeof payload?.session === "string" ? payload.session.trim() : "";
          const provider = payload?.provider;
          if (!session || (provider !== "claude" && provider !== "codex")) {
            res.writeHead(400);
            return res.end(JSON.stringify({ error: "Invalid session or provider" }));
          }
          let snap, entry;
          try {
            snap = snapshot(home, session);
            entry = snap.catalog.find((c) => c.key === session);
          } catch {
            res.writeHead(500);
            return res.end(JSON.stringify({ error: "Session data unavailable" }));
          }
          if (!entry || !snap.details) {
            res.writeHead(404);
            return res.end(JSON.stringify({ error: "Unknown session" }));
          }
          try {
            const installed = sessionInstalledSkills(entry.cwd, home);
            const summary = summarize(snap.details, installed);
            const result = await runAiHints({ provider, summary, installed, sessionKey: session });
            res.end(JSON.stringify(result));
          } catch (e) {
            const code = e?.code || "bad-output";
            const status = code === "busy" ? 409 : code === "timeout" ? 504 : 502;
            res.writeHead(status);
            res.end(JSON.stringify({ error: e?.message || "AI hints failed", code }));
          }
        },
        (e) => {
          res.writeHead(400);
          res.end(JSON.stringify({ error: e?.message || "Invalid request" }));
        },
      );
    }
    if (isModelWrite) {
      res.setHeader("Content-Type", "application/json; charset=utf-8");
      if (req.method === "DELETE") {
        try {
          return res.end(JSON.stringify(resetModels()));
        } catch (e) {
          res.writeHead(500);
          return res.end(JSON.stringify({ error: e?.message || "Could not reset models config" }));
        }
      }
      return readJsonBody(req).then(
        (payload) => {
          try {
            res.end(JSON.stringify(saveModels(payload)));
          } catch (e) {
            res.writeHead(400);
            res.end(JSON.stringify({ error: e?.message || "Invalid models config" }));
          }
        },
        (e) => {
          res.writeHead(400);
          res.end(JSON.stringify({ error: e?.message || "Invalid request" }));
        },
      );
    }
    if (path === "/events" && clients) {
      res.key = new URLSearchParams(req.url.split("?")[1]).get("session") || "";
      res.writeHead(200, { "Content-Type": "text/event-stream" });
      clients.add(res);
      res.on("close", () => clients.delete(res));
      update();
      return;
    }
    if (path === "/tickets" || path === "/ticket") {
      let body;
      try {
        body = JSON.stringify(
          path === "/tickets"
            ? { tickets: ticketList(home) }
            : ticket(new URLSearchParams(req.url.split("?")[1] || "").get("key") || "", home),
        );
      } catch {
        body = JSON.stringify({ error: "ticket data unavailable" });
      }
      res.setHeader("Content-Type", "application/json; charset=utf-8");
      return res.end(body);
    }
    if (path === "/skills/hints") {
      res.setHeader("Content-Type", "application/json; charset=utf-8");
      return skillHints(home).then(
        (v) => res.end(JSON.stringify(v)),
        () => {
          res.writeHead(500);
          res.end(JSON.stringify({ error: "skill hints unavailable" }));
        },
      );
    }
    // Fixes for right-sizing findings: listed with GET, written only on an explicit POST for one id.
    const fixList = async (days) => {
      const at = appliedAt(home);
      return buildFixes(await modelRightsize(home, days), home).map(({ file, ...f }) => ({ ...f, appliedAt: at[f.id] || null }));
    };
    const daysOf = (v) => ([7, 30, 90].includes(Number(v)) ? Number(v) : 30);
    if (path === "/models/fixes" && req.method === "GET") {
      res.setHeader("Content-Type", "application/json; charset=utf-8");
      return fixList(daysOf(new URLSearchParams(req.url.split("?")[1] || "").get("days"))).then(
        (fixes) => res.end(JSON.stringify({ fixes })),
        () => {
          res.writeHead(500);
          res.end(JSON.stringify({ error: "fixes unavailable" }));
        },
      );
    }
    if (isModelFix) {
      res.setHeader("Content-Type", "application/json; charset=utf-8");
      return readJsonBody(req, 4096).then(
        async (payload) => {
          const days = daysOf(payload?.days);
          const fixId = typeof payload?.id === "string" ? payload.id : "";
          try {
            const fix = buildFixes(await modelRightsize(home, days), home).find((f) => f.id === fixId);
            if (!fix) {
              res.writeHead(404);
              return res.end(JSON.stringify({ error: "That change is no longer suggested. Reload the page." }));
            }
            if (path.endsWith("/apply")) applyFix(home, fix);
            else undoFix(home, fix);
            res.end(JSON.stringify({ ok: true, fixes: await fixList(days) }));
          } catch (e) {
            res.writeHead(e?.code === "exists" ? 409 : e?.code === "invalid" ? 400 : 500);
            res.end(JSON.stringify({ error: e?.message || "Could not change the file" }));
          }
        },
        () => {
          res.writeHead(400);
          res.end(JSON.stringify({ error: "Invalid request" }));
        },
      );
    }
    if (path === "/models/rightsize") {
      res.setHeader("Content-Type", "application/json; charset=utf-8");
      const d = Number(new URLSearchParams(req.url.split("?")[1] || "").get("days"));
      const days = [7, 30, 90].includes(d) ? d : 30;
      return modelRightsize(home, days).then(
        (v) => res.end(JSON.stringify(v)),
        () => {
          res.writeHead(500);
          res.end(JSON.stringify({ error: "model data unavailable" }));
        },
      );
    }
    if (path === "/hints/ai/status") {
      res.setHeader("Content-Type", "application/json; charset=utf-8");
      return res.end(JSON.stringify(aiStatus()));
    }
    if (path === "/skills" || path === "/skill") {
      res.setHeader("Content-Type", "application/json; charset=utf-8");
      if (path === "/skill") {
        let body;
        try {
          body = JSON.stringify(skillText(new URLSearchParams(req.url.split("?")[1] || "").get("id") || "", home));
        } catch {
          body = JSON.stringify({ error: "skill unreadable" });
        }
        return res.end(body);
      }
      return skills(home).then(
        (v) => res.end(JSON.stringify(v)),
        () => res.end(JSON.stringify({ error: "skill data unavailable" })),
      );
    }
    if (req.url === "/attention") {
      let body;
      try {
        body = JSON.stringify(attention(home));
      } catch {
        body = JSON.stringify({ items: [], warnings: ["attention check failed"], checked: Date.now() });
      }
      res.setHeader("Content-Type", "application/json; charset=utf-8");
      return res.end(body);
    }
    if (req.url === "/insights") {
      let body;
      try {
        body = JSON.stringify(insights(home));
      } catch {
        body = JSON.stringify({ error: "insights unavailable" });
      }
      res.setHeader("Content-Type", "application/json; charset=utf-8");
      return res.end(body);
    }
    if (req.url === "/team") {
      let body;
      try {
        body = JSON.stringify(team(home));
      } catch {
        body = JSON.stringify({ error: "team data unavailable" });
      }
      res.setHeader("Content-Type", "application/json; charset=utf-8");
      return res.end(body);
    }
    const asset = assets.get(req.url);
    if (!asset) {
      res.writeHead(404);
      return res.end();
    }
    res.setHeader("Content-Type", asset[0] + "; charset=utf-8");
    res.end(asset[1]);
  };
}

const selfPath = fileURLToPath(import.meta.url);
const argPath = process.argv[1] ? resolve(process.argv[1]) : "";
const isMain =
  argPath &&
  (process.platform === "win32"
    ? argPath.toLowerCase() === selfPath.toLowerCase()
    : argPath === selfPath);

if (isMain) {
  process.chdir(fileURLToPath(new URL(".", import.meta.url)));
  const js = (
    await build({
      entryPoints: ["ui.tsx"],
      // esbuild captures the cwd at import time, before the chdir above.
      absWorkingDir: process.cwd(),
      bundle: true,
      minify: true,
      write: false,
    })
  ).outputFiles[0].contents;
  const css = readFileSync("style.css");
  const port = Number(process.env.MISSION_PORT || 4178);
  const host = "127.0.0.1:" + port;
  const clients = new Set();
  function update() {
    const frames = new Map();
    for (const res of clients) {
      if (res.writableNeedDrain) continue;
      if (!frames.has(res.key))
        frames.set(
          res.key,
          "data: " +
            JSON.stringify({ ...snapshot(undefined, res.key), providers }) +
            "\n\n",
        );
      const frame = frames.get(res.key);
      res.write(frame === res.last ? ": heartbeat\n\n" : frame);
      res.last = frame;
    }
  }
  setInterval(update, 2000);
  createServer(createHandler({ host, js, css, clients, update })).listen(
    port,
    "127.0.0.1",
    () => console.log("Agent Mission Control http://" + host),
  );
}
