export type Kind = "ws" | "comment" | "string" | "number" | "keyword" | "ident" | "punct";
export type RawToken = { text: string; kind: Kind; start: number; end: number };
/** `id` is the token's identity across rewrites: it's what lets code glide instead of cross-fading. */
export type Token = { id: string; text: string; kind: Kind };

const KEYWORDS = new Set(
  ("const let var function return if else for while of in new type interface import export from async await " +
    "fn mut pub struct enum impl trait use mod match loop self Self where as move ref true false null undefined").split(" "),
);

// A display-level lexer, good enough for both TypeScript and Rust. Grit does the real parsing.
const LEX =
  /(\s+)|(\/\/[^\n]*|\/\*[\s\S]*?\*\/)|("(?:\\[\s\S]|[^"\\])*"|`(?:\\[\s\S]|[^`\\])*`|'(?:\\[^\n]|[^'\\\n])'|'(?:\\.|[^'\\\n])*'(?!\w))|(\d[\w.]*)|([\p{L}_$][\p{L}\p{N}_$]*)|(=>|->|::|===|!==|==|!=|<=|>=|&&|\|\||[\s\S])/gu;

export function lex(code: string): RawToken[] {
  const out: RawToken[] = [];
  for (const m of code.matchAll(LEX)) {
    const text = m[0];
    const kind: Kind = m[1] ? "ws" : m[2] ? "comment" : m[3] ? "string" : m[4] ? "number"
      : m[5] ? (KEYWORDS.has(text) ? "keyword" : "ident") : "punct";
    out.push({ text, kind, start: m.index, end: m.index + text.length });
  }
  return out;
}

let counter = 0;
export const freshId = () => `t${counter++}`;

export const tokenize = (code: string): Token[] =>
  lex(code).map(({ text, kind }) => ({ id: freshId(), text, kind }));

export const codeOf = (tokens: Token[]) => tokens.map((t) => t.text).join("");

// Width in cells of text outside ASCII. The browser swaps in a real measurement; see metrics.ts.
let measure = (text: string) => text.length;
export const setMeasure = (f: typeof measure) => void (measure = f);
export const widthOf = (text: string) => (/^[\x20-\x7e]*$/.test(text) ? text.length : measure(text));

/** Where a column ends up after some whitespace, given tab stops every 4 cells. */
const advance = (col: number, ws: string) => {
  for (const c of ws) col += c === "\t" ? 4 - (col % 4) : 1;
  return col;
};

/** The visible token containing a character, and where it starts. */
export function visibleAt(tokens: Token[], pos: number): (Token & { start: number }) | null {
  let start = 0;
  for (const t of tokens) {
    if (pos < start + t.text.length) return t.kind === "ws" ? null : { ...t, start };
    start += t.text.length;
  }
  return null;
}

export type Pos = { line: number; col: number };

/** Line and column of every visible token. */
export function layout(tokens: Token[]): Map<string, Pos> {
  const out = new Map<string, Pos>();
  let line = 0;
  let col = 0;
  for (const t of tokens) {
    if (t.kind !== "ws") out.set(t.id, { line, col });
    const nl = t.text.lastIndexOf("\n");
    if (nl < 0) col = t.kind === "ws" ? advance(col, t.text) : col + widthOf(t.text);
    else {
      line += t.text.split("\n").length - 1;
      const last = t.text.slice(nl + 1);
      col = t.kind === "ws" ? advance(0, last) : widthOf(last);
    }
  }
  return out;
}
