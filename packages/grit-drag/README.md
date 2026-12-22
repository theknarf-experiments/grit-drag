# grit-drag

A code editor where [GritQL](https://docs.grit.io/language/overview) rewrites are drag gestures.

```tsx
import { createGrit } from "grit-drag";
import { GritDragEditor } from "grit-drag/react";
import { defaultRules } from "grit-drag/rules";

const grit = createGrit(); // runs Grit in web workers; share it between editors

<div style={{ height: 500 }}>
  <GritDragEditor
    grit={grit}
    language="typescript" // or "rust"
    rules={defaultRules.typescript}
    defaultValue="const total = price * 2 + 1;"
    onChange={(code) => console.log(code)}
  />
</div>
```

It needs a bundler that understands CSS modules and `new URL("./file", import.meta.url)`. With Vite, also add:

```ts
worker: { format: "es" },
optimizeDeps: { exclude: ["grit-drag"], include: ["grit-drag > web-tree-sitter-wasm-bindgen"] },
```

## Rules

A rule is `{ id, name, color, pattern }`, where `pattern` is a single GritQL pattern. Whatever its metavariables move
becomes draggable:

```ts
{ id: "flip-sum", name: "Flip sum", color: "#7048c6", pattern: "`$a + $b` => `$b + $a`" }
```

- Dragging can carry on from one result to the next, so a rule that swaps two neighbours can move a line any distance.
- To move something without making it draggable, start its metavariable with an underscore: `$_other`.
- `$a => $b, $b => $a` doesn't swap in Grit: each side sees the other's rewrite. Copy with `text()` first, or rewrite
  the parent.
- In Rust, `` `if $c { $a } else { $b }` `` matches nothing. Use `if_expression(condition=$c, ...)`.

## Renaming

F2 renames whatever is at the cursor, everywhere that refers to it, and nowhere else: shadowed names, properties and
strings are left alone, and `{ name }` becomes `{ name: newName }`. It refuses a name that would clash with another. To
start it from a button, use the editor's `ref`: `ref.current.rename()`.

Without the editor:

```ts
import { findReferences, rename } from "grit-drag";

await rename(grit, "typescript", code, offset, "newName"); // the new code, or throws a RenameError
await findReferences(grit, "typescript", code, offset);    // { name, spans: [{ from, to }] }
```

GritQL finds the names, declarations and scopes, and `rename.ts` works out which belong together.

## Using the engine on its own

```ts
const explorer = new Explorer(grit, "typescript", rules);
const { analysis, tracks } = await explorer.explore(tokenize(code));
analysis.candidates; // every version of the code one rewrite away
tracks;              // for each token, where dragging it can lead
```

`new Grit(backend)` takes any function that can run a GritQL query, if web workers don't suit you.

## How it works

1. `engine.ts` runs every rule, then again for each match on its own. Each result is a possible next version of the code.
2. `instrument.ts` wraps the metavariables on the right of `=>` in marker comments, which shows where each piece of code
   ends up. Tokens keep their ids across the rewrite, so they glide into place.
3. `react/GritDragEditor.tsx` is a CodeMirror editor. When you drag a piece of code, it hands over to `react/Stage.tsx`,
   an SVG overlay that sits exactly on top of the text, where Dragology picks between the versions.
4. `explorer.ts` runs Grit ahead of the drag, and remembers the way back.

## Limits

- Grit matches syntax, not scopes or types. The default rules check what they can, but aren't a compiler.
- Move, hoist, extract and inline are TypeScript only.
- Inline only offers values used exactly once, and checks for the usual ways moving one could change what it is.
- Rename works within one piece of code. It can't follow properties, methods or Rust paths like `self::name`, so it
  refuses those, and inside Rust macros it goes by the surrounding tokens.
- `ascii.ts` works around Grit's WASM build garbling code that follows non-ASCII characters.
- The parsers and Grit itself come to about 11 MB, or 2.5 MB gzipped.

## License

[MIT](LICENSE). The bundled GritQL WebAssembly build and parsers are third-party; see [`src/vendor`](src/vendor).
