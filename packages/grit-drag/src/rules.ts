import type { Lang } from "./grit.ts";

export type Rule = {
  id: string;
  /** Shown next to the track while dragging. */
  name: string;
  color: string;
  /** A single GritQL pattern. Whatever its metavariables move becomes draggable. */
  pattern: string;
  enabled?: boolean;
};

const RED = "#d6336c", BLUE = "#1c6dd0", GREEN = "#0b8a5f", ORANGE = "#c2570c", PURPLE = "#7048c6", TEAL = "#0b7285", PINK = "#a61e74";
const rule = (id: string, name: string, color: string, pattern: string): Rule => ({ id, name, color, pattern });

// Note: `$a => $b, $b => $a` does not swap in Grit, since each side sees the other's rewrite.
// Copying with text() first, or rewriting the parent node, does.
//
// And `before` looks past the end of a block to what follows it, so check that both are in the same one.
export const defaultRules: Record<Lang, Rule[]> = {
  typescript: [
    rule("flip", "Flip branches", RED,
`\`if ($c) $a else $b\` where {
  $b <: statement_block(),
  $c <: not \`!($_)\`
} => \`if (!($c)) $b else $a\``),
    rule("unflip", "Unflip branches", RED,
`\`if (!($c)) $a else $b\` where {
  $b <: statement_block()
} => \`if ($c) $b else $a\``),
    rule("reorder", "Reorder", BLUE,
`\`const $x = $v;\` as $a where {
  $a <: before $b,
  $b <: \`const $y = $w;\`,
  $a <: within or { statement_block(), program() } as $block,
  $block <: contains $b,
  $w <: not contains $x,
  $ta = text($a),
  $tb = text($b),
  $a => $tb,
  $b => $ta
}`),
    // Reorder, but past any other kind of statement. $_tb isn't draggable: only the declaration is.
    // A value that isn't constant only goes past things that don't run.
    rule("move", "Move", BLUE,
`or {
  \`const $x = $v;\` as $a where {
    $a <: before $b,
    // Something called in between may need it already.
    $b <: not contains or { call_expression(), new_expression() } where {
      $program <: contains or { function_declaration(), function(), arrow_function(), class_body() } as $fn where {
        $fn <: contains $x,
        $fn <: not contains $a
      }
    }
  },
  $b where { $b <: before \`const $x = $v;\` as $a }
} where {
  $b <: not \`const $y = $_;\`,
  $a <: within or { statement_block(statements=$body), program(statements=$body) },
  $body <: some $b,
  $b <: or {
    function_declaration(), generator_function_declaration(), interface_declaration(), type_alias_declaration(),
    lexical_declaration(),
    or {
      expression_statement(), if_statement(), for_statement(), for_in_statement(), while_statement(),
      do_statement(), switch_statement(), try_statement(), class_declaration(), export_statement()
    } where {
      $v <: not contains or {
        call_expression(), new_expression(), await_expression(), yield_expression(), member_expression(),
        subscript_expression(), assignment_expression(), augmented_assignment_expression(), update_expression()
      }
    }
  },
  $b <: not contains or { identifier(), shorthand_property_identifier() } as $i where { $i <: $x },
  $v <: not contains identifier() as $i where {
    $b <: contains or {
      variable_declarator(name=$d), class_declaration(name=$d), assignment_expression(left=$d),
      augmented_assignment_expression(left=$d), update_expression(argument=$d)
    } where { $d <: contains $i }
  },
  $ta = text($a),
  $_tb = text($b),
  $a => $_tb,
  $b => $ta
}`),
    rule("params", "Swap params", GREEN,
`\`function $f($ps): $_ { $_ }\` where {
  $ps <: [$p, $q],
  $ps => \`$q, $p\`,
  $program <: maybe contains bubble($f)
    \`$f($x, $y)\` => \`$f($y, $x)\`
}`),
    rule("args", "Swap args", ORANGE, "`$f($x, $y)` => `$f($y, $x)`"),
    // Only values that still mean the same outside: nothing declared in the block's owner, and no
    // calls, which would then run once instead of every time. The name must also be free out there.
    rule("hoist", "Hoist", PURPLE,
`\`const $x = $v;\` as $a where {
  $a <: within statement_block(statements=$body) as $block,
  $body <: some $a,
  $block <: within or {
    function_declaration(), if_statement(), for_statement(), for_in_statement(), while_statement()
  } as $outer,
  $outer <: not within else_clause(),
  $v <: not contains or { call_expression(), new_expression(), await_expression() },
  $v <: not contains identifier() as $i where {
    $outer <: contains or { required_parameter(pattern=$i), variable_declarator(name=$i) }
  },
  $program <: not contains $x as $other where { $other <: not within $outer },
  $ta = text($a),
  $a => .,
  $outer => \`$ta
$outer\`
}`),
    // Goes above the statement it's in. Skips places where that would change when, or whether, it runs.
    rule("extract", "Extract", TEAL,
`or { number(), string(), binary_expression(), call_expression() } as $e where {
  $e <: within or { statement_block(statements=$body), program(statements=$body) },
  $e <: within $s where { $body <: some $s },
  $s <: not or {
    import_statement(), class_declaration(), for_statement(), for_in_statement(), while_statement(), do_statement()
  },
  $e <: not within or { variable_declarator(value=$e), expression_statement(expression=$e), type_annotation() },
  $e <: not within arrow_function(body=$inner) where { $inner <: not statement_block() },
  $e <: not within or { ternary_expression(), \`$_ && $_\`, \`$_ || $_\`, \`$_ ?? $_\` },
  if ($program <: contains \`extracted\`) { $name = \`extracted2\` } else { $name = \`extracted\` },
  $program <: not contains \`extracted2\`,
  $te = text($e),
  $e => $name,
  $s => \`const $name = $te;
$s\`
}`),
    // Extract in reverse, for a declaration that's used exactly once ($uses counts the declaration
    // too). A value that can't change may go anywhere. Any other has to be used by the very next
    // statement, somewhere that always runs, and runs once.
    rule("inline", "Inline", PINK,
`\`const $x = $v;\` as $a where {
  $a <: within or { statement_block(statements=$body), program(statements=$body) },
  $body <: some $a,
  $uses = [],
  $body <: contains bubble($x, $uses) or {
    identifier(), shorthand_property_identifier(), shorthand_property_identifier_pattern()
  } as $use where { $use <: $x, $uses += $use },
  $n = length(target=$uses),
  $n <: 2,
  $body <: some $s where {
    $s <: not $a,
    $s <: contains identifier() as $u where { $u <: $x }
  },
  $u <: not within or {
    variable_declarator(name=$x), function_declaration(name=$x), required_parameter(pattern=$x),
    optional_parameter(pattern=$x), arrow_function(parameters=$x), catch_clause(parameter=$x),
    for_in_statement(left=$x), object_pattern(), array_pattern(), type_query(), export_specifier(),
    new_expression(constructor=$x)
  },
  $v <: not contains identifier() as $i where {
    $s <: contains or {
      variable_declarator(name=$d), required_parameter(pattern=$d), optional_parameter(pattern=$d),
      arrow_function(parameters=$d), catch_clause(parameter=$d), for_in_statement(left=$d)
    } where { $d <: contains or { identifier(), shorthand_property_identifier_pattern() } as $j where { $j <: $i } }
  },
  or {
    and {
      $v <: not contains or {
        call_expression(), new_expression(), await_expression(), yield_expression(), member_expression(),
        subscript_expression(), object(), array(), regex(), function(), arrow_function(), class(),
        assignment_expression(), augmented_assignment_expression(), update_expression()
      },
      $v <: not contains identifier() as $i where {
        $program <: contains or {
          assignment_expression(left=$i), augmented_assignment_expression(left=$i), update_expression(argument=$i)
        }
      }
    },
    and {
      $a <: before $s,
      $s <: not contains or {
        statement_block(), switch_body(), arrow_function(), class_body(), ternary_expression(),
        for_statement(), for_in_statement(), while_statement(), do_statement(),
        binary_expression(operator=r"&&|[|][|]|[?][?]")
      } as $w where { $w <: contains $x },
      $s <: not if_statement(consequence=$w) where { $w <: contains $x }
    }
  },
  $tv = text($v),
  $a => .,
  if (or {
    $v <: or { identifier(), string(), template_string(), call_expression(), member_expression(), subscript_expression() },
    and { $v <: number(), $s <: not contains member_expression(object=$x) },
    $s <: contains or {
      call_expression(arguments=$p) where { $p <: some $x }, array(elements=$p) where { $p <: some $x },
      parenthesized_expression() as $p where { $p <: \`($x)\` },
      return_statement() as $p where { $p <: \`return $x;\` },
      variable_declarator(value=$x), pair(value=$x), assignment_expression(right=$x)
    },
    and {
      $v <: binary_expression(operator=r"[*/%]"),
      $s <: contains or { binary_expression(operator=r"[-+]"), binary_expression(left=$x, operator=r"[*/%]") } as $p
        where { $p <: or { binary_expression(left=$x), binary_expression(right=$x) } }
    },
    and { $v <: binary_expression(operator=r"[-+]"), $s <: contains binary_expression(left=$x, operator=r"[-+]") },
    and {
      $v <: binary_expression(operator=r"[-+*/%]"),
      $s <: contains binary_expression(operator=r"[<>]=?|[!=]==?") as $p
        where { $p <: or { binary_expression(left=$x), binary_expression(right=$x) } }
    }
  }) { $u => $tv } else { $u => \`($tv)\` }
}`),
  ],
  rust: [
    rule("flip", "Flip branches", RED,
`if_expression(condition=$c, consequence=$a, alternative=$else) as $m where {
  $else <: r"^else\\s*\\{[\\s\\S]*$",
  $else <: contains block() as $b,
  $c <: not \`!($_)\`
} => \`if !($c) $b else $a\``),
    rule("unflip", "Unflip branches", RED,
`if_expression(condition=\`!($c)\`, consequence=$a, alternative=$else) as $m where {
  $else <: r"^else\\s*\\{[\\s\\S]*$",
  $else <: contains block() as $b
} => \`if $c $b else $a\``),
    rule("reorder", "Reorder", BLUE,
`\`let $x = $v;\` as $a where {
  $a <: before $b,
  $b <: \`let $y = $w;\`,
  $a <: within block() as $block,
  $block <: contains $b,
  $w <: not contains $x,
  $ta = text($a),
  $tb = text($b),
  $a => $tb,
  $b => $ta
}`),
    rule("params", "Swap params", GREEN,
`\`fn $f($ps) -> $_ { $_ }\` where {
  $ps <: [$p, $q],
  $ps => \`$q, $p\`,
  $program <: maybe contains bubble($f)
    \`$f($x, $y)\` => \`$f($y, $x)\`
}`),
    rule("args", "Swap args", ORANGE, "`$f($x, $y)` => `$f($y, $x)`"),
  ],
};
