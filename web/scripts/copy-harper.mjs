// Copies the Harper grammar checker's WebAssembly files (npm harper.js, Apache-2.0) into public/, so the
// Workers assets binding serves them at /api/writing-studio/harper/<file> (the URL the browser worker asks for).
// A Cloudflare Worker has no file system to read them from node_modules at run time.
import { copyFileSync, mkdirSync, realpathSync } from "node:fs";

import path from "node:path";

// harper.js does not export ./package.json, so read its folder in node_modules (a pnpm symlink) directly.
const dist = path.join(realpathSync(path.join(process.cwd(), "node_modules", "harper.js")), "dist");
const out = path.join(process.cwd(), "public", "api", "writing-studio", "harper");
mkdirSync(out, { recursive: true });
for (const f of ["harper_wasm_slim_bg.wasm", "harper_wasm_bg.wasm"]) copyFileSync(path.join(dist, f), path.join(out, f));
console.log(`copy-harper: wasm files -> ${path.relative(process.cwd(), out)}`);
