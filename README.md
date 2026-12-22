# grit-drag

Drag code to refactor it. Each [GritQL](https://docs.grit.io/language/overview) rewrite becomes a drag
gesture, using [Dragology](https://declarative-dragging.github.io/). Works on TypeScript and Rust, all in the browser.

**[Try it](https://experiments.theknarf.com/grit-drag/)**

- [`packages/grit-drag`](packages/grit-drag): the library, with an editor component and the engine behind it
- [`packages/example`](packages/example): an app that uses it, with editable rules

```bash
mise install    # Node and pnpm, at the versions in mise.toml
pnpm install
pnpm dev        # runs the example in mprocs, at http://localhost:5173 (q to quit)
pnpm test
```

The example uses the library's source directly, so there's no need to build it while developing.

Pushing to `main` tests, builds and deploys the example to GitHub Pages.

## License

[MIT](LICENSE). The bundled GritQL WebAssembly build and parsers are third-party, under
[their own license](packages/grit-drag/src/vendor/LICENSE).
