import { offsetsFromAscii, toAscii } from "./ascii.ts";
import type { Grit, GritRange, Lang } from "./grit.ts";
import { lex } from "./tokens.ts";

/**
 * Renaming that follows scope. GritQL finds the names, declarations and scopes in the code; what's
 * here works out which of them belong together.
 */

export type Span = { from: number; to: number };
export type References = { name: string; spans: Span[] };

/** Why something can't be renamed, worded for the person renaming it. */
export class RenameError extends Error {}

/** The variable (or parameter, function, type...) at an offset, and everywhere it's used. */
export async function findReferences(grit: Grit, lang: Lang, code: string, offset: number): Promise<References> {
  const binding = await bindingAt(grit, lang, code, offset);
  return { name: binding.name, spans: binding.uses.map(({ from, to }) => ({ from, to })) };
}

/** Rename whatever is at an offset, everywhere that refers to it. Throws a RenameError if that isn't safe. */
export async function rename(grit: Grit, lang: Lang, code: string, offset: number, newName: string): Promise<string> {
  const binding = await bindingAt(grit, lang, code, offset);
  if (newName === binding.name) return code;
  checkName(lang, newName);

  let out = "";
  let at = 0;
  const expected: number[] = [];
  for (const use of binding.uses) {
    out += code.slice(at, use.from - use.eat) + use.before;
    expected.push(out.length);
    out += newName + use.after;
    at = use.to;
  }
  out += code.slice(at);

  // Resolve the result from scratch. If the new name was already in use somewhere that matters, then
  // some name now points at a different declaration, and this no longer finds the same places.
  const after = (await resolve(grit, lang, out, newName)).find((b) => b.uses.some((u) => u.from === expected[0]));
  if (after?.uses.map((u) => u.from).join() !== expected.join())
    throw new RenameError(`“${newName}” is already used here, so this would change what the code does.`);
  return out;
}

async function bindingAt(grit: Grit, lang: Lang, code: string, offset: number): Promise<Binding> {
  const token = lex(code).find((t) => t.kind === "ident" && t.start <= offset && offset <= t.end);
  if (!token) throw new RenameError("Put the cursor on a name to rename it.");
  const name = token.text;
  const binding = (await resolve(grit, lang, code, name)).find((b) => b.uses.some((u) => u.from === token.start));
  if (!binding) throw new RenameError(`Can't rename “${name}”: it isn't a variable, function or type declared in this code.`);
  if (binding.blocked) throw new RenameError(binding.blocked);
  return binding;
}

const RESERVED: Record<Lang, string> = {
  typescript:
    "arguments await break case catch class const continue debugger default delete do else enum eval export extends false " +
    "finally for function if implements import in instanceof interface let new null package private protected public return " +
    "static super switch this throw true try typeof undefined var void while with yield",
  rust:
    "Self _ abstract as async await become box break const continue crate do dyn else enum extern false final fn for gen if " +
    "impl in let loop macro match mod move mut override priv pub ref return self static struct super trait true try type " +
    "typeof unsafe unsized use virtual where while yield",
};

function checkName(lang: Lang, name: string) {
  const valid = lang === "rust" ? /^[\p{XID_Start}_]\p{XID_Continue}*$/u : /^[\p{ID_Start}_$][\p{ID_Continue}$]*$/u;
  if (!valid.test(name)) throw new RenameError(name ? `“${name}” isn't a valid name.` : "Type a new name.");
  if (RESERVED[lang].split(" ").includes(name)) throw new RenameError(`“${name}” is a reserved word.`);
}

// ---- What Grit is asked for ----

type Query = { scopes: string; names: string; declarations: string };

const TS_FUNCTIONS = "function_declaration() function() generator_function() generator_function_declaration() arrow_function() " +
  "method_definition() method_signature() abstract_method_signature() function_signature() call_signature() " +
  "construct_signature() constructor_type() function_type()";
const list = (patterns: string) => patterns.split(" ").join(", ");

// Only the first alternative that fits a node counts, so everything wanted from one kind of node goes in one pattern.
const QUERIES: Record<Lang, Query> = {
  typescript: {
    scopes: `or {
      or { program(), ${list(TS_FUNCTIONS)} } as $function,
      or { statement_block(), for_statement(), for_in_statement(), catch_clause(), switch_body(), index_signature(),
        class_declaration(), abstract_class_declaration(), class(), interface_declaration(), type_alias_declaration()
      } as $scope
    }`,
    names: `or {
      or { identifier(), shorthand_property_identifier(), shorthand_property_identifier_pattern() } as $value,
      type_identifier() as $type
    }`,
    declarations: `or {
      variable_declarator(name=$pattern),
      required_parameter(pattern=$pattern), optional_parameter(pattern=$pattern),
      arrow_function(parameters=$arrow), catch_clause(parameter=$pattern), for_in_statement(left=$left),
      variable_declaration() as $var, lexical_declaration() as $lexical,
      or { assignment_pattern(right=$default), object_assignment_pattern(right=$default) },
      or { function_declaration(name=$outer), generator_function_declaration(name=$outer), function_signature(name=$outer),
        internal_module(name=$outer) } as $owner,
      or { class_declaration(name=$outerboth), abstract_class_declaration(name=$outerboth), enum_declaration(name=$outerboth) } as $owner,
      or { interface_declaration(name=$outertype), type_alias_declaration(name=$outertype) } as $owner,
      or { function(name=$inner), generator_function(name=$inner), class(name=$inner) },
      type_parameter(name=$typeparam), mapped_type_clause(name=$typeparam),
      import_specifier() as $import, import_clause(default=$imported), namespace_import(namespace=$imported),
      export_specifier() as $export, export_statement(source=$source) as $reexport,
      or { shorthand_property_identifier(), shorthand_property_identifier_pattern() } as $shorthand,
      nested_type_identifier(name=$member),
      accessibility_modifier() as $access
    }`,
  },
  rust: {
    scopes: `or { source_file(), block(), function_item(), function_signature_item(), closure_expression(), match_arm(),
      for_expression(), if_expression(), while_expression(), declaration_list(), impl_item(), struct_item(), enum_item(),
      union_item(), trait_item(), type_item() } as $scope`,
    names: "or { or { identifier(), shorthand_field_identifier() } as $value, type_identifier() as $type }",
    declarations: `or {
      let_declaration(pattern=$letpattern) as $let, let_condition(pattern=$condpattern) as $cond, else_clause() as $else,
      parameter(pattern=$pattern, type=$paramtype), closure_parameters() as $pattern,
      match_pattern(condition=$guard) as $pattern, match_pattern() as $pattern,
      for_expression(pattern=$pattern, value=$iterated),
      tuple_struct_pattern(type=$constructor),
      or { function_item(name=$outer), function_signature_item(name=$outer), const_item(name=$outer), static_item(name=$outer),
        mod_item(name=$outer, body=$module), mod_item(name=$outer) } as $owner,
      or { struct_item(name=$outerboth), enum_item(name=$outerboth), union_item(name=$outerboth) } as $owner,
      or { trait_item(name=$outertype, body=$members), type_item(name=$outertype) } as $owner,
      type_parameters() as $typeparams,
      impl_item(body=$members),
      use_declaration() as $use,
      field_pattern() as $field, shorthand_field_initializer() as $shorthand,
      macro_invocation(macro=$macro) as $invocation, string_literal() as $string
    }`,
  },
};

// ---- Resolving names ----

/** One place a name appears. Renaming writes `before + newName + after` over it, for `{ x }` → `{ x: y }`. */
type Use = Span & { before: string; after: string; eat: number };
type Space = "value" | "type";
type Binding = {
  name: string;
  scope: Span;
  /** Where in the scope it starts to exist: `let` in Rust only counts from the next statement. */
  from: number;
  hiddenIn: Span[];
  spaces: Space[];
  uses: Use[];
  blocked?: string;
};
type Found = (variable: string) => Span[];

const within = (inner: Span, outer: Span) => outer.from <= inner.from && inner.to <= outer.to;
const same = (a: Span, b: Span) => a.from === b.from && a.to === b.to;
const size = (s: Span) => s.to - s.from;
const smallest = (spans: Span[]) => spans.reduce<Span | undefined>((a, b) => (!a || size(b) < size(a) ? b : a), undefined);

/** Every binding of a name in the code, with everywhere it's used. */
async function resolve(grit: Grit, lang: Lang, code: string, name: string): Promise<Binding[]> {
  const tokens = lex(code);
  const ascii = tokens.map((t) => toAscii(t.text)).join("");
  const toOriginal = offsetsFromAscii(tokens);
  const span = (r: GritRange): Span => ({ from: toOriginal(r.startByte), to: toOriginal(r.endByte) });
  const query = QUERIES[lang];
  const results = await Promise.all([query.scopes, query.names, query.declarations].map((q) => grit.run(lang, q, ascii)));
  const ranges = new Map<string, Span[]>();
  for (const r of results)
    for (const v of r?.original.variables ?? []) ranges.set(v.name, v.ranges.map(span));
  const found: Found = (variable) => ranges.get(`$${variable}`) ?? [];

  const whole = { from: 0, to: code.length };
  const scopes = [whole, ...found("scope"), ...found("function")];
  const names = (["value", "type"] as const).flatMap((space) =>
    found(space).filter((s) => code.slice(s.from, s.to) === name).map((s) => ({ ...s, space })))
    .sort((a, b) => a.from - b.from);

  const bindings: Binding[] = [];
  const declaredAt = new Map<number, Binding>();
  const declare = (at: Span, scope: Span, spaces: Space[], extra: Partial<Binding> = {}) => {
    const from = extra.from ?? scope.from;
    // Overloads, merged interfaces, and both sides of `A(x) | B(x)` are all one thing.
    let b = bindings.find((b) => same(b.scope, scope) && b.from === from && b.spaces.some((s) => spaces.includes(s)));
    if (!b) bindings.push((b = { name, scope, from, hiddenIn: [], spaces, uses: [], ...extra }));
    declaredAt.set(at.from, b);
  };
  const ctx: Context = {
    code, name, names, found, declare,
    scopeOf: (s, not) => smallest(scopes.filter((o) => within(s, o) && !(not && same(o, not)))) ?? whole,
  };
  const { ignored, rewrites, extra = [], barriers = [] } = lang === "rust" ? rustNames(ctx) : typescriptNames(ctx);

  for (const n of [...names, ...extra]) {
    if (ignored.has(n.from)) continue;
    const [before, after, eat = 0] = rewrites.get(n.from) ?? ["", ""];
    const use: Use = { from: n.from, to: n.to, before, after, eat };
    const visible = bindings.filter((b) => within(n, b.scope) && b.from <= n.from && !b.hiddenIn.some((h) => within(n, h)) &&
      !barriers.some((m) => within(n, m) && within(m, b.scope) && !same(m, b.scope)));
    const pick = (space: Space) => visible.filter((b) => b.spaces.includes(space))
      .sort((a, b) => size(a.scope) - size(b.scope) || b.from - a.from)[0];
    const binding = declaredAt.get(n.from) ?? pick(n.space) ?? pick(n.space === "value" ? "type" : "value");
    binding?.uses.push(use);
  }
  for (const b of bindings) b.uses.sort((x, y) => x.from - y.from);
  return bindings;
}

type Name = Span & { space: Space };
type Context = {
  code: string;
  name: string;
  names: Name[];
  found: Found;
  declare: (at: Span, scope: Span, spaces: Space[], extra?: Partial<Binding>) => void;
  /** The innermost scope around something, optionally not counting one. */
  scopeOf: (s: Span, not?: Span) => Span;
};
type Names = {
  /** Names that don't refer to anything in scope, such as the `a` in `import { a as b }`. */
  ignored: Set<number>;
  /** What to write around the new name, and how much of what's before the old one that replaces. */
  rewrites: Map<number, [before: string, after: string, eat?: number]>;
  /** Names Grit doesn't see as such, like those inside format strings. */
  extra?: Name[];
  /** Places that don't see what's declared around them, like Rust modules. */
  barriers?: Span[];
};

function typescriptNames({ code, name, names, found, declare, scopeOf }: Context): Names {
  const ignored = new Set<number>();
  const rewrites: Names["rewrites"] = new Map();
  const both: Space[] = ["value", "type"];
  const functions = [{ from: 0, to: code.length }, ...found("function")];
  const lists = [...found("var").map((s) => ({ ...s, hoisted: true })), ...found("lexical").map((s) => ({ ...s, hoisted: false }))];

  const access = found("access");
  const inPattern = (p: Span, scope: (n: Span) => Span, blocked?: string) => {
    for (const n of names)
      if (n.space === "value" && within(n, p) && !found("default").some((d) => within(n, d) && within(d, p)))
        declare(n, scope(n), ["value"], { blocked });
  };
  const functionScope = (n: Span) => smallest(functions.filter((f) => within(n, f)))!;
  for (const p of found("pattern")) {
    const list = smallest(lists.filter((l) => within(p, l))) as (typeof lists)[number] | undefined;
    // The nearest declaration list only applies if there's no function in between, as in `var f = (x) => x`.
    const hoisted = !!list?.hoisted && within(list, functionScope(p));
    // `constructor(private x)` also makes a property, which `this.x` refers to.
    const isProperty = access.some((a) => a.to <= p.from && /^\s*(readonly\s+)?$/.test(code.slice(a.to, p.from)));
    inPattern(p, hoisted ? functionScope : scopeOf,
      isProperty ? `Can't rename “${name}”: it's also a class property, and uses of those can't be followed.` : undefined);
  }
  for (const a of found("arrow")) if (code[a.from] !== "(") inPattern(a, scopeOf);
  for (const l of found("left")) {
    const kind = /\b(const|let|var)\s+$/.exec(code.slice(0, l.from))?.[1];
    if (kind) inPattern(l, kind === "var" ? functionScope : scopeOf);
  }

  const at = (spans: Span[]) => names.filter((n) => spans.some((s) => same(s, n)));
  const owner = (n: Span) => smallest(found("owner").filter((o) => within(n, o)));
  for (const n of at(found("outer"))) declare(n, scopeOf(n, owner(n)), ["value"]);
  for (const n of at(found("outerboth"))) declare(n, scopeOf(n, owner(n)), both);
  for (const n of at(found("outertype"))) declare(n, scopeOf(n, owner(n)), ["type"]);
  for (const n of at(found("inner"))) declare(n, scopeOf(n), both);
  for (const n of at(found("typeparam"))) declare(n, scopeOf(n), ["type"]);
  for (const n of at(found("imported"))) declare(n, scopeOf(n), both);

  for (const n of at(found("shorthand"))) rewrites.set(n.from, [`${name}: `, ""]);
  for (const n of at(found("member"))) ignored.add(n.from);
  for (const s of found("import"))
    for (const n of names.filter((n) => within(n, s))) {
      if (/^\s+as\s/.test(code.slice(n.to, s.to))) ignored.add(n.from);
      else {
        declare(n, scopeOf(n), both);
        if (!/\sas\s+$/.test(code.slice(s.from, n.from))) rewrites.set(n.from, [`${name} as `, ""]);
      }
    }
  const reexports = found("reexport").filter((r) => found("source").some((s) => within(s, r)));
  for (const s of found("export"))
    for (const n of names.filter((n) => within(n, s))) {
      if (reexports.some((r) => within(s, r)) || /\sas\s+$/.test(code.slice(s.from, n.from))) ignored.add(n.from);
      else if (!/^\s+as\s/.test(code.slice(n.to, s.to))) rewrites.set(n.from, ["", ` as ${name}`]);
    }
  return { ignored, rewrites };
}

const FORMATTING = /^(e?print(ln)?|format(_args)?|write(ln)?|panic|(debug_)?assert(_eq|_ne)?|todo|unimplemented|unreachable|trace|debug|info|warn|error|log|bail|anyhow|ensure)$/;

function rustNames({ code, name, names, found, declare, scopeOf }: Context): Names {
  const ignored = new Set<number>();
  const rewrites: Names["rewrites"] = new Map();
  const both: Space[] = ["value", "type"];
  const notBindings = [...found("guard"), ...found("paramtype"), ...found("constructor")];
  /** The names a pattern introduces. By convention, a capitalized one is a constant or variant instead. */
  const introduced = (p: Span) => names.filter((n) =>
    n.space === "value" && within(n, p) && !notBindings.some((x) => within(n, x)) &&
    !/^\p{Lu}/u.test(name) && !code.startsWith("::", n.to) && !code.slice(0, n.from).endsWith("::"));

  const lets = found("let");
  for (const p of found("letpattern")) {
    const from = smallest(lets.filter((l) => within(p, l)))!.to;
    for (const n of introduced(p)) declare(n, scopeOf(n), ["value"], { from });
  }
  for (const p of found("condpattern")) {
    const from = smallest(found("cond").filter((c) => within(p, c)))!.to;
    for (const n of introduced(p)) {
      const scope = scopeOf(n);
      declare(n, scope, ["value"], { from, hiddenIn: found("else").filter((e) => e.to === scope.to && within(e, scope)) });
    }
  }
  for (const p of found("pattern"))
    for (const n of introduced(p)) {
      const scope = scopeOf(n);
      declare(n, scope, ["value"], { hiddenIn: found("iterated").filter((i) => scopeOf(i).from === scope.from && i.from >= p.to) });
    }

  const at = (spans: Span[]) => names.filter((n) => spans.some((s) => same(s, n)));
  const owner = (n: Span) => smallest(found("owner").filter((o) => within(n, o)));
  const item = (n: Name, spaces: Space[]) => {
    const scope = scopeOf(n, owner(n));
    let blocked: string | undefined;
    if (found("members").some((m) => same(m, scope)))
      blocked = `Can't rename “${name}”: uses of methods and associated items can't be followed.`;
    else if (new RegExp(`\\b(crate|self|super)\\s*::\\s*(\\w+\\s*::\\s*)*${name}\\b`).test(code))
      blocked = `Can't rename “${name}”: it's also referred to by its path.`;
    declare(n, scope, spaces, { blocked });
  };
  for (const n of at(found("outer"))) item(n, ["value"]);
  for (const n of at(found("outerboth"))) item(n, both);
  for (const n of at(found("outertype"))) item(n, ["type"]);
  for (const t of found("typeparams"))
    for (const n of names) if (within(n, t) && /[<,]\s*(const\s+)?$/.test(code.slice(t.from, n.from))) declare(n, scopeOf(n), both);

  const uses = found("use");
  for (const n of names) {
    const before = code.slice(0, n.from);
    const after = code.slice(n.to);
    if (uses.some((u) => within(n, u))) {
      if (/\bas\s+$/.test(before)) declare(n, scopeOf(n), both);
      else if (/^\s*::/.test(after) ? /::\s*$/.test(before) : /^\s+as\s/.test(after)) ignored.add(n.from);
      else if (!/^\s*::/.test(after)) {
        declare(n, scopeOf(n), both);
        rewrites.set(n.from, [`${name} as `, ""]);
      }
    } else if (/::\s*$/.test(before)) ignored.add(n.from);
  }
  for (const n of at(found("macro"))) ignored.add(n.from);
  // Inside a macro there's no syntax tree, only tokens, so go by what's next to the name.
  const extra: Name[] = [];
  for (const call of found("invocation")) {
    const macro = smallest(found("macro").filter((m) => within(m, call) && m.from === call.from));
    if (!macro) continue;
    const args = { from: macro.to, to: call.to };
    let named = false;
    for (const n of names.filter((n) => within(n, args))) {
      const isNamed = /^\s*=(?![=>])/.test(code.slice(n.to));
      named ||= isNamed;
      if (isNamed || /(?<!\.)\.\s*$/.test(code.slice(0, n.from)) || /^\s*:(?!:)/.test(code.slice(n.to))) ignored.add(n.from);
    }
    if (named || !FORMATTING.test(code.slice(macro.from, macro.to).split("::").pop()!)) continue;
    // println!("{x}") uses x too.
    for (const s of found("string").filter((s) => within(s, args) && smallest(found("invocation").filter((i) => within(s, i)))!.from === call.from))
      for (const m of code.slice(s.from, s.to).matchAll(/\{\{|\{([\p{XID_Start}_]\p{XID_Continue}*)(?=[:}])/gu))
        if (m[1] === name) extra.push({ from: s.from + m.index + 1, to: s.from + m.index + 1 + name.length, space: "value" });
  }

  for (const n of at(found("shorthand"))) rewrites.set(n.from, [`${name}: `, ""]);
  for (const f of found("field")) {
    const n = names.find((n) => within(n, f) && n.to === f.to);
    const modifiers = n && code.slice(f.from, n.from); // `mut x` becomes `x: mut y`
    if (n && !modifiers!.includes(":")) rewrites.set(n.from, [`${name}: ${modifiers}`, "", modifiers!.length]);
  }
  return { ignored, rewrites, extra, barriers: found("module") };
}
