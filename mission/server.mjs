import { createServer } from "node:http";
import { build } from "esbuild";
import { snapshot, providers } from "./sources.mjs";
import { team, saveModels, resetModels } from "./team.mjs";
import { attention } from "./attention.mjs";
import { ticketList, ticket } from "./tickets.mjs";
import { skills, skillText } from "./skills.mjs";
import { insights } from "./insights-data.mjs";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
process.chdir(fileURLToPath(new URL(".", import.meta.url)));
const js = (
  await build({
    entryPoints: ["ui.tsx"],
    bundle: true,
    minify: true,
    write: false,
  })
).outputFiles[0].contents;
const css = readFileSync("style.css");
const port = Number(process.env.MISSION_PORT || 4178),
  host = "127.0.0.1:" + port;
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
function readJsonBody(req, limit = 65536) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on("data", (chunk) => {
      size += chunk.length;
      if (size > limit) {
        reject(new Error("Request body too large"));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => {
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString("utf8")));
      } catch {
        reject(new Error("Invalid JSON body"));
      }
    });
    req.on("error", () => reject(new Error("Could not read request body")));
  });
}

createServer((req, res) => {
  res.setHeader("Cache-Control", "no-store");
  res.setHeader(
    "Content-Security-Policy",
    "default-src 'self'; style-src 'self' 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'",
  );
  const path = req.url.split("?")[0];
  const isModelWrite =
    path === "/team/models" && (req.method === "PUT" || req.method === "DELETE");
  if (
    (!isModelWrite && req.method !== "GET") ||
    req.headers.host !== host ||
    (req.headers.origin && req.headers.origin !== "http://" + host) ||
    req.headers["sec-fetch-site"] === "cross-site" ||
    (isModelWrite &&
      req.headers.origin !== "http://" + host &&
      req.headers["sec-fetch-site"] !== "same-origin")
  ) {
    res.writeHead(403);
    return res.end();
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
  if (path === "/events") {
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
          ? { tickets: ticketList() }
          : ticket(new URLSearchParams(req.url.split("?")[1] || "").get("key") || ""),
      );
    } catch {
      body = JSON.stringify({ error: "ticket data unavailable" });
    }
    res.setHeader("Content-Type", "application/json; charset=utf-8");
    return res.end(body);
  }
  if (path === "/skills" || path === "/skill") {
    res.setHeader("Content-Type", "application/json; charset=utf-8");
    if (path === "/skill") {
      let body;
      try {
        body = JSON.stringify(skillText(new URLSearchParams(req.url.split("?")[1] || "").get("id") || ""));
      } catch {
        body = JSON.stringify({ error: "skill unreadable" });
      }
      return res.end(body);
    }
    return skills().then(
      (v) => res.end(JSON.stringify(v)),
      () => res.end(JSON.stringify({ error: "skill data unavailable" })),
    );
  }
  if (req.url === "/attention") {
    let body;
    try {
      body = JSON.stringify(attention());
    } catch {
      body = JSON.stringify({ items: [], warnings: ["attention check failed"], checked: Date.now() });
    }
    res.setHeader("Content-Type", "application/json; charset=utf-8");
    return res.end(body);
  }
  if (req.url === "/insights") {
    let body;
    try {
      body = JSON.stringify(insights());
    } catch {
      body = JSON.stringify({ error: "insights unavailable" });
    }
    res.setHeader("Content-Type", "application/json; charset=utf-8");
    return res.end(body);
  }
  if (req.url === "/team") {
    let body;
    try {
      body = JSON.stringify(team());
    } catch {
      body = JSON.stringify({ error: "team data unavailable" });
    }
    res.setHeader("Content-Type", "application/json; charset=utf-8");
    return res.end(body);
  }
  const asset = new Map([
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
  ]).get(req.url);
  if (!asset) {
    res.writeHead(404);
    return res.end();
  }
  res.setHeader("Content-Type", asset[0] + "; charset=utf-8");
  res.end(asset[1]);
}).listen(port, "127.0.0.1", () =>
  console.log("Agent Mission Control http://" + host),
);
