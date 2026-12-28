// GET /providers/opencode/models: the models OpenCode's cached catalog lists for a provider.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createHandler } from "./server.mjs";
import { opencodeModels, opencodeCatalogPath } from "./providers.mjs";

const model = (name, over = {}) => ({ name, tool_call: true, reasoning: true, modalities: { input: ["text"], output: ["text"] }, limit: { context: 1000000 }, cost: { input: 0, output: 0 }, ...over });
const catalog = {
  nvidia: {
    models: {
      "nvidia/guard": model("A Guard", { tool_call: false, reasoning: false, limit: { context: 0 } }),
      "nvidia/ultra": model("Ultra"),
      "qwen/coder": model("Coder", { reasoning: false, cost: { input: 1, output: 2 } }),
      "qwen/image": model("Image", { modalities: { input: ["text"], output: ["image"] } }),
      "nvidia/tts": model("TTS", { modalities: { input: ["text"], output: ["audio"] } }),
      "nvidia/video-detector": model("Detector", { modalities: { input: ["video"], output: ["text"] } }),
      "~latest/alias": model("Alias"), // models.json would refuse this id
    },
  },
  openrouter: { models: { "a/b": model("B") } },
};

async function withHome(run) {
  const home = fs.mkdtempSync(join(tmpdir(), "mission-catalog-"));
  const saved = process.env.XDG_CACHE_HOME;
  delete process.env.XDG_CACHE_HOME;
  const file = opencodeCatalogPath(home);
  const write = (text) => {
    fs.mkdirSync(join(file, ".."), { recursive: true });
    fs.writeFileSync(file, text);
  };
  try {
    await run({ home, write });
  } finally {
    if (saved === undefined) delete process.env.XDG_CACHE_HOME;
    else process.env.XDG_CACHE_HOME = saved;
    fs.rmSync(home, { recursive: true, force: true });
  }
}

test("lists text models only, free models first, then chat models, for the configured provider by default", () =>
  withHome(({ home, write }) => {
    write(JSON.stringify(catalog));
    const route = () => ({ opencode_provider: "nvidia" });
    const out = opencodeModels(home, null, { route });
    assert.equal(out.provider, "nvidia");
    assert.equal(out.error, undefined);
    assert.equal(out.source, "~/.cache/opencode/models.json");
    assert.ok(out.updatedAt > 0);
    assert.deepEqual(out.models.map((m) => m.id), ["nvidia/ultra", "nvidia/guard", "qwen/coder"]);
    assert.deepEqual(out.models[0], { id: "nvidia/ultra", name: "Ultra", context: 1000000, free: true, toolCall: true, reasoning: true });
    assert.deepEqual([out.models[2].free, out.models[1].context], [false, null]);
    assert.deepEqual(opencodeModels(home, "openrouter").models.map((m) => m.id), ["a/b"]);
    // A changed file is read again.
    write(JSON.stringify({ nvidia: { models: { "nvidia/new": model("New model") } } }));
    assert.deepEqual(opencodeModels(home, "nvidia").models.map((m) => m.id), ["nvidia/new"]);
  }));

test("a missing or unreadable catalog and unknown providers give an empty list with a reason", () =>
  withHome(({ home, write }) => {
    const missing = opencodeModels(home, "nvidia");
    assert.deepEqual([missing.models, missing.updatedAt], [[], null]);
    assert.match(missing.error, /no model list yet/);
    write("{not json");
    assert.match(opencodeModels(home, "nvidia").error, /can't be read/);
    write(JSON.stringify(catalog));
    assert.match(opencodeModels(home, "constructor").error, /no provider/);
    assert.equal(opencodeModels(home, "../etc").provider, "");
    // XDG_CACHE_HOME wins over ~/.cache.
    process.env.XDG_CACHE_HOME = join(home, "xdg");
    assert.equal(opencodeCatalogPath(home), join(home, "xdg", "opencode", "models.json"));
  }));

test("GET /providers/opencode/models over HTTP answers 200 with or without a catalog", () =>
  withHome(async ({ home, write }) => {
    let host;
    const server = http.createServer(createHandler({ host: () => host, home }));
    try {
      await new Promise((r) => server.listen(0, "127.0.0.1", r));
      host = "127.0.0.1:" + server.address().port;
      const get = async () => {
        const r = await fetch(`http://${host}/providers/opencode/models?provider=openrouter`);
        return [r.status, await r.json()];
      };
      const [status, body] = await get();
      assert.deepEqual([status, body.provider, body.models], [200, "openrouter", []]);
      write(JSON.stringify(catalog));
      assert.deepEqual((await get())[1].models.map((m) => m.id), ["a/b"]);
    } finally {
      server.close();
    }
  }));
