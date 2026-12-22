import { defaultKeymap, history, historyKeymap, indentWithTab, isolateHistory } from "@codemirror/commands";
import { Annotation, EditorSelection, EditorState, type Range, StateEffect, StateField } from "@codemirror/state";
import { Decoration, type DecorationSet, drawSelection, EditorView, highlightActiveLineGutter, keymap, lineNumbers } from "@codemirror/view";
import type { DragStatus } from "dragology";
import { type Ref, useCallback, useEffect, useImperativeHandle, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import type { RuleReport } from "../engine.ts";
import { Explorer } from "../explorer.ts";
import type { Grit, Lang } from "../grit.ts";
import type { Rule } from "../rules.ts";
import { codeOf, lex, type Token, tokenize, visibleAt } from "../tokens.ts";
import css from "./GritDragEditor.module.css";
import { FONT, FONT_SIZE, LINE, PAD_TOP, PAD_X } from "./metrics.ts";
import { edit, renaming, startRename } from "./rename.ts";
import { type CodeState, Stage } from "./Stage.tsx";
import tokenCss from "./tokens.module.css";

export type GritDragEditorProps = {
  /** From `createGrit()`. Can be shared between editors. */
  grit: Grit;
  language: Lang;
  /** Keep the array itself stable between renders: a new one means Grit starts over. */
  rules: Rule[];
  defaultValue?: string;
  onChange?: (code: string) => void;
  /** How many matches each rule has, or what's wrong with it, by rule id. */
  onReports?: (reports: Record<string, RuleReport>) => void;
  "aria-label"?: string;
  ref?: Ref<GritDragEditorHandle>;
};
export type GritDragEditorHandle = {
  focus: () => void;
  /** Ask for a new name for whatever is at the cursor. F2 does the same. */
  rename: () => void;
};

let generation = 0;
const load = (code: string): CodeState => ({ tokens: tokenize(code), generation: generation++, shift: 0, slip: 0 });

/** Marks changes that came from a drag, whose tokens we already know. */
const fromDrag = Annotation.define<boolean>();
const setGrabs = StateEffect.define<{ from: number; to: number }[]>();

const colored = (doc: string) =>
  Decoration.set(lex(doc).filter((t) => t.kind !== "ws" && t.kind !== "ident")
    .map((t) => Decoration.mark({ class: tokenCss[t.kind] }).range(t.start, t.end)));
const syntax = StateField.define<DecorationSet>({
  create: (state) => colored(state.doc.toString()),
  update: (deco, tr) => (tr.docChanged ? colored(tr.newDoc.toString()) : deco),
  provide: (f) => EditorView.decorations.from(f),
});
const grabMark = Decoration.mark({ class: css.grab });
const grabs = StateField.define<DecorationSet>({
  create: () => Decoration.none,
  update(deco, tr) {
    deco = deco.map(tr.changes);
    for (const e of tr.effects)
      if (e.is(setGrabs)) deco = Decoration.set(e.value.map((g): Range<Decoration> => grabMark.range(g.from, g.to)));
    return deco;
  },
  provide: (f) => EditorView.decorations.from(f),
});

const theme = EditorView.theme({
  "&": { height: "100%", fontSize: `${FONT_SIZE}px` },
  "&.cm-focused": { outline: "none" },
  ".cm-scroller": { fontFamily: FONT, lineHeight: `${LINE}px`, position: "relative" },
  ".cm-content": { padding: `${PAD_TOP}px 0`, tabSize: "4" },
  ".cm-gutters": { background: "#fff", color: "#98a2b3", border: "0" },
  ".cm-lineNumbers .cm-gutterElement": { padding: "0 8px 0 20px", minWidth: "52px" },
  ".cm-activeLineGutter": { background: "none", color: "var(--gd-ink, #1d2433)" },
  ".cm-line": { padding: `0 ${PAD_X}px` },
});

/**
 * A normal text editor, except that pressing and dragging on a piece of code Grit can move picks it
 * up. While code is moving, Dragology draws it, in an overlay that sits exactly on top of the text.
 * Fills its container, so give that a height.
 */
export function GritDragEditor(props: GritDragEditorProps) {
  const { grit, language, rules, defaultValue = "" } = props;
  const [state, setState] = useState(() => load(defaultValue));
  const [explorer, setExplorer] = useState(() => new Explorer(grit, language, rules));
  const [version, refresh] = useState(0);
  const handlers = useRef(props);
  handlers.current = props;

  // Switch to edited rules once typing pauses and they've been run, so nothing flickers.
  useEffect(() => {
    if (explorer.rules === rules && explorer.grit === grit && explorer.lang === language) return;
    let stale = false;
    const timer = setTimeout(async () => {
      const next = new Explorer(grit, language, rules);
      await next.explore(state.tokens);
      if (!stale) setExplorer(next);
    }, 150);
    return () => {
      stale = true;
      clearTimeout(timer);
    };
  }, [grit, language, rules, state, explorer]);

  useEffect(() => {
    let stale = false;
    // After a drag the answer is usually known already; while typing, wait for a pause.
    const timer = setTimeout(async () => {
      const { analysis } = await explorer.explore(state.tokens);
      if (stale) return;
      refresh((n) => n + 1);
      handlers.current.onReports?.(analysis.reports);
    }, explorer.get(state.tokens) ? 0 : 150);
    return () => {
      stale = true;
      clearTimeout(timer);
    };
  }, [explorer, state]);

  const parent = useRef<HTMLDivElement>(null);
  const view = useRef<EditorView>(null);
  const live = useRef({ state, explorer });
  live.current = { state, explorer };
  const [overlay] = useState(() => Object.assign(document.createElement("div"), { className: css.overlay }));
  const moving = useRef<"dragging" | "settling" | null>(null);
  /** The grabbed token, and how far into it the pointer was, so the caret can follow it. */
  const grabbed = useRef<{ id: string; offset: number } | null>(null);

  const setMoving = useCallback((next: typeof moving.current) => {
    if (moving.current === next) return;
    moving.current = next;
    parent.current?.classList.toggle(css.moving, next !== null);
    document.body.classList.toggle(css.dragging, next === "dragging");
  }, []);

  /** The movable piece of code under the pointer, if any. */
  const movableAt = useCallback((e: MouseEvent, v: EditorView) => {
    if (!(e.target as Element).closest?.(`.${css.grab}`)) return null;
    const { state, explorer } = live.current;
    const tracks = explorer.tracks(state);
    const pos = v.posAtCoords({ x: e.clientX, y: e.clientY });
    if (!tracks || pos === null || codeOf(state.tokens) !== v.state.doc.toString()) return null;
    // posAtCoords rounds to the nearest gap; ask which character is under the pointer instead.
    const at = v.coordsAtPos(pos);
    const token = visibleAt(state.tokens, at && e.clientX < at.left ? pos - 1 : pos);
    return token && tracks.has(token.id) ? { token, pos, state, explorer } : null;
  }, []);

  /** Once the pointer rests on something, get ready for it to be dragged. */
  const resting = useRef<ReturnType<typeof setTimeout>>(undefined);
  const hover = useCallback((e: MouseEvent, v: EditorView) => {
    clearTimeout(resting.current);
    if (e.buttons || moving.current) return;
    resting.current = setTimeout(() => {
      const found = movableAt(e, v);
      found?.explorer.lookAhead(found.state, found.token.id);
    }, 40);
  }, [movableAt]);

  /** On a movable piece of code, wait and see: a click places the caret, a drag picks it up. */
  const press = useCallback((e: MouseEvent, v: EditorView) => {
    // Double-click, shift-click and alt-drag select text as usual.
    if (moving.current === "dragging") return true;
    if (e.button !== 0 || e.detail > 1 || e.shiftKey || e.altKey || e.metaKey || e.ctrlKey) return false;
    const found = movableAt(e, v);
    if (!found) return false;
    const { token, pos, state, explorer } = found;

    v.dispatch({ selection: { anchor: pos }, userEvent: "select.pointer" });
    v.focus();
    explorer.lookAhead(state, token.id); // a head start, in case this becomes a drag
    const stop = () => {
      document.removeEventListener("pointermove", move);
      document.removeEventListener("pointerup", stop);
    };
    const move = (m: PointerEvent) => {
      if (Math.hypot(m.clientX - e.clientX, m.clientY - e.clientY) < 4) return;
      stop();
      if (live.current.state !== state) return; // typed in the meantime
      grabbed.current = { id: token.id, offset: pos - token.start };
      overlay.querySelector(`[data-token="${token.id}"]`)?.dispatchEvent(
        new PointerEvent("pointerdown", { bubbles: true, cancelable: true, clientX: e.clientX, clientY: e.clientY, pointerId: m.pointerId }));
    };
    document.addEventListener("pointermove", move);
    document.addEventListener("pointerup", stop);
    return true;
  }, [overlay, movableAt]);

  useLayoutEffect(() => {
    const place = () => (overlay.style.left = `${v.contentDOM.offsetLeft}px`);
    const v = new EditorView({
      parent: parent.current!,
      state: EditorState.create({
        doc: codeOf(live.current.state.tokens),
        extensions: [
          lineNumbers(), highlightActiveLineGutter(), history(), drawSelection(), EditorState.allowMultipleSelections.of(true), syntax, grabs, theme,
          EditorState.tabSize.of(4),
          EditorView.contentAttributes.of({ "aria-label": handlers.current["aria-label"] ?? "Code" }),
          renaming(() => handlers.current),
          keymap.of([...defaultKeymap, ...historyKeymap, indentWithTab]),
          EditorView.domEventHandlers({ mousedown: press, mousemove: hover, keydown: () => moving.current === "dragging" }),
          EditorState.transactionFilter.of((tr) =>
            tr.docChanged && moving.current === "dragging" && !tr.annotation(fromDrag) ? [] : tr),
          EditorView.updateListener.of((u) => {
            if (u.geometryChanged) place();
            if (u.docChanged && !u.transactions.some((tr) => tr.annotation(fromDrag))) {
              setMoving(null);
              const code = u.state.doc.toString();
              setState(load(code));
              handlers.current.onChange?.(code);
            }
          }),
        ],
      }),
    });
    v.scrollDOM.appendChild(overlay);
    place();
    view.current = v;
    return () => {
      clearTimeout(resting.current);
      setMoving(null);
      v.destroy();
    };
  }, [overlay, press, hover, setMoving]);

  useImperativeHandle(props.ref, () => ({
    focus: () => view.current?.focus(),
    rename: () => void (view.current && !moving.current && startRename(view.current, () => handlers.current)),
  }), []);

  // Underline what can be dragged, once Grit has looked at the code as it is now.
  const explored = explorer.get(state.tokens);
  useEffect(() => {
    const v = view.current!;
    if (!explored || codeOf(state.tokens) !== v.state.doc.toString()) return;
    const tracks = explorer.tracks(state)!;
    const ranges: { from: number; to: number }[] = [];
    let at = 0;
    for (const t of state.tokens) {
      if (tracks.has(t.id)) ranges.push({ from: at, to: at + t.text.length });
      at += t.text.length;
    }
    v.dispatch({ effects: setGrabs.of(ranges) });
  }, [state, explorer, explored, version]);

  const drop = useCallback((next: CodeState) => {
    const v = view.current!;
    // Back to the real scroll position, with an animation.
    setState({ ...next, passing: false, shift: 0, slip: 0 });
    const change = edit(v.state.doc.toString(), codeOf(next.tokens));
    if (change.from === change.to && !change.insert) return;
    const start = grabbed.current && offsetOf(next.tokens, grabbed.current.id);
    const named = newName(live.current.state.tokens, next.tokens);
    v.dispatch({
      changes: change,
      // If the rule made up a name, select it everywhere, ready to be typed over.
      selection: named.length > 1 ? EditorSelection.create(named.map(([from, to]) => EditorSelection.range(from, to)))
        : start == null ? undefined : { anchor: start + grabbed.current!.offset },
      annotations: [fromDrag.of(true), isolateHistory.of("full")], // one undo step per drag
      userEvent: "move.drop",
    });
    handlers.current.onChange?.(codeOf(next.tokens));
  }, []);

  const track = useCallback((s: DragStatus<CodeState>) => {
    if (s.type === "dragging") setMoving("dragging");
    else if (moving.current) setMoving(s.springOrigin ? "settling" : null);
  }, [setMoving]);
  const lookAhead = useCallback(
    (s: CodeState) => void (grabbed.current && explorer.lookAhead(s, grabbed.current.id)), [explorer]);

  return (
    <div className={css.editor} ref={parent}>
      {explored && createPortal(
        <Stage key={state.generation} state={state} explorer={explorer} explored={explored}
          onDrag={lookAhead} onDrop={drop} onStatus={track} />, overlay)}
    </div>
  );
}

function offsetOf(tokens: Token[], id: string): number | null {
  let at = 0;
  for (const t of tokens) {
    if (t.id === id) return at;
    at += t.text.length;
  }
  return null;
}

/** Where an identifier that wasn't there before has been put, if a rule introduced one. */
function newName(before: Token[], after: Token[]): [number, number][] {
  const old = new Set(before.map((t) => t.id));
  const places = new Map<string, [number, number][]>();
  let at = 0;
  for (const t of after) {
    const end = at + t.text.length;
    if (t.kind === "ident" && !old.has(t.id)) places.set(t.text, [...(places.get(t.text) ?? []), [at, end]]);
    at = end;
  }
  return [...places.values()].find((p) => p.length > 1) ?? [];
}
