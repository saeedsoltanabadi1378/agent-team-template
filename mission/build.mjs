// Prebuilds the dashboard bundle into dist/ui.js for the npm package (runs on npm pack).
import { build } from "esbuild";
import { fileURLToPath } from "node:url";
const dir = fileURLToPath(new URL(".", import.meta.url));
await build({ entryPoints: [dir + "ui.tsx"], absWorkingDir: dir, bundle: true, minify: true, outfile: dir + "dist/ui.js", logLevel: "warning", define: { "process.env.NODE_ENV": '"production"' } });
console.log("built dist/ui.js");
