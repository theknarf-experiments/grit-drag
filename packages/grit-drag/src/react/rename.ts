import { isolateHistory } from "@codemirror/commands";
import { type EditorState, StateEffect, StateField } from "@codemirror/state";
import { Decoration, EditorView, keymap, showTooltip, type Tooltip } from "@codemirror/view";
import type { Grit, Lang } from "../grit.ts";
import { findReferences, type References, rename, RenameError } from "../rename.ts";
import css from "./GritDragEditor.module.css";

/** A rename in progress, or just the reason there can't be one. */
type Session = { pos: number; references?: References; error?: string };
type Source = () => { grit: Grit; language: Lang };

const setSession = StateEffect.define<Session | null>();
const reference = Decoration.mark({ class: css.reference });

const message = (e: unknown) => {
  if (!(e instanceof RenameError)) console.error(e);
  return e instanceof RenameError ? e.message : "Couldn't rename this. The code may have a syntax error.";
};

/** Ask for a new name for whatever is at the cursor, right there in the editor. */
export async function startRename(view: EditorView, source: Source) {
  const { doc, selection } = view.state;
  const { grit, language } = source();
  let session: Session;
  try {
    const references = await findReferences(grit, language, doc.toString(), selection.main.head);
    session = { pos: references.spans.findLast((s) => s.from <= selection.main.head)!.from, references };
  } catch (e) {
    session = { pos: selection.main.head, error: message(e) };
  }
  if (view.state.doc.eq(doc) && view.state.selection.eq(selection)) view.dispatch({ effects: setSession.of(session) });
}

/** F2 to rename, as in most editors. */
export function renaming(source: Source) {
  const field = StateField.define<Session | null>({
    create: () => null,
    update(session, tr) {
      for (const e of tr.effects) if (e.is(setSession)) return e.value;
      return tr.docChanged || tr.selection ? null : session;
    },
    provide: (f) => [
      showTooltip.from(f, (session) => session && tooltip(session, f, source)),
      EditorView.decorations.from(f, (session) =>
        Decoration.set((session?.references?.spans ?? []).map((s) => reference.range(s.from, s.to)))),
    ],
  });
  return [
    field,
    keymap.of([
      { key: "F2", preventDefault: true, run: (view) => (startRename(view, source), true) },
      { key: "Escape", run: (view) => !!view.state.field(field) && (view.dispatch({ effects: setSession.of(null) }), true) },
    ]),
  ];
}

function tooltip(session: Session, field: StateField<Session | null>, source: Source): Tooltip {
  const { pos, references, error } = session;
  return {
    pos,
    create(view) {
      const dom = Object.assign(document.createElement("div"), { className: css.rename });
      const note = Object.assign(document.createElement("div"), { className: css.note });
      if (!references) {
        note.textContent = error!;
        note.classList.add(css.problem);
        note.setAttribute("role", "alert");
        dom.append(note);
        return { dom };
      }

      const { name, spans } = references;
      const help = `Enter to rename ${spans.length === 1 ? "1 place" : `${spans.length} places`}, Esc to cancel`;
      const input = Object.assign(document.createElement("input"), { className: css.renameInput, value: name, spellcheck: false });
      input.setAttribute("aria-label", `New name for ${name}`);
      input.setAttribute("autocapitalize", "off");
      note.setAttribute("role", "status");
      note.textContent = help;
      const fit = () => (input.style.width = `${Math.max(12, input.value.length + 2)}ch`);
      const say = (text: string, problem: boolean) => {
        note.textContent = text;
        note.classList.toggle(css.problem, problem);
        input.setAttribute("aria-invalid", String(problem));
      };
      const isOpen = () => view.state.field(field, false) === session;
      const close = () => {
        if (!isOpen()) return;
        view.dispatch({ effects: setSession.of(null) });
      };
      let busy = false;
      const submit = async () => {
        if (busy) return;
        busy = true;
        const { grit, language } = source();
        const before = view.state;
        try {
          const code = await rename(grit, language, before.doc.toString(), pos, input.value.trim());
          if (!isOpen()) return; // cancelled, or the code changed
          view.focus();
          view.dispatch({
            changes: lineEdits(before, code),
            effects: setSession.of(null),
            annotations: isolateHistory.of("full"),
            userEvent: "input.rename",
          });
        } catch (e) {
          say(message(e), true);
        } finally {
          busy = false;
        }
      };
      input.addEventListener("input", () => (fit(), say(help, false)));
      input.addEventListener("keydown", (e) => {
        if (e.isComposing) return;
        if (e.key === "Enter") submit();
        else if (e.key === "Escape") (view.focus(), close());
        else return;
        e.preventDefault();
      });
      // Not straight away: this also fires while the editor is taking the box away.
      input.addEventListener("blur", () => setTimeout(() => document.hasFocus() && document.activeElement !== input && close()));
      fit();
      dom.append(input, note);
      return { dom, mount: () => (input.focus(), input.select()) };
    },
  };
}

/** Renaming never adds or removes lines, so change each line on its own and leave the rest alone. */
function lineEdits(state: EditorState, code: string) {
  return code.split("\n").flatMap((text, i) => {
    const line = state.doc.line(i + 1);
    if (line.text === text) return [];
    const { from, to, insert } = edit(line.text, text);
    return { from: line.from + from, to: line.from + to, insert };
  });
}

/** The smallest single edit that turns one string into another. */
export function edit(a: string, b: string) {
  let from = 0;
  while (from < a.length && from < b.length && a[from] === b[from]) from++;
  let end = 0;
  while (end < a.length - from && end < b.length - from && a[a.length - 1 - end] === b[b.length - 1 - end]) end++;
  return { from, to: a.length - end, insert: b.slice(from, b.length - end) };
}
