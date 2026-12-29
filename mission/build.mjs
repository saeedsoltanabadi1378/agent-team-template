// Prebuilds the dashboard bundle into dist/ui.js and copies the team template into template/
// for the npm package (runs on npm pack).
import fs from "node:fs";
import { basename, join } from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";

const dir = fileURLToPath(new URL(".", import.meta.url));
await build({
  entryPoints: [join(dir, "ui.tsx")],
  absWorkingDir: dir,
  bundle: true,
  minify: true,
  outfile: join(dir, "dist", "ui.js"),
  logLevel: "warning",
  define: { "process.env.NODE_ENV": '"production"' },
});
console.log("built dist/ui.js");

const repoRoot = join(dir, "..");
const outDir = join(dir, "template");
const entries = ["skills", "templates", "install.py", "init_project.py", "setup_paid_key.py"];
const keep = (src) => {
  const name = basename(src);
  return name !== "__pycache__" && !name.endsWith(".pyc") && !name.endsWith(".pyo");
};

if (fs.existsSync(join(repoRoot, "install.py"))) {
  fs.rmSync(outDir, { recursive: true, force: true });
  fs.mkdirSync(outDir, { recursive: true });
  for (const name of entries) {
    fs.cpSync(join(repoRoot, name), join(outDir, name), { recursive: true, filter: keep });
  }
  console.log("bundled template/");
}
