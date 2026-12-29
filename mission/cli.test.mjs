// CLI smoke tests: help text, argument validation, exit codes (no real installs or browser).
import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const CLI = fileURLToPath(new URL("./cli.mjs", import.meta.url));

test("cli --help lists install, doctor, and init subcommands", () => {
  const out = execFileSync(process.execPath, [CLI, "--help"], { encoding: "utf8" });
  assert.match(out, /agent-mission install \[--hosts claude,codex\] \[--dry-run\] \[--replace\]/);
  assert.match(out, /agent-mission doctor/);
  assert.match(out, /agent-mission init <path> \[--dry-run\] \[--force\]/);
});

test("cli init without <path> exits 1 with usage", () => {
  assert.throws(
    () => execFileSync(process.execPath, [CLI, "init"], { encoding: "utf8", stdio: "pipe" }),
    (e) => e.status === 1 && /Usage: agent-mission init <path>/.test(e.stderr),
  );
});

test("cli unknown command exits 1", () => {
  assert.throws(
    () => execFileSync(process.execPath, [CLI, "nope"], { encoding: "utf8", stdio: "pipe" }),
    (e) => e.status === 1 && /Unknown command "nope"/.test(e.stderr),
  );
});
