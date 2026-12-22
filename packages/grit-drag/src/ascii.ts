/**
 * Grit's WASM build mixes up UTF-8 and UTF-16 offsets, and garbles any code that comes after a
 * non-ASCII character. So Grit only ever sees ASCII: other characters are spelled out in a form
 * that is legal wherever the original was (identifiers, strings, comments), then restored.
 */
const spell = (s: string, wrap: (hex: string) => string) =>
  s.replace(/[^\x00-\x7f]/gu, (c) => wrap(c.codePointAt(0)!.toString(16)));

export function toAscii(text: string): string {
  // A Rust char literal has to stay one character long, so use an (oddly long) escape there.
  if (/^'[^\x00-\x7f]'$/u.test(text)) return spell(text, (hex) => `\\u{${hex.padStart(10, "0")}}`);
  return spell(text, (hex) => `Zq_${hex}_qZ`);
}

export const fromAscii = (text: string) =>
  text.replace(/Zq_([0-9a-f]+)_qZ|\\u\{([0-9a-f]{10})\}/g, (_, a, b) => String.fromCodePoint(parseInt(a ?? b, 16)));

/** Converts offsets into `toAscii`-ed code, given the original's tokens, back to offsets in the original. */
export function offsetsFromAscii(tokens: { text: string }[]): (offset: number) => number {
  const starts: { ascii: number; original: number; text: string }[] = [];
  let ascii = 0;
  let original = 0;
  for (const t of tokens) {
    const text = toAscii(t.text);
    if (text !== t.text) starts.push({ ascii, original, text });
    ascii += text.length;
    original += t.text.length;
  }
  return (offset) => {
    const t = starts.findLast((s) => s.ascii <= offset);
    if (!t) return offset;
    const inside = Math.min(offset - t.ascii, t.text.length);
    return t.original + fromAscii(t.text.slice(0, inside)).length + (offset - t.ascii - inside);
  };
}
