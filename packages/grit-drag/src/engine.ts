import { fromAscii, toAscii } from "./ascii.ts";
import type { Grit, GritRange, Lang } from "./grit.ts";
import { instrument, Output, parseMarked } from "./instrument.ts";
import type { Rule } from "./rules.ts";
import { codeOf, freshId, layout, lex, type RawToken, type Token } from "./tokens.ts";

/** One rule applied to one match: a possible next version of the code. */
export type Candidate = {
  rule: Rule;
  tokens: Token[];
  /** Ids of the tokens each moved metavariable brought along. */
  regions: string[][];
};
export type RuleReport = { matches: number; error?: string };
export type Analysis = { candidates: Candidate[]; reports: Record<string, RuleReport> };

const visible = <T extends { kind: string }>(ts: T[]) => ts.filter((t) => t.kind !== "ws");
const sameText = (a: { text: string }[], b: { text: string }[]) =>
  a.length === b.length && a.every((t, i) => t.text === b[i].text);
/** A piece of the new code, and the range of the old code it came from. */
type Placed = { start: number; end: number; from: GritRange };

export async function analyze(grit: Grit, lang: Lang, tokens: Token[], rules: Rule[]): Promise<Analysis> {
  tokens = tokens.map((t) => ({ ...t, text: toAscii(t.text) }));
  const code = codeOf(tokens);
  const reports: Analysis["reports"] = {};
  const found = await Promise.all(rules.filter((r) => r.enabled !== false).map(async (rule) => {
    try {
      const all = await grit.run(lang, toAscii(rule.pattern), code);
      const roots = all?.original.ranges ?? [];
      reports[rule.id] = { matches: roots.length };
      return await Promise.all(roots.map((root) => applyAt(grit, lang, tokens, code, rule, root)));
    } catch (e) {
      reports[rule.id] = { matches: 0, error: e instanceof Error ? e.message : String(e) };
      return [];
    }
  }));
  const seen = new Set([fromAscii(code)]);
  const candidates = found.flat().filter((c) => {
    if (!c || seen.has(codeOf(c.tokens))) return false;
    seen.add(codeOf(c.tokens));
    return true;
  }) as Candidate[];
  return { candidates, reports };
}

/** A pattern that matches this exact range. Grit's range() alone also matches anything inside it. */
function exactly({ start, end }: GritRange): string {
  const from = `start_line=${start.line}, start_column=${start.column}`;
  const to = `end_line=${end.line}, end_column=${end.column}`;
  return `range(${from}, ${to}), not range(start_line=${start.line}, start_column=${start.column + 1}), ` +
    `not range(end_line=${end.line}, end_column=${end.column - 1})`;
}

async function applyAt(grit: Grit, lang: Lang, tokens: Token[], code: string, rule: Rule, root: GritRange): Promise<Candidate | null> {
  const res = await grit.run(lang, `and { ${exactly(root)}, ${instrument(toAscii(rule.pattern))}\n}`, code);
  if (!res) return null;

  const parts = parseMarked(res.rewritten);
  const ranges = new Map(res.original.variables.map((v) =>
    [v.name.replace(/^\$/, ""), [...v.ranges].sort((a, b) => a.startByte - b.startByte)]));
  const counts = new Map<string, number>();
  const out = new Output();
  const placed: Placed[] = [];
  for (const { text, variable } of parts) {
    const start = out.text.length;
    out.add(text);
    if (variable === null) continue;
    // Match each marked region to the source range it came from.
    const total = parts.filter((p) => p.variable === variable).length;
    const k = counts.get(variable) ?? 0;
    counts.set(variable, k + 1);
    const own = ranges.get(variable) ?? [];
    let from: GritRange | undefined;
    if (own.length === 1) from = own[0];
    else if (own.length === total) from = own[k];
    else if (own.length === 0)
      // A computed value such as text($b) has no range, so look for a piece with the same text.
      from = [...ranges.values()].flat().find((r) => code.slice(r.startByte, r.endByte) === text);
    if (from) placed.push({ start, end: out.text.length, from });
  }
  return { rule, ...identify(tokens, tidy(code, out.text, placed), placed) };
}

/** Deleting a statement leaves an empty line behind if it was indented, or came first. Drop that line. */
function tidy(before: string, after: string, placed: Placed[]): string {
  const drop = (index: number, length: number) => {
    after = after.slice(0, index) + after.slice(index + length);
    for (const p of placed) {
      if (p.start > index) p.start -= length;
      if (p.end > index) p.end -= length;
    }
  };
  if (after.startsWith("\n") && !before.startsWith("\n")) drop(0, 1);
  const EMPTY = /^[ \t]+\n/m;
  if (!EMPTY.test(before)) for (let m; (m = EMPTY.exec(after)); ) drop(m.index, m[0].length);
  return after;
}

/** Lex the new code, giving each token the id of the old token it came from. */
function identify(
  tokens: Token[],
  code: string,
  placed: Placed[],
) {
  let offset = 0;
  const old = visible(tokens.map((t) => ({ ...t, start: offset, end: (offset += t.text.length) })));
  const next = lex(code);
  const ids = new Map<RawToken, string>();
  const used = new Set<string>();
  const regions: string[][] = [];

  for (const p of placed) {
    const src = old.filter((t) => t.start >= p.from.startByte && t.end <= p.from.endByte);
    const dst = visible(next).filter((t) => t.start >= p.start && t.end <= p.end);
    if (!sameText(src, dst)) continue;
    const region: string[] = [];
    src.forEach((t, i) => {
      if (used.has(t.id)) return; // the second copy of a duplicated metavariable gets new ids
      used.add(t.id);
      ids.set(dst[i], t.id);
      region.push(t.id);
    });
    if (region.length) regions.push(region);
  }

  // Everything else stays put, more or less: line it up with a longest common subsequence.
  const a = old.filter((t) => !used.has(t.id));
  const b = visible(next).filter((t) => !ids.has(t));
  for (const [i, j] of lcs(a, b)) ids.set(b[j], a[i].id);

  return {
    tokens: next.map((t): Token => ({ id: ids.get(t) ?? freshId(), text: fromAscii(t.text), kind: t.kind })),
    regions,
  };
}

function lcs(a: { text: string }[], b: { text: string }[]): [number, number][] {
  const w = b.length + 1;
  const len = new Uint32Array((a.length + 1) * w);
  for (let i = a.length - 1; i >= 0; i--)
    for (let j = b.length - 1; j >= 0; j--)
      len[i * w + j] = a[i].text === b[j].text
        ? len[(i + 1) * w + j + 1] + 1
        : Math.max(len[(i + 1) * w + j], len[i * w + j + 1]);
  const out: [number, number][] = [];
  for (let i = 0, j = 0; i < a.length && j < b.length; ) {
    if (a[i].text === b[j].text) out.push([i++, j++]);
    else if (len[(i + 1) * w + j] >= len[i * w + j + 1]) i++;
    else j++;
  }
  return out;
}

/** Where dragging a token can take it. */
export type Track = {
  candidate: Candidate;
  /** Everything that moves along with the token. */
  held: string[];
  /** How far the token travels on screen, in lines and columns. */
  dLine: number;
  dCol: number;
  /**
   * Lines the rest of the view scrolls by. When a line is added right where the token is, the code
   * above makes room by moving up, so pulling something out of a line really does pull it upwards.
   */
  shift: number;
};

const lineCount = (tokens: Token[]) => tokens.reduce((n, t) => n + t.text.split("\n").length - 1, 0);

/**
 * For each token, the places dragging it can lead to: at most one in each direction. If one candidate
 * is preferred, it always gets its direction.
 */
export function tracksByToken(tokens: Token[], candidates: Candidate[], preferred?: Candidate): Map<string, Track[]> {
  const here = layout(tokens);
  const lines = lineCount(tokens);
  const out = new Map<string, Sized[]>();
  const order = (a: Sized, b: Sized) =>
    Number(b.candidate === preferred) - Number(a.candidate === preferred) || closer(a, b);
  for (const candidate of candidates) {
    const there = layout(candidate.tokens);
    const added = lineCount(candidate.tokens) - lines;
    const move = (id: string) => ({ dLine: there.get(id)!.line - here.get(id)!.line, dCol: there.get(id)!.col - here.get(id)!.col });
    for (const region of candidate.regions)
      for (const id of region) {
        const { dLine: raw, dCol } = move(id);
        const shift = raw === 0 ? -added : 0;
        const dLine = raw + shift;
        // Small sideways nudges (a condition gaining `!(`) are side effects, not destinations.
        if (dLine === 0 && Math.abs(dCol) < 3) continue;
        const held = raw === 0 ? region : candidate.regions.filter((r) => move(r[0]).dLine === raw).flat();
        const track = { candidate, held, dLine, dCol, shift, size: region.length,
          // Moving down as a line above goes away, the token really passes one more line than it seems to.
          distance: Math.abs(dLine) + (raw > 0 ? Math.max(0, -added) : 0) };
        // One place per direction, or it would be hard to aim. The nearest wins, since the drag can
        // carry on from there; then the one that moves least, so grabbing `*` in `a * b + c` means `a * b`.
        const direction = (t: Track) => (t.dLine ? `v${Math.sign(t.dLine)}` : `h${Math.sign(t.dCol)}`);
        const tracks = out.get(id) ?? [];
        const rival = tracks.findIndex((t) => direction(t) === direction(track));
        if (rival < 0) tracks.push(track);
        else if (order(track, tracks[rival]) < 0) tracks[rival] = track;
        out.set(id, tracks);
      }
  }
  return out;
}

type Sized = Track & { size: number; distance: number };
const closer = (a: Sized, b: Sized) =>
  a.distance - b.distance || a.size - b.size ||
  a.candidate.regions.flat().length - b.candidate.regions.flat().length || Math.abs(a.dCol) - Math.abs(b.dCol);
