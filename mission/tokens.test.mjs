// The theme tokens in style.css :root meet WCAG AA contrast on the surfaces they sit on.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";

const css = fs.readFileSync(new URL("./style.css", import.meta.url), "utf8");

// Custom properties declared in the first :root block, with var() references resolved.
function rootTokens(text) {
  const block = /:root\s*\{([\s\S]*?)\n\}/.exec(text)?.[1] || "";
  const raw = new Map();
  for (const m of block.replace(/\/\*[\s\S]*?\*\//g, "").matchAll(/(--[\w-]+)\s*:\s*([^;]+);/g)) raw.set(m[1], m[2].trim());
  const resolve = (value, seen = new Set()) =>
    value.replace(/var\((--[\w-]+)(?:\s*,\s*([^)]+))?\)/g, (_, name, fallback) => {
      if (seen.has(name)) throw new Error("var() cycle at " + name);
      const next = raw.get(name) ?? fallback;
      if (next == null) throw new Error("undefined token " + name);
      return resolve(next, new Set([...seen, name]));
    });
  return new Map([...raw].map(([k, v]) => [k, resolve(v)]));
}

const hex = (value) => {
  const m = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(String(value).trim());
  if (!m) throw new Error("not a hex colour: " + value);
  const h = m[1].length === 3 ? [...m[1]].map((c) => c + c).join("") : m[1];
  return [0, 2, 4].map((i) => parseInt(h.slice(i, i + 2), 16) / 255);
};
const luminance = (value) => {
  const [r, g, b] = hex(value).map((c) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};
const contrast = (a, b) => {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
};

const tokens = rootTokens(css);
const get = (name) => {
  assert.ok(tokens.has(name), name + " is defined in :root");
  return tokens.get(name);
};
// Every background text sits on: the page, each --surface-*, the current sidebar row and the
// selected palette row.
const surfaces = ["--bg", ...[...tokens.keys()].filter((k) => k.startsWith("--surface-")), "--nav-current", "--accent-soft"];
const expectContrast = (fg, bg, min) => {
  const ratio = contrast(get(fg), get(bg));
  assert.ok(ratio >= min, `${fg} ${get(fg)} on ${bg} ${get(bg)}: ${ratio.toFixed(2)}:1, needs ${min}:1`);
};

test("contrast helper matches WCAG reference values", () => {
  assert.equal(contrast("#000000", "#ffffff").toFixed(2), "21.00");
  assert.equal(contrast("#777777", "#ffffff").toFixed(2), "4.48");
  assert.equal(contrast("#fff", "#fff"), 1);
});

test(":root has the surface ramp the checks run over", () => {
  assert.ok(surfaces.length >= 5, "bg plus at least --surface-0..3: " + surfaces.join(", "));
  for (const s of ["--surface-0", "--surface-1", "--surface-2", "--surface-3", "--surface-raised", "--surface-overlay", "--nav-current", "--accent-soft"]) assert.ok(surfaces.includes(s), s);
});

test("text colours reach 4.5:1 on the page and on every surface", () => {
  for (const fg of ["--text", "--text-2", "--text-3", "--text-muted", "--link"]) for (const bg of surfaces) expectContrast(fg, bg, 4.5);
});

test("ink on the accent fills (primary buttons, brand mark, selected palette icon) reaches 4.5:1", () => {
  expectContrast("--primary-ink", "--primary", 4.5);
  expectContrast("--primary-ink", "--accent", 4.5);
});

test("the current sidebar item's accent bar reaches 3:1 on its row and on the sidebar", () => {
  expectContrast("--accent", "--nav-current", 3);
  expectContrast("--accent", "--surface-1", 3);
});

test("focus ring and form-control borders reach 3:1 on the page", () => {
  expectContrast("--focus", "--bg", 3);
  expectContrast("--control-border", "--bg", 3);
  expectContrast("--control-border", "--surface-1", 3);
  // The pressed segment's edge against the segmented control's track.
  expectContrast("--control-border", "--surface-0", 3);
});

test("status colours reach 4.5:1 as text on the page and on their soft fills", () => {
  for (const s of ["ok", "warn", "danger", "info", "serious"]) {
    expectContrast("--" + s, "--bg", 4.5);
    expectContrast("--" + s, "--" + s + "-soft", 4.5);
  }
});
