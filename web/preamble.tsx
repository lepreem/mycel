// The LaTeX preamble: where you define commands that every formula can use.
import { useEffect, useRef, useState } from "react";
import { example, parsePreamble, type Command } from "../shared/preamble";
import { bus } from "./bus";
import { getPreamble, mathError, onRedraw, renderMath, setPreamble } from "./editor/math";
import { api, CLIENT, plural } from "./store";

let text = "";
export async function loadPreamble() {
  text = (await api<{ text: string }>("/preamble")).text;
  setPreamble(text);
  bus.emit("preamble-loaded");
}
// Changed in another window, or by an import.
bus.on("server:preamble", (e) => { if (e.client !== CLIENT) void loadPreamble().catch(() => {}); });

const STARTERS: [string, string][] = [
  ["Number sets", "\\newcommand{\\N}{\\mathbb{N}}\n\\newcommand{\\Z}{\\mathbb{Z}}\n\\newcommand{\\Q}{\\mathbb{Q}}\n\\newcommand{\\R}{\\mathbb{R}}\n\\newcommand{\\C}{\\mathbb{C}}"],
  ["Calculus", "\\newcommand{\\dd}{\\mathop{}\\!\\mathrm{d}}\n\\newcommand{\\dv}[2]{\\frac{\\mathrm{d} #1}{\\mathrm{d} #2}}\n\\newcommand{\\pdv}[2]{\\frac{\\partial #1}{\\partial #2}}"],
  ["Linear algebra", "\\newcommand{\\vect}[1]{\\mathbf{#1}}\n\\newcommand{\\abs}[1]{\\left| #1 \\right|}\n\\newcommand{\\norm}[1]{\\left\\| #1 \\right\\|}\n\\newcommand{\\inner}[2]{\\left\\langle #1, #2 \\right\\rangle}\n\\DeclareMathOperator{\\tr}{tr}\n\\DeclareMathOperator{\\rank}{rank}"],
  ["Probability", "\\newcommand{\\E}{\\mathbb{E}}\n\\newcommand{\\Prob}{\\mathbb{P}}\n\\DeclareMathOperator{\\Var}{Var}\n\\DeclareMathOperator{\\Cov}{Cov}\n\\newcommand{\\iid}{\\overset{\\text{iid}}{\\sim}}"],
  ["Computer science", "\\newcommand{\\bigO}[1]{\\mathcal{O}\\!\\left( #1 \\right)}\n\\DeclareMathOperator*{\\argmin}{arg\\,min}\n\\DeclareMathOperator*{\\argmax}{arg\\,max}"],
];

function Formula({ tex, block = false }: { tex: string; block?: boolean }) {
  const ref = useRef<HTMLSpanElement>(null);
  useEffect(() => { const draw = () => { if (ref.current) renderMath(ref.current, tex, block); }; draw(); return onRedraw(draw); }, [tex, block]);
  return <span ref={ref} />;
}

/** Saves shortly after you stop typing, and again on the way out. */
function useSaved() {
  const [state, setState] = useState<"saved" | "saving" | "failed">("saved");
  const s = useRef({ next: null as string | null, busy: false, timer: 0 }).current;
  const flush = async () => {
    clearTimeout(s.timer);
    if (s.next === null || s.busy) return;
    const sending = s.next;
    s.next = null; s.busy = true;
    try { await api("/preamble", "PUT", { text: sending, client: CLIENT }); if (s.next === null) setState("saved"); }
    catch { s.next ??= sending; setState("failed"); s.timer = window.setTimeout(() => void flush(), 2000); }
    finally { s.busy = false; }
    if (s.next !== null && s.next !== sending) void flush();
  };
  useEffect(() => {
    const leave = (e: BeforeUnloadEvent) => { if (s.next !== null || s.busy) { void flush(); e.preventDefault(); } };
    addEventListener("beforeunload", leave);
    return () => { removeEventListener("beforeunload", leave); void flush(); };
  }, []);
  return { state, save: (t: string) => { s.next = t; setState("saving"); clearTimeout(s.timer); s.timer = window.setTimeout(() => void flush(), 500); } };
}

export function PreambleView() {
  const [value, setValue] = useState(text), [parsed, setParsed] = useState(getPreamble), [trial, setTrial] = useState("");
  const { state, save } = useSaved();
  const area = useRef<HTMLTextAreaElement>(null), timer = useRef(0);
  useEffect(() => bus.on("preamble-loaded", () => { setValue(text); setParsed(getPreamble()); }), []);
  useEffect(() => () => { if (timer.current) { clearTimeout(timer.current); setPreamble(text); } }, []);

  const change = (t: string) => {
    text = t;
    setValue(t);
    save(t);
    clearTimeout(timer.current);
    timer.current = window.setTimeout(() => { timer.current = 0; setParsed(setPreamble(t)); }, 200);
  };
  const addStarter = (block: string) => {
    const have = new Set(parsePreamble(text).commands.map((c) => c.name));
    const lines = block.split("\n").filter((l) => !have.has(parsePreamble(l).commands[0]!.name));
    if (lines.length) change(`${text.trim() ? text.trimEnd() + "\n\n" : ""}${lines.join("\n")}\n`);
  };
  const jump = (line: number) => {
    const el = area.current!, from = value.split("\n").slice(0, line - 1).join("\n").length + (line > 1 ? 1 : 0), to = value.indexOf("\n", from);
    el.focus();
    el.setSelectionRange(from, to < 0 ? value.length : to);
    el.scrollTop = (line - 3) * parseFloat(getComputedStyle(el).lineHeight);
  };
  const { commands, problems } = parsed;
  const shown = trial || (commands[0] ? commands.slice(0, 3).map(example).join(" \\quad ") : "");
  const wrong = trial && mathError(trial, true);
  const has = new Set(commands.map((c) => c.name));
  return (
    <div className="page preamble">
      <h1>LaTeX preamble</h1>
      <p className="lede">Commands you define here work in every formula, in every note.</p>
      <textarea ref={area} className="code-area" aria-label="LaTeX preamble" spellCheck={false} autoCapitalize="off" autoCorrect="off" wrap="off" value={value} onChange={(e) => change(e.target.value)}
        placeholder={"% For example:\n\\newcommand{\\R}{\\mathbb{R}}\n\\newcommand{\\abs}[1]{\\left| #1 \\right|}\n\\DeclareMathOperator{\\Var}{Var}"} />
      <div className="preamble-foot">
        <span>Add</span>{STARTERS.map(([name, block]) => <button key={name} type="button" className="chip-btn" disabled={parsePreamble(block).commands.every((c) => has.has(c.name))} onClick={() => addStarter(block)}>{name}</button>)}
        <span role="status" className="preamble-state">{state === "saving" ? "Saving" : state === "failed" ? "Not saved, retrying" : "Saved"}</span>
      </div>
      {problems.length > 0 && <ul className="problems" role="alert">{problems.map((p, i) => <li key={i}><button type="button" onClick={() => jump(p.line)}>Line {p.line}</button><span>{p.message}</span></li>)}</ul>}
      <h2>Try it</h2>
      <input className="code-line" aria-label="Formula to try" spellCheck={false} value={trial} placeholder={commands[0] ? example(commands[0]).trim() : "x^2"} onChange={(e) => setTrial(e.target.value)} />
      {shown && <div className="trial"><Formula tex={shown} block /></div>}
      {wrong && <p className="fine">{wrong}</p>}
      {commands.length > 0 && <>
        <h2>{plural(commands.length, "command")}</h2>
        <ul className="commands">{commands.map((c) => <CommandRow key={c.name} c={c} onPick={() => { setTrial(example(c).trim()); }} />)}</ul>
      </>}
    </div>
  );
}

const CommandRow = ({ c, onPick }: { c: Command; onPick: () => void }) => (
  <li><button type="button" onClick={onPick}><code>{example(c).trim()}</code><Formula tex={example(c)} /></button></li>
);
