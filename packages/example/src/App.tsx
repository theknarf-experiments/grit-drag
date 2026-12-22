import { createGrit, type Lang, type Rule, type RuleReport } from "grit-drag";
import { GritDragEditor, type GritDragEditorHandle } from "grit-drag/react";
import { defaultRules } from "grit-drag/rules";
import { useRef, useState } from "react";
import css from "./App.module.css";
import { RepoLink } from "./RepoLink";
import { SAMPLES } from "./samples";

const grit = createGrit();
const LANGS: { id: Lang; label: string }[] = [
  { id: "typescript", label: "TypeScript" },
  { id: "rust", label: "Rust" },
];

export function App() {
  const [lang, setLang] = useState<Lang>("typescript");
  const [rulesOpen, setRulesOpen] = useState(() => localStorage.getItem("rulesOpen") !== "false");
  const toggleRules = () => {
    localStorage.setItem("rulesOpen", String(!rulesOpen));
    setRulesOpen(!rulesOpen);
  };
  // Keyed so each language keeps its own code, rules and undo history.
  return (
    <>
      {LANGS.map(({ id }) => (
        <div key={id} hidden={id !== lang}>
          <Workspace lang={id} setLang={setLang} rulesOpen={rulesOpen} toggleRules={toggleRules} />
        </div>
      ))}
    </>
  );
}

function Workspace({ lang, setLang, rulesOpen, toggleRules }: {
  lang: Lang;
  setLang: (l: Lang) => void;
  rulesOpen: boolean;
  toggleRules: () => void;
}) {
  const [rules, setRules] = useState<Rule[]>(defaultRules[lang]);
  const editor = useRef<GritDragEditorHandle>(null);
  const [reports, setReports] = useState<Record<string, RuleReport>>({});
  const editRule = (id: string, change: Partial<Rule>) =>
    setRules((rs) => rs.map((r) => (r.id === id ? { ...r, ...change } : r)));

  return (
    <div className={css.app}>
      <main className={css.main}>
        <header className={css.header}>
          <h1 className={css.title}>grit-drag</h1>
          <div className={css.langs} role="group" aria-label="Language">
            {LANGS.map((l) => (
              <button key={l.id} className={css.button} aria-pressed={l.id === lang} onClick={() => setLang(l.id)}>{l.label}</button>
            ))}
          </div>
          <button className={`${css.button} ${css.rename}`} onClick={() => editor.current?.rename()}>Rename <kbd className={css.key}>F2</kbd></button>
          <RepoLink />
        </header>
        <div className={css.editor}>
          <GritDragEditor ref={editor} grit={grit} language={lang} rules={rules} defaultValue={SAMPLES[lang]}
            onReports={setReports} aria-label={`${lang} code`} />
        </div>
      </main>
      <aside className={rulesOpen ? css.panel : `${css.panel} ${css.collapsed}`}>
        <h2 className={css.panelHeading}>
          <button className={css.toggle} aria-expanded={rulesOpen} onClick={toggleRules}>
            <svg className={css.chevron} viewBox="0 0 12 12" aria-hidden="true"><path d="M4 2l4 4-4 4" /></svg>
            Rules
          </button>
        </h2>
        {rulesOpen && <>
        <p className={css.intro}>
          Each GritQL rewrite is a drag gesture. Drag underlined code to refactor it, or click to edit as usual.
          Hold Alt to select text by dragging. Press F2 on a name to rename it everywhere.
        </p>
        {rules.map((r) => {
          const report = reports[r.id];
          return (
            <section key={r.id} className={r.enabled !== false ? css.rule : `${css.rule} ${css.off}`} style={{ "--rule-color": r.color } as React.CSSProperties}>
              <div className={css.ruleHead}>
                <label className={css.ruleLabel}>
                  <input type="checkbox" className={css.checkbox} checked={r.enabled !== false} onChange={(e) => editRule(r.id, { enabled: e.target.checked })} />
                  <input className={css.name} aria-label="Rule name" value={r.name} onChange={(e) => editRule(r.id, { name: e.target.value })} />
                </label>
                {r.enabled !== false && report && !report.error && (
                  <span className={css.count}>{report.matches} {report.matches === 1 ? "match" : "matches"}</span>
                )}
              </div>
              <textarea className={css.pattern} aria-label={`${r.name} pattern`} spellCheck={false} value={r.pattern} rows={r.pattern.split("\n").length}
                onChange={(e) => editRule(r.id, { pattern: e.target.value })} />
              {r.enabled !== false && report?.error && <p className={css.error}>{report.error}</p>}
            </section>
          );
        })}
        <button className={css.button} onClick={() => setRules((rs) => [...rs, {
          id: crypto.randomUUID(), name: "New rule", color: "#7048c6", enabled: true, pattern: "`$a + $b` => `$b + $a`",
        }])}>Add rule</button>
        </>}
      </aside>
    </div>
  );
}
