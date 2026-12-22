// Plain JavaScript, so that the same `new URL("./worker.js", ...)` works from source and from dist.
import init, { matchPattern } from "./vendor/grit_wasm_bindings.js";

// Grit's WASM build fetches its parsers from fixed paths on the server. Send those to our own copies.
const FILES = {
  "tree-sitter.wasm": new URL("../assets/tree-sitter.wasm", import.meta.url).href,
  "tree-sitter-gritql.wasm": new URL("../assets/tree-sitter-gritql.wasm", import.meta.url).href,
  "tree-sitter-typescript.wasm": new URL("../assets/tree-sitter-typescript.wasm", import.meta.url).href,
  "tree-sitter-vue.wasm": new URL("../assets/tree-sitter-vue.wasm", import.meta.url).href,
  "tree-sitter-rust.wasm": new URL("../assets/tree-sitter-rust.wasm", import.meta.url).href,
};
const realFetch = self.fetch.bind(self);
self.fetch = (input, options) => realFetch(FILES[String(input?.url ?? input).split("/").pop()] ?? input, options);

const ready = init(new URL("../assets/grit_wasm_bindings_bg.wasm", import.meta.url));

self.onmessage = async ({ data: { pattern, path, code } }) => {
  try {
    await ready;
    self.postMessage({ results: await matchPattern(pattern, [path], [code], [], [], "", "") });
  } catch (e) {
    self.postMessage({ error: e instanceof Error ? e.message : String(e) });
  }
};
