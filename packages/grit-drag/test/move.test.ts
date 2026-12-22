import { describe, expect, it } from "vitest";
import { analyze } from "../src/engine.ts";
import { Explorer } from "../src/explorer.ts";
import { defaultRules as RULES } from "../src/rules.ts";
import { codeOf, tokenize } from "../src/tokens.ts";
import { drag } from "./drag.ts";
import { SAMPLES } from "./samples.ts";
import { grit } from "./setup.ts";

const move = async (code: string) => {
  const { candidates, reports } = await analyze(grit, "typescript", tokenize(code), RULES.typescript.filter((r) => r.id === "move"));
  expect(reports.move.error).toBeUndefined();
  return candidates.map((c) => codeOf(c.tokens));
};

describe("moving a declaration", () => {
  it("goes either way past other statements", async () => {
    expect(await move("f();\nconst a = 1;\nif (b) {\n  g();\n}\n")).toEqual(expect.arrayContaining([
      "const a = 1;\nf();\nif (b) {\n  g();\n}\n", "f();\nif (b) {\n  g();\n}\nconst a = 1;\n"]));
  });
  it.each([
    ["up past a function", "function f() {\n  g();\n}\n\nconst a = h(1);\n", "const a = h(1);\n\nfunction f() {\n  g();\n}\n"],
    ["above a function, not into it", "function f() {\n  let b = 2;\n}\nconst a = 1;\n", "const a = 1;\nfunction f() {\n  let b = 2;\n}\n"],
    ["up past a let", "let b = 1;\nconst a = 2;\n", "const a = 2;\nlet b = 1;\n"],
    ["inside a block", "function f() {\n  g();\n  const a = 2;\n  return a;\n}\n", "function f() {\n  const a = 2;\n  g();\n  return a;\n}\n"],
    ["down past a call that can't need it", "const a = 1;\nf();\n", "f();\nconst a = 1;\n"],
  ])("goes %s", async (_, before, after) => expect(await move(before)).toEqual([after]));

  it.each([
    ["below its use", "const a = 1;\nf(a);\n"],
    ["below its use as a shorthand property", "const a = 1;\nf({ a });\n"],
    ["below a function that uses it", "const a = 1;\nfunction f() { return a; }\n"],
    ["below a call to a function that uses it", "const a = 1;\nf();\nfunction f() { return a; }\n"],
    ["out of its block", "{\n  const a = 1;\n}\nlet b = 2;\n"],
    ["past a return", "function f() {\n  const a = 1;\n  return;\n}\n"],
    ["above an import", 'import b from "b";\nconst a = 1;\n'],
    ["above a let it uses", "let b = 1;\nconst a = b + 1;\n"],
    ["above destructuring it uses", "const { b } = c;\nconst a = b + 1;\n"],
    ["above a change to what it uses", "b = 2;\nconst a = b + 1;\n"],
    ["past something that runs, if it calls something", "f();\nconst a = g();\n"],
  ])("won't go %s", async (_, code) => expect(await move(code)).toEqual([]));

  it("carries an extracted value on past the functions above, and back again", async () => {
    const start = tokenize(SAMPLES.typescript);
    const rules = RULES.typescript.filter((r) => ["extract", "move", "inline"].includes(r.id));
    const explorer = new Explorer(grit, "typescript", rules);
    const id = start.find((t) => t.text === "10")!.id;
    let at: Awaited<ReturnType<typeof drag>> = { name: "", place: { tokens: start } };
    const names: string[] = [];
    for (const dir of [-1, -1, -1, -1]) names.push((at = await drag(explorer, at.place, id, dir)).name);
    expect(names).toEqual(["Extract", "Move", "Move", "Move"]);
    expect(codeOf(at.place.tokens)).toMatch(/^const extracted = 10;\n\nfunction cheap/);
    for (const dir of [1, 1, 1, 1]) at = await drag(explorer, at.place, id, dir);
    expect(codeOf(at.place.tokens)).toBe(SAMPLES.typescript);
  });
  it("only makes the declaration draggable, not what it passes", async () => {
    const tokens = tokenize("function f() {\n  g();\n}\nconst a = 1;\n");
    const { tracks } = await new Explorer(grit, "typescript", RULES.typescript.filter((r) => r.id === "move")).explore(tokens);
    expect(tokens.filter((t) => tracks.has(t.id)).map((t) => t.text)).toEqual(["const", "a", "=", "1", ";"]);
  });
});
