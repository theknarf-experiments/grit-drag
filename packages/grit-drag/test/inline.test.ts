import { describe, expect, it } from "vitest";
import { analyze } from "../src/engine.ts";
import { Explorer } from "../src/explorer.ts";
import { defaultRules as RULES } from "../src/rules.ts";
import { codeOf, tokenize } from "../src/tokens.ts";
import { drag } from "./drag.ts";
import { SAMPLES } from "./samples.ts";
import { grit } from "./setup.ts";

const apply = async (id: string, code: string) => {
  const { candidates, reports } = await analyze(grit, "typescript", tokenize(code), RULES.typescript.filter((r) => r.id === id));
  expect(reports[id].error).toBeUndefined();
  return candidates.map((c) => codeOf(c.tokens));
};
const inline = (code: string) => apply("inline", code);

describe("inlining", () => {
  it.each([
    ["into the next statement", "f();\nconst a = g(1);\nh(a, 2);\n", "f();\nh(g(1), 2);\n"],
    ["a constant past other statements", "const a = 5;\nf();\nwhile (b) { g(a); }\n", "f();\nwhile (b) { g(5); }\n"],
    ["an expression that can't change, into a function", "const a = p + 1;\nf();\nconst g = () => a;\n", "f();\nconst g = () => (p + 1);\n"],
    ["with parentheses where they're needed", "const a = p + 1;\nf(a * 5);\n", "f((p + 1) * 5);\n"],
    ["with parentheses after a minus", "const a = p + 1;\nf(5 - a);\n", "f(5 - (p + 1));\n"],
    ["with parentheses before a member", "const a = p + q;\nf(a.length);\n", "f((p + q).length);\n"],
    ["with parentheses on the right of a division", "const a = p * 2;\nf(6 / a);\n", "f(6 / (p * 2));\n"],
    ["with parentheses in a power", "const a = p * 2;\nf(a ** 3);\n", "f((p * 2) ** 3);\n"],
    ["with parentheses around a deeper use", "const a = p * 2;\nf(1 + g(-a));\n", "f(1 + g(-(p * 2)));\n"],
    ["a number before a member", "const a = 5;\nf(a.toFixed());\n", "f((5).toFixed());\n"],
    ["without parentheses where precedence allows", "const a = p * 2;\nf(1 + a);\n", "f(1 + p * 2);\n"],
    ["without parentheses on the left", "const a = p + 1;\nf(a + 5);\n", "f(p + 1 + 5);\n"],
    ["without parentheses in a comparison", "const a = p + 1;\nif (a < 5) { f(); }\n", "if (p + 1 < 5) { f(); }\n"],
    ["without parentheses in a return", "function f(p) {\n  const a = p + 1;\n  return a;\n}\n", "function f(p) {\n  return p + 1;\n}\n"],
    ["leaving a property of the same name", "const a = 1;\nf(b.a, a);\n", "f(b.a, 1);\n"],
  ])("inlines %s", async (_, before, after) => expect(await inline(before)).toEqual([after]));

  it.each([
    ["is used twice", "const a = 1;\nf(a, a);\n"],
    ["is never used", "const a = 1;\nf();\n"],
    ["is exported", "export const a = 1;\nf(a);\n"],
    ["is exported later", "const a = 1;\nexport { a };\n"],
    ["is used as a shorthand property", "const a = 1;\nf({ a });\n"],
    ["is only shadowed", "const a = 1;\nfunction f(a: number) { }\n"],
    ["is only declared again", "const a = 1;\n{ const a = 2; }\n"],
    ["calls something, past another statement", "const a = g();\nf();\nh(a);\n"],
    ["calls something, into a loop", "const a = g();\nwhile (b) { h(a); }\n"],
    ["calls something, into a loop's condition", "const a = g();\nwhile (a) { }\n"],
    ["calls something, into a function", "const a = g();\nh(() => a);\n"],
    ["calls something, into a branch", "const a = g();\nif (b) { h(a); }\n"],
    ["calls something, into a branch without braces", "const a = g();\nif (b) h(a);\n"],
    ["calls something, where it might not run", "const a = g();\nh(b && a);\n"],
    ["changes in between", "let p = 1;\nconst a = p + 1;\np = 3;\nf(a);\n"],
    ["would mean another variable there", "const a = p + 1;\nconst f = (p: number) => a;\n"],
    ["would mean another destructured variable there", "const a = p + 1;\nfunction f({ p }) { return a; }\n"],
  ])("won't inline a value that %s", async (_, code) => expect(await inline(code)).toEqual([]));

  it("undoes every extraction exactly", async () => {
    const code = SAMPLES.typescript;
    const codes = await apply("extract", code);
    expect(codes.length).toBeGreaterThan(10);
    for (const c of codes) expect(await inline(c)).toContain(code);
  });

  it("carries a value down past its neighbours into its use, and back up", async () => {
    const start = tokenize(SAMPLES.typescript);
    const explorer = new Explorer(grit, "typescript", RULES.typescript);
    const id = start.find((t) => t.text === "425")!.id;
    const names: string[] = [];
    let at: Awaited<ReturnType<typeof drag>> = { name: "", place: { tokens: start } };
    for (const dir of [1, 1, 1, -1, -1, -1]) names.push((at = await drag(explorer, at.place, id, dir)).name);
    expect(names).toEqual(["Reorder", "Reorder", "Inline", "Undo inline", "Reorder", "Reorder"]);
    expect(codeOf(at.place.tokens)).toBe(SAMPLES.typescript);
  });
  it("goes back whichever part is held, but starts afresh after a drop", async () => {
    const start = tokenize("f();\nconst once = p * 2;\ng(once);\n");
    const explorer = new Explorer(grit, "typescript", RULES.typescript);
    const id = start.find((t) => t.text === "2")!.id;
    const inlined = await drag(explorer, { tokens: start }, id, 1);
    expect(codeOf(inlined.place.tokens)).toBe("f();\ng(p * 2);\n");
    expect((await drag(explorer, inlined.place, id, -1)).name).toBe("Undo inline");
    expect((await drag(explorer, { ...inlined.place, passing: false }, id, -1)).name).toBe("Extract");
  });
});
