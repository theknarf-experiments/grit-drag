/**
 * Grit reports where metavariables were *before* a rewrite, but not where they land. To find out,
 * we wrap every metavariable on the right of a `=>` in marker comments, run the rule, and read
 * the markers back out of the result.
 *
 * Names that start with an underscore are left out, for code that should make way but not be draggable.
 *
 * Line breaks inside a replacement are marked too, because Grit starts the new line at column 0.
 */
const mark = (name: string) => (name.startsWith("_") ? `$${name}` : `/*@<${name}*/$${name}/*@>${name}*/`);

// Snippets, strings and comments, so an arrow function's `=>` inside a snippet isn't taken for a rewrite.
const PIECE = /`(?:\\[\s\S]|[^`\\])*`|"(?:\\[\s\S]|[^"\\])*"|\/\/[^\n]*|=>|\$[A-Za-z_]\w*|\s+|[\s\S]/g;

export function instrument(rule: string): string {
  let afterArrow = false;
  return rule.replace(PIECE, (piece) => {
    if (/^\s+$/.test(piece) || piece.startsWith("//")) return piece;
    const isTarget = afterArrow;
    afterArrow = piece === "=>";
    if (!isTarget) return piece;
    if (piece.startsWith("$")) return `\`${mark(piece.slice(1))}\``;
    if (!piece.startsWith("`")) return piece;
    const marked = piece.replace(/\$([A-Za-z_]\w*)/g, (_, name) => mark(name));
    return marked.includes("\n") ? "`/*@in*/" + marked.slice(1).replaceAll("\n", "\n/*@nl*/") : marked;
  });
}

export type Part = { text: string; variable: string | null };

const MARKER = /\/\*@([<>])(\w+)\*\//g;

/** Split marked output into plain parts and top-level marked regions. Nested markers are dropped. */
export function parseMarked(marked: string): Part[] {
  const parts: Part[] = [];
  let depth = 0;
  let last = 0;
  let text = "";
  for (const m of marked.matchAll(MARKER)) {
    text += marked.slice(last, m.index);
    last = m.index + m[0].length;
    if (m[1] === "<") {
      if (depth++ === 0) {
        parts.push({ text, variable: null });
        text = "";
      }
    } else if (--depth === 0) {
      parts.push({ text, variable: m[2] });
      text = "";
    }
  }
  parts.push({ text: text + marked.slice(last), variable: null });
  return parts;
}

/** Collects output, giving the lines of a multi-line replacement the indentation of its first. */
export class Output {
  text = "";
  private indent = "";

  add(marked: string) {
    let last = 0;
    for (const m of marked.matchAll(/\/\*@(in|nl)\*\//g)) {
      this.text += marked.slice(last, m.index);
      last = m.index + m[0].length;
      if (m[1] === "in") this.indent = /(?:^|\n)([ \t]*)[^\n]*$/.exec(this.text)![1];
      else this.text += this.indent;
    }
    this.text += marked.slice(last);
  }
}
