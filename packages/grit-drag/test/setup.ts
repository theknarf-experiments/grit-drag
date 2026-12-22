// In Node there are no workers to run Grit in, so run it directly. Its WASM build looks for parsers at
// /wasm_parsers/..., which we point at assets/.
import fs from "node:fs";
import { createRequire } from "node:module";
import { Grit } from "../src/grit.ts";
import init, { matchPattern } from "../src/vendor/grit_wasm_bindings.js";

const ASSETS = new URL("../assets/", import.meta.url).pathname;
const redirect = (p: unknown) => (typeof p === "string" ? p.replace(/^\/wasm_parsers\//, ASSETS) : p);
for (const target of [fs, fs.promises] as any[])
  for (const name of ["readFile", "readFileSync"]) {
    const original = target[name];
    if (original) target[name] = function (p: unknown, ...rest: unknown[]) { return original.call(this, redirect(p), ...rest); };
  }
(globalThis as any).require = createRequire(import.meta.url);
(globalThis as any).__dirname = ASSETS;

await init(fs.readFileSync(ASSETS + "grit_wasm_bindings_bg.wasm") as any);
export const grit = new Grit(({ pattern, path, code }) => matchPattern(pattern, [path], [code], [], [], "", ""));
