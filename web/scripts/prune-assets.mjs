// After the OpenNext build: remove assets over the Workers 25 MiB limit that the app loads from a CDN instead
// (onnxruntime-web's wasm, see components/site-interactive/asr-worker.ts). Fails if anything else is too large.
import { readdirSync, statSync, unlinkSync } from "node:fs";
import path from "node:path";

const LIMIT = 25 * 1024 * 1024;
const root = path.join(process.cwd(), ".open-next", "assets");
const walk = (d) => readdirSync(d, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(path.join(d, e.name)) : [path.join(d, e.name)]));
let bad = 0;
for (const f of walk(root)) {
  const size = statSync(f).size;
  if (size <= LIMIT) continue;
  if (/[\\/]ort-wasm[^\\/]*\.wasm$/.test(f)) {
    unlinkSync(f);
    console.log(`prune-assets: removed ${path.relative(root, f)} (${(size / 1048576).toFixed(1)} MiB, served from jsDelivr)`);
  } else {
    console.error(`prune-assets: ${path.relative(root, f)} is ${(size / 1048576).toFixed(1)} MiB, over the 25 MiB limit`);
    bad++;
  }
}
if (bad) process.exit(1);
