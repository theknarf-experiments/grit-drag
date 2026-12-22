import { describe, expect, it } from "vitest";
import { analyze, tracksByToken } from "../src/engine.ts";
import { Explorer, type Place } from "../src/explorer.ts";
import type { Lang } from "../src/grit.ts";
import { instrument, parseMarked } from "../src/instrument.ts";
import { defaultRules as RULES, type Rule } from "../src/rules.ts";
import { drag } from "./drag.ts";
import { SAMPLES } from "./samples.ts";
import { grit } from "./setup.ts";
import { codeOf, lex, tokenize } from "../src/tokens.ts";

const get = (lang: Lang, id: string) => RULES[lang].find((r) => r.id === id)!;
const custom = (pattern: string): Rule => ({ id: "x", name: "x", color: "#000", enabled: true, pattern });
const results = async (lang: Lang, code: string, rules: Rule[]) => {
  const { candidates, reports } = await analyze(grit, lang, tokenize(code), rules);
  return { codes: candidates.map((c) => codeOf(c.tokens)), reports };
};

describe("instrument", () => {
  it("marks only metavariables that are rewrite targets", () => {
    expect(instrument("`($x) => $y` where { $a => $b } => `f($x)`")).toBe(
      "`($x) => $y` where { $a => `/*@<b*/$b/*@>b*/` } => `f(/*@<x*/$x/*@>x*/)`");
  });
  it("reads top-level markers and drops nested ones", () => {
    expect(parseMarked("a /*@<x*/1 /*@<y*/2/*@>y*//*@>x*/ b")).toEqual([
      { text: "a ", variable: null }, { text: "1 2", variable: "x" }, { text: " b", variable: null }]);
  });
});

it("lexes losslessly", () => {
  for (const code of [...Object.values(SAMPLES), "fn f<'a>(x: &'a str) { let c = 'x'; }", "const s = \"é😀\"; // hi"])
    expect(lex(code).map((t) => t.text).join("")).toBe(code);
});

describe.each(["typescript", "rust"] as Lang[])("%s stock rules", (lang) => {
  it.each(RULES[lang].filter((r) => ["flip", "reorder", "params", "args"].includes(r.id)).map((r) => [r.id, r] as const))(
    "%s gives exactly what plain Grit gives", async (_, rule) => {
      const code = SAMPLES[lang];
      const plain = await grit.run(lang, rule.pattern, code);
      const { codes } = await results(lang, code, [rule]);
      expect(codes.length).toBeGreaterThan(0);
      // With a single match, plain Grit's whole-file rewrite is that one candidate.
      if (plain!.original.ranges.length === 1) expect(codes).toEqual([plain!.rewritten]);
      for (const c of codes) expect(c).not.toContain("/*@");
    });

  it("offers a clean, uniquely keyed state for every candidate", async () => {
    const tokens = tokenize(SAMPLES[lang]);
    const { candidates } = await analyze(grit, lang, tokens, RULES[lang]);
    for (const c of candidates) {
      const ids = c.tokens.filter((t) => t.kind !== "ws").map((t) => t.id);
      expect(new Set(ids).size).toBe(ids.length);
      const text = new Map(tokens.map((t) => [t.id, t.text]));
      for (const t of c.tokens) if (t.kind !== "ws" && text.has(t.id)) expect(t.text).toBe(text.get(t.id));
    }
    const names = new Set([...tracksByToken(tokens, candidates).values()].flat().map((t) => t.candidate.rule.id));
    expect(names).toEqual(new Set(["flip", "reorder", "params", "args", ...(lang === "typescript" ? ["move", "hoist", "extract", "inline"] : [])]));
  });

  it("flip then unflip is a round trip", async () => {
    const flipped = await results(lang, SAMPLES[lang], [get(lang, "flip")]);
    const back = await results(lang, flipped.codes[0], [get(lang, "unflip")]);
    expect(back.codes).toEqual([SAMPLES[lang]]);
  });
});

describe("awkward matches", () => {
  it("flips an outer if without touching the nested one", async () => {
    const { codes } = await results("typescript",
      "if (a) { if (b) { x(); } else { y(); } } else { z(); }\n", [get("typescript", "flip")]);
    expect(codes).toContain("if (!(a)) { z(); } else { if (b) { x(); } else { y(); } }\n");
    expect(codes).toContain("if (a) { if (!(b)) { y(); } else { x(); } } else { z(); }\n");
    expect(codes).toHaveLength(2);
  });
  it("swaps nested calls separately", async () => {
    const { codes } = await results("rust", "fn m() { f(g(1, 2), 3); }\n", [get("rust", "args")]);
    expect(codes.sort()).toEqual(["fn m() { f(3, g(1, 2)); }\n", "fn m() { f(g(2, 1), 3); }\n"]);
  });
  it.each([
    ["typescript", "{\n  const a = 1;\n}\nconst b = 2;\n"],
    ["rust", "fn m() {\n    {\n        let a = 1;\n    }\n    let b = 2;\n}\n"],
  ] as [Lang, string][])("won't reorder across the end of a block in %s", async (lang, code) => {
    expect((await results(lang, code, [get(lang, "reorder")])).codes).toEqual([]);
  });
  it("won't reorder a declaration past one it depends on", async () => {
    const { codes } = await results("rust", "fn m() { let x = 1; let y = x; }\n", [get("rust", "reorder")]);
    expect(codes).toEqual([]);
  });
  // Grit's WASM build garbles everything after a non-ASCII character; see src/ascii.ts.
  it("survives non-ASCII text", async () => {
    const ts = await results("typescript", 'const s = "é😀日本"; foo(1, "ø"); // ✓\nfoo(3, 4);\n', [get("typescript", "args")]);
    expect(ts.codes).toEqual([
      'const s = "é😀日本"; foo("ø", 1); // ✓\nfoo(3, 4);\n', 'const s = "é😀日本"; foo(1, "ø"); // ✓\nfoo(4, 3);\n']);
    const rs = await results("rust", "fn m() { let c = '日'; foo('é', 2); }\n", [get("rust", "args")]);
    expect(rs.codes).toEqual(["fn m() { let c = '日'; foo(2, 'é'); }\n"]);
  });
  it("prefers the smaller change when two rules lead to the same place", async () => {
    const tokens = tokenize(SAMPLES.rust);
    const { candidates } = await analyze(grit, "rust", tokens, RULES.rust);
    const tracks = tracksByToken(tokens, candidates);
    const ruleFor = (text: string) => tracks.get(tokens.find((t) => t.text === text)!.id)!.map((t) => t.candidate.rule.id);
    expect(ruleFor("200")).toEqual(["args"]);
    expect(ruleFor("green")).toEqual(["params"]);
  });
  it("reports a broken pattern without losing the other rules", async () => {
    const { codes, reports } = await results("typescript", "foo(1, 2);\n", [custom("`foo( => "), get("typescript", "args")]);
    expect(reports.x.error).toBeTruthy();
    expect(codes).toEqual(["foo(2, 1);\n"]);
  });
});

describe.each(["typescript", "rust"] as Lang[])("%s multi-step drags", (lang) => {
  it("can carry any of three declarations to any position", async () => {
    const start = tokenize(SAMPLES[lang]);
    const explorer = new Explorer(grit, lang, RULES[lang]);
    const order = (code: string) => [...code.matchAll(/(?:const|let) (gamma|alpha|bravo)/g)].map((m) => m[1]);
    for (const name of ["gamma", "alpha", "bravo"]) {
      const id = start.find((t) => t.text === name)!.id;
      const reached = new Set<number>();
      const queue = [start];
      while (queue.length) {
        const tokens = queue.pop()!;
        const at = order(codeOf(tokens)).indexOf(name);
        if (reached.has(at)) continue;
        reached.add(at);
        for (const t of (await explorer.explore(tokens)).tracks.get(id) ?? []) queue.push(t.candidate.tokens);
      }
      expect(reached).toEqual(new Set([0, 1, 2]));
    }
  });
  it("recognises code it has seen before after going there and back", async () => {
    const start = tokenize(SAMPLES[lang]);
    const explorer = new Explorer(grit, lang, [get(lang, "reorder")]);
    const [there] = (await explorer.explore(start)).analysis.candidates;
    const back = (await explorer.explore(there.tokens)).analysis.candidates.find((c) => codeOf(c.tokens) === SAMPLES[lang])!;
    expect(explorer.get(back.tokens)).toBe(explorer.get(start));
  });
});

describe("dragging out of a function", () => {
  const hoist = (code: string) => results("typescript", code, [get("typescript", "hoist")]).then((r) => r.codes);
  const extract = (code: string) => results("typescript", code, [get("typescript", "extract")]).then((r) => r.codes);

  it("hoists a declaration above the function, from any line", async () => {
    expect(await hoist("function f() {\n  const a = 1;\n  const b = 2;\n  return a + b;\n}\n")).toEqual([
      "const a = 1;\nfunction f() {\n  const b = 2;\n  return a + b;\n}\n",
      "const b = 2;\nfunction f() {\n  const a = 1;\n  return a + b;\n}\n"]);
  });
  it("hoists out of a nested block, keeping indentation", async () => {
    expect(await hoist("function f(p: number) {\n  if (p) {\n    const a = p * 2;\n    g(a);\n  }\n}\n")).toEqual([
      "function f(p: number) {\n  const a = p * 2;\n  if (p) {\n    g(a);\n  }\n}\n"]);
  });
  it.each([
    ["uses a parameter", "function f(p: number) {\n  const a = p * 2;\n  return a;\n}\n"],
    ["uses a local", "function f() {\n  let n = 1;\n  const a = n * 2;\n  return a;\n}\n"],
    ["calls something", "function f() {\n  const a = g();\n  return a;\n}\n"],
    ["has a name that's taken outside", "function f() {\n  const a = 1;\n  return a;\n}\nconst b = a;\n"],
  ])("won't hoist a value that %s", async (_, code) => expect(await hoist(code)).toEqual([]));

  it("extracts each expression into its own declaration", async () => {
    expect(await extract("function f(p: number) {\n  return p * 2 + 1;\n}\n")).toEqual([
      "function f(p: number) {\n  const extracted = p * 2 + 1;\n  return extracted;\n}\n",
      "function f(p: number) {\n  const extracted = p * 2;\n  return extracted + 1;\n}\n",
      "function f(p: number) {\n  const extracted = 2;\n  return p * extracted + 1;\n}\n",
      "function f(p: number) {\n  const extracted = 1;\n  return p * 2 + extracted;\n}\n"]);
  });
  it("puts it above the right statement when an earlier one looks the same", async () => {
    expect(await extract("const a = 900;\nif (b < 900) {\n  c();\n}\n")).toContain(
      "const a = 900;\nconst extracted = 900;\nif (b < extracted) {\n  c();\n}\n");
  });
  it.each([
    ["in an arrow function's expression body", "const f = (x: number) => x * 7;\n"],
    ["that might not run", "g(a && b(1));\ng(a ? 1 : 2);\n".replace("g(", "h(")],
    ["in a loop condition", "while (a < 3) {\n}\n"],
    ["that already has a name", "const a = 3;\n"],
    ["in an import", 'import a from "b";\n'],
  ])("won't extract an expression %s", async (_, code) => {
    const codes = await extract(code);
    expect(codes.filter((c) => !/extracted = [hg]\(/.test(c))).toEqual([]);
  });
  it("picks a second name when the first is taken", async () => {
    expect(await extract("const extracted = 1;\ng(2);\n")).toEqual(["const extracted = 1;\nconst extracted2 = 2;\ng(extracted2);\n"]);
  });

  it("carries an expression out of its statement, out of its function, and back again", async () => {
    const start = tokenize(SAMPLES.typescript);
    const explorer = new Explorer(grit, "typescript", RULES.typescript);
    const id = start.find((t) => t.text === "900")!.id;
    const go = (from: Place, dir: number) => drag(explorer, from, id, dir);
    const one = await go({ tokens: start }, -1);
    const two = await go(one.place, -1);
    expect([one.name, two.name]).toEqual(["Extract", "Hoist"]);
    expect(codeOf(two.place.tokens)).toMatch(/^const extracted = 900;\nfunction cheap\(.*\n  if \(price < extracted\)/);
    const three = await go(two.place, 1);
    const four = await go(three.place, 1);
    expect([three.name, four.name]).toEqual(["Undo hoist", "Inline"]);
    expect(codeOf(four.place.tokens)).toBe(SAMPLES.typescript);
  });
});
