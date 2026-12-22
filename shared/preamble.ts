// Your own LaTeX commands, available in every formula.
//
// KaTeX, which draws the formulas, understands \def but not everything a real preamble uses. This
// reads the usual LaTeX ways of defining a command and turns each into a \def. Definitions are
// handled one at a time, so a mistake in one doesn't take the others down.
import katex from "katex";
import "katex/contrib/mhchem"; // \ce{} and \pu{}, for chemistry

export type Command = {
  name: string;
  /** How many {arguments} it takes, not counting one in [brackets]. */
  args: number;
  optional: boolean;
  line: number;
};
export type Problem = { line: number; message: string };
export type Preamble = { macros: Record<string, any>; commands: Command[]; problems: Problem[] };

export const KATEX = { strict: false, trust: false, maxSize: 50, maxExpand: 2000 } as const;

/** Commands people's preambles lean on that KaTeX doesn't have. */
const HELPERS = ["\\def\\ensuremath#1{#1}", "\\def\\xspace{}"];

const NEW = new Set(["\\newcommand", "\\renewcommand", "\\providecommand", "\\DeclareRobustCommand"]);
const DEFS = new Set(["\\def", "\\gdef", "\\edef", "\\xdef"]);
const QUIET = new Set(["\\makeatletter", "\\makeatother", "\\global", "\\long", "\\relax", "\\protect"]);
const WHY: Record<string, string> = {
  "\\usepackage": "Packages can't be loaded here. Define the commands you need from it instead.",
  "\\RequirePackage": "Packages can't be loaded here. Define the commands you need from it instead.",
  "\\documentclass": "Not needed here, so it's skipped.",
  "\\newenvironment": "New environments aren't supported, only commands.",
  "\\renewenvironment": "New environments aren't supported, only commands.",
};

class Bad extends Error {}

export function parsePreamble(source: string): Preamble {
  // Blank out comments, keeping every character's place so line numbers stay right.
  const s = source.replace(/(\\[\\%])|%[^\n]*/g, (m, escaped) => escaped ?? " ".repeat(m.length));
  const macros: Record<string, any> = {}, problems: Problem[] = [], found = new Map<string, Command>();
  let i = 0;
  const lineAt = (p: number) => { let n = 1; for (let k = 0; k < p; k++) if (s[k] === "\n") n++; return n; };
  const space = () => { while (i < s.length && /\s/.test(s[i]!)) i++; };
  /** \word or \symbol at the cursor. */
  const control = () => { const m = /^\\(?:[a-zA-Z@]+|[\s\S])/.exec(s.slice(i, i + 200)); if (!m) return null; i += m[0].length; return m[0]; };
  const until = (open: string, close: string) => {
    const from = i;
    let depth = 0;
    for (; i < s.length; i++) {
      const c = s[i]!;
      if (c === "\\") { i++; continue; }
      if (close === "]" && depth && (c === "{" || c === "}")) { depth += c === "{" ? 1 : -1; continue; }
      if (c === open) depth++;
      else if (c === close && !--depth) { i++; return s.slice(from + 1, i - 1); }
    }
    i = from + 1;
    throw new Bad(`This ${open} is never closed`);
  };
  /** {…}, or a single token the way TeX allows. */
  const group = (what: string) => {
    space();
    if (s[i] === "{") return until("{", "}");
    if (s[i] === "\\") return control()!;
    if (i < s.length && s[i] !== "}") return s[i++]!;
    throw new Bad(`${what} is missing`);
  };
  const bracket = () => { space(); return s[i] === "[" ? until("[", "]") : null; };
  const star = () => { space(); if (s[i] !== "*") return false; i++; return true; };
  const nameOf = () => {
    const n = group("The command's name").trim();
    if (!/^\\(?:[a-zA-Z@]+|[^a-zA-Z@\s])$/.test(n)) throw new Bad(`“${n}” isn't a command name. It should look like \\name`);
    return n;
  };
  const run = (tex: string) => {
    try { katex.renderToString(tex, { ...KATEX, macros, globalGroup: true, throwOnError: true }); }
    catch (e) { throw new Bad(clean(e)); }
  };
  const add = (name: string, args: number, optional: boolean, at: number) => { found.delete(name); found.set(name, { name, args, optional, line: lineAt(at) }); };
  const params = (n: number, from = 1) => Array.from({ length: n }, (_, k) => `#${k + from}`).join("");

  for (const h of HELPERS) run(h);

  while (space(), i < s.length) {
    const at = i;
    try {
      const c = control();
      if (!c) {
        // Say it once per run of stray text.
        const text = s.slice(i).split("\n")[0]!.trim();
        const next = s.slice(i).search(/\n|\\(?:new|renew|provide)command|\\[gex]?def(?![a-zA-Z@])|\\DeclareMathOperator/);
        i = next < 0 ? s.length : i + Math.max(1, next);
        throw new Bad(`“${text.length > 30 ? text.slice(0, 30) + "…" : text}” isn't a definition, so it's skipped`);
      }
      if (QUIET.has(c)) continue;
      if (NEW.has(c)) {
        star();
        const name = nameOf(), count = bracket(), fallback = count === null ? null : bracket(), body = group("The definition");
        const n = count === null ? 0 : Number(count);
        if (!Number.isInteger(n) || n < 0 || n > 9) throw new Bad(`[${count}] should be a number of arguments from 0 to 9`);
        const high = Math.max(0, ...[...body.matchAll(/(?<!\\)#(\d)/g)].map((m) => Number(m[1])));
        if (high > n) throw new Bad(`${name} uses #${high} but ${n ? `takes only ${n} argument${n === 1 ? "" : "s"}` : "takes no arguments"}. Write [${high}] after its name`);
        if (fallback !== null && n > 0) {
          if (!/^\\[a-zA-Z@]+$/.test(name)) throw new Bad("Only commands named with letters can have an optional argument");
          const inner = `${name}@with`;
          run(`\\def${inner}[#1]${params(n - 1, 2)}{${body}}\\def${name}{\\@ifnextchar[{${inner}}{${inner}[{${fallback}}]}}`);
          add(name, n - 1, true, at);
        } else { run(`\\def${name}${params(n)}{${body}}`); add(name, n, false, at); }
      } else if (c === "\\DeclareMathOperator") {
        const limits = star(), name = nameOf();
        run(`\\def${name}{\\operatorname${limits ? "*" : ""}{${group("The operator's text")}}}`);
        add(name, 0, false, at);
      } else if (DEFS.has(c)) {
        space();
        const name = control();
        if (!name) throw new Bad(`${c} should be followed by a \\name`);
        const from = i;
        while (i < s.length && s[i] !== "{") i++;
        const pattern = s.slice(from, i), body = group("The definition");
        run(`${c === "\\edef" || c === "\\xdef" ? "\\xdef" : "\\def"}${name}${pattern}{${body}}`);
        add(name, (pattern.match(/#\d/g) ?? []).length, false, at);
      } else if (c === "\\let") {
        space();
        const name = control();
        space(); if (s[i] === "=") i++; space();
        const to = s[i] === "\\" ? control() : s[i++];
        if (!name || !to) throw new Bad("\\let needs a new name and an existing command");
        run(`\\let${name}=${to}`);
        add(name, 0, false, at);
      } else {
        // Something this can't use. Step over its arguments so they aren't reported as well.
        while (star(), space(), s[i] === "{" || s[i] === "[") s[i] === "{" ? until("{", "}") : until("[", "]");
        throw new Bad(WHY[c] ? `${c}: ${WHY[c]}` : `${c} doesn't define a command, so it's skipped`);
      }
    } catch (e) {
      if (!(e instanceof Bad)) throw e;
      problems.push({ line: lineAt(at), message: e.message });
      if (i <= at) i = at + 1;
    }
  }

  // A definition can be well formed and still use a command that doesn't exist.
  const commands = [...found.values()];
  for (const c of commands) {
    try { katex.renderToString(example(c), { ...KATEX, macros: { ...macros }, throwOnError: true }); }
    catch (e) { const m = clean(e); if (/undefined control sequence|never finishes/i.test(m)) problems.push({ line: c.line, message: `${c.name}: ${m}` }); }
  }
  problems.sort((a, b) => a.line - b.line);
  return { macros, commands, problems };
}

const clean = (e: unknown) => {
  const m = (e instanceof Error ? e.message : String(e)).replace(/^KaTeX parse error: /, "").replace(/ at (?:position \d+|end of input):[\s\S]*$/, "");
  return /too many expansions/i.test(m) ? "It never finishes. Does it use itself?" : m;
};

/** The command with letters filled in, to show what it does. */
export const example = (c: Command) => c.name + Array.from({ length: c.args }, (_, i) => `{${"xyzabcuvw"[i]}}`).join("") + (c.args ? "" : " ");
/** What to insert for it: empty braces to fill in. */
export const usage = (c: Command) => (c.args ? c.name + "{}".repeat(c.args) : c.name + " ");

/** SiYuan keeps macros as JSON, like {"\\R": "\\mathbb{R}", "\\abs": "|#1|"}. */
export function fromSiyuanMacros(json: string): { name: string; tex: string }[] {
  const o = JSON.parse(json) as Record<string, unknown>;
  return Object.entries(o).filter((e): e is [string, string] => typeof e[1] === "string" && /^\\(?:[a-zA-Z@]+|[^a-zA-Z@\s])$/.test(e[0])).map(([name, body]) => {
    const n = Math.max(0, ...[...body.matchAll(/#(\d)/g)].map((m) => Number(m[1])));
    return { name, tex: `\\newcommand{${name}}${n ? `[${n}]` : ""}{${body}}` };
  });
}
