import { describe, expect, it } from "vitest";
import type { Lang } from "../src/grit.ts";
import { findReferences, rename } from "../src/rename.ts";
import { grit } from "./setup.ts";

/** `|` marks the cursor. */
const go = (lang: Lang, marked: string, to: string) => rename(grit, lang, marked.replace("|", ""), marked.indexOf("|"), to);

describe("typescript", () => {
  it.each([
    ["a constant", "const |a = 1;\nf(a, b.a, { a: a });\n", "const x = 1;\nf(x, b.a, { a: x });\n"],
    ["from a use", "const a = 1;\nf(|a);\n", "const x = 1;\nf(x);\n"],
    ["not a shadowing inner one", "const |a = 1;\nfunction f(a: number) { return a; }\n{ const a = 2; g(a); }\nh(a);\n",
      "const x = 1;\nfunction f(a: number) { return a; }\n{ const a = 2; g(a); }\nh(x);\n"],
    ["only the shadowing inner one", "const a = 1;\nfunction f(|a: number) { return () => a; }\nh(a);\n",
      "const a = 1;\nfunction f(x: number) { return () => x; }\nh(a);\n"],
    ["an arrow's bare parameter", "const f = |a => a + 1;\ng(a);\n", "const f = x => x + 1;\ng(a);\n"],
    ["object shorthand", "const |a = 1;\nf({ a });\n", "const x = 1;\nf({ a: x });\n"],
    ["destructuring", "const { |a, b: c = a } = o;\nf(a);\n", "const { a: x, b: c = x } = o;\nf(x);\n"],
    ["a destructuring default's own name", "const { a = 1 } = o;\nf(|a);\n", "const { a: x = 1 } = o;\nf(x);\n"],
    ["an import", 'import { |a } from "m";\na();\n', 'import { a as x } from "m";\nx();\n'],
    ["an aliased import", 'import { a as |b } from "m";\nb();\n', 'import { a as x } from "m";\nx();\n'],
    ["an export", "const |a = 1;\nexport { a };\n", "const x = 1;\nexport { x as a };\n"],
    ["a function, including earlier calls", "f();\nfunction |f() { f(); }\n", "x();\nfunction x() { x(); }\n"],
    ["a loop variable", "for (const |i of is) { f(i); }\nf(i);\n", "for (const x of is) { f(x); }\nf(i);\n"],
    ["a counter", "for (let |i = 0; i < 3; i++) { f(i); }\n", "for (let x = 0; x < 3; x++) { f(x); }\n"],
    ["a caught error", "try { } catch (|e) { f(e); }\n", "try { } catch (x) { f(x); }\n"],
    ["a var, out of its block", "function f() {\n  if (b) { var |a = 1; }\n  return a;\n}\na;\n",
      "function f() {\n  if (b) { var x = 1; }\n  return x;\n}\na;\n"],
    ["a type, but not a value of the same name", "type |A = number;\nconst A = 1;\nconst b: A = A;\n",
      "type x = number;\nconst A = 1;\nconst b: x = A;\n"],
    ["a class", "class |A {}\nconst a: A = new A();\n", "class x {}\nconst a: x = new x();\n"],
    ["a type parameter", "function f<|T>(a: T): T { return a; }\ntype B = T;\n", "function f<x>(a: x): x { return a; }\ntype B = T;\n"],
    ["next to non-ASCII text", 'const |é = "日本";\nf("😀", é);\n', 'const x = "日本";\nf("😀", x);\n'],
  ])("renames %s", async (_, before, after) => expect(await go("typescript", before, "x")).toBe(after));

  it.each([
    ["is taken in the same scope", "const |a = 1;\nconst x = 2;\n", /already used/],
    ["would be captured further in", "const |a = 1;\nfunction f(x: number) { return a + x; }\n", /already used/],
    ["would capture something further out", "const x = 1;\nfunction f(|a: number) { return a + x; }\n", /already used/],
    ["is a global used here", "const |a = 1;\nx(a);\n", /already used/],
  ])("refuses a name that %s", (_, code, why) => expect(go("typescript", code, "x")).rejects.toThrow(why));

  it("allows a name used where it can't interfere", async () => {
    expect(await go("typescript", "const |a = 1;\nf(a);\nfunction g(x: number) { return x; }\n", "x")).toBe(
      "const x = 1;\nf(x);\nfunction g(x: number) { return x; }\n");
  });
  it.each([
    ["class", "const |a = 1;\n", /reserved/], ["1a", "const |a = 1;\n", /valid name/], ["x", "|console.log(1);\n", /isn't a variable/],
    ["x", "a.|b;\n", /isn't a variable/], ["x", "class A { constructor(private |a: number) { this.a; } }\n", /class property/],
  ])("refuses %s in %s", (to, code, why) => expect(go("typescript", code, to)).rejects.toThrow(why));

  it("finds references", async () => {
    expect(await findReferences(grit, "typescript", "const a = 1;\nf(a);\n", 6)).toEqual({ name: "a", spans: [{ from: 6, to: 7 }, { from: 15, to: 16 }] });
  });
});

describe("rust", () => {
  it.each([
    ["a let", "fn f() { let |a = 1; g(a, b.a); }\n", "fn f() { let x = 1; g(x, b.a); }\n"],
    ["the first of two lets", "fn f() { let |a = 1; let a = a + 1; g(a); }\n", "fn f() { let x = 1; let a = x + 1; g(a); }\n"],
    ["the second of two lets", "fn f() { let a = 1; let a = a + 1; g(|a); }\n", "fn f() { let a = 1; let x = a + 1; g(x); }\n"],
    ["a parameter", "fn f(|a: u32) -> u32 { a }\n", "fn f(x: u32) -> u32 { x }\n"],
    ["a closure parameter", "fn f(a: u32) { let c = ||a| a + 1; c(a); }\n", null],
    ["inside macros and format strings", 'fn f() { let |a = 1; println!("{} {a} {a:?} {{a}} {}", a, b.a); }\n',
      'fn f() { let x = 1; println!("{} {x} {x:?} {{a}} {}", x, b.a); }\n'],
    ["but not a named format argument", 'fn f() { let |a = 1; println!("{a}", a = a); }\n', 'fn f() { let x = 1; println!("{a}", a = x); }\n'],
    ["if let, not its else", "fn f(a: u32) { if let Some(|a) = g(a) { h(a); } else { i(a); } }\n",
      "fn f(a: u32) { if let Some(x) = g(a) { h(x); } else { i(a); } }\n"],
    ["a match arm with a guard", "fn f() { match b { |a if a > 1 => a, a => a } }\n", "fn f() { match b { x if x > 1 => x, a => a } }\n"],
    ["a use in a guard", "fn f(|a: u32) { match b { c if a > 1 => a, _ => a } }\n", "fn f(x: u32) { match b { c if x > 1 => x, _ => x } }\n"],
    ["a declared module", "mod |a;\nfn f() { a::b(); }\n", "mod x;\nfn f() { x::b(); }\n"],
    ["both sides of an or-pattern", "fn f() { match b { A(|a) | B(a) => a } }\n", "fn f() { match b { A(x) | B(x) => x } }\n"],
    ["a loop variable, not what it loops over", "fn f(a: V) { for |a in a { g(a); } }\n", "fn f(a: V) { for x in a { g(x); } }\n"],
    ["struct shorthand", "fn f() { let |a = 1; P { a, b: a } }\n", "fn f() { let x = 1; P { a: x, b: x } }\n"],
    ["struct patterns", "fn f() { let P { |a, .. } = p; a }\n", "fn f() { let P { a: x, .. } = p; x }\n"],
    ["mutable struct patterns", "fn f() { let P { mut a } = p; |a }\n", "fn f() { let P { a: mut x } = p; x }\n"],
    ["a function", "fn |a() {}\nfn f() { a(); b::a(); }\n", "fn x() {}\nfn f() { x(); b::a(); }\n"],
    ["a struct", "struct |A(u32);\nfn f() -> A { A(1) }\nimpl A {}\n", "struct x(u32);\nfn f() -> x { x(1) }\nimpl x {}\n"],
    ["an import", "use b::{|a, c};\nfn f() { a(); }\n", "use b::{a as x, c};\nfn f() { x(); }\n"],
    ["not into a module", "fn |a() {}\nmod m { fn f() { a(); } }\n", "fn x() {}\nmod m { fn f() { a(); } }\n"],
  ])("renames %s", async (_, before, after) => {
    if (after === null) {
      const code = "fn f(a: u32) { let c = |a| a + 1; c(a); }\n";
      return expect(await rename(grit, "rust", code, 24, "x")).toBe("fn f(a: u32) { let c = |x| x + 1; c(a); }\n");
    }
    expect(await go("rust", before, "x")).toBe(after);
  });
  it.each([
    ["a name that gets shadowed", "fn f() { let |a = 1; let x = 2; g(a, x); }\n", /already used/],
    ["methods", "impl A { fn |a(&self) {} }\n", /methods/],
    ["trait methods", "trait A { fn |a(&self) {} }\n", /methods/],
    ["items used by path", "fn |a() {}\nfn f() { self::a(); }\n", /path/],
  ])("refuses %s", (_, code, why) => expect(go("rust", code, "x")).rejects.toThrow(why));
});
