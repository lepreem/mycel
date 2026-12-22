import { expect, test } from "bun:test";
import katex from "katex";
import { fromSiyuanMacros, KATEX, parsePreamble, usage } from "../shared/preamble";

/** What a formula looks like once drawn, so two ways of writing it can be compared. */
const draw = (tex: string, preamble = "") => katex.renderToString(tex, { ...KATEX, macros: { ...parsePreamble(preamble).macros }, throwOnError: true, output: "html" });
const same = (preamble: string, short: string, long: string) => {
  expect(parsePreamble(preamble).problems).toEqual([]);
  expect(draw(short, preamble)).toBe(draw(long));
};

test("commands work with and without arguments", () => {
  same("\\newcommand{\\hello}{\\text{custom string}}", "\\hello", "\\text{custom string}");
  same("\\newcommand{\\pair}[2]{\\langle #1, #2 \\rangle}", "\\pair{x}{y^2}", "\\langle x, y^2 \\rangle");
  same("\\newcommand\\Rn{\\mathbb{R}^n}", "\\Rn", "\\mathbb{R}^n");
  same("\\def\\half#1{\\frac{#1}{2}}", "\\half{q}", "\\frac{q}{2}");
  same("\\DeclareMathOperator{\\Var}{Var}\n\\DeclareMathOperator*{\\best}{best}", "\\Var X \\best_x", "\\operatorname{Var} X \\operatorname*{best}_x");
  same("\\newcommand{\\RR}{\\ensuremath{\\mathbb{R}}\\xspace}", "\\RR", "\\mathbb{R}");
});

test("an argument can have a default", () => {
  const p = "\\newcommand{\\norm}[2][2]{\\|#2\\|_{#1}}";
  same(p, "\\norm{x}", "\\|x\\|_{2}");
  same(p, "\\norm[1]{x}", "\\|x\\|_{1}");
  expect(parsePreamble(p).commands[0]).toMatchObject({ name: "\\norm", args: 1, optional: true });
});

test("commands can use each other, and replace ones that exist", () => {
  same("\\newcommand{\\E}{\\mathbb{E}}\n\\newcommand{\\mean}[1]{\\E[#1]}", "\\mean{X}", "\\mathbb{E}[X]");
  same("\\newcommand{\\R}{\\mathbf{R}}", "\\R", "\\mathbf{R}");
  same("\\let\\oldvec\\vec\n\\renewcommand{\\vec}[1]{\\oldvec{\\mathbf{#1}}}", "\\vec{v}", "\\vec{\\mathbf{v}}");
});

test("comments, spacing and packages from a real preamble don't get in the way", () => {
  const p = parsePreamble("% my macros \\newcommand{\\no}{no}\n\\usepackage[utf8]{inputenc}\n\n\\newcommand {\\pct} [1] {#1\\%} % trailing\n\\newtheorem{thm}{Theorem}\n");
  expect(p.commands.map((c) => c.name)).toEqual(["\\pct"]);
  expect(p.problems.map((x) => x.line)).toEqual([2, 5]);
  expect(p.problems[0]!.message).toContain("Packages");
});

test("a mistake is pointed out and the rest still works", () => {
  const p = parsePreamble("\\newcommand{\\a}{1}\n\\newcommand{\\bad}{\\nosuchthing}\nhello there\n\\newcommand{\\few}{#1}\n\\def\\loop{\\loop}\n\\newcommand{\\z}{9}\n\\newcommand{\\open}{");
  expect(p.commands.map((c) => c.name)).toEqual(["\\a", "\\bad", "\\loop", "\\z"]);
  expect(p.problems.map((x) => x.line)).toEqual([2, 3, 4, 5, 7]);
  expect(p.problems[2]!.message).toContain("Write [1]");
  expect(p.problems[3]!.message).toContain("never finishes");
  expect(p.problems[4]!.message).toContain("never closed");
});

test("one formula can't change another", () => {
  const { macros } = parsePreamble("\\newcommand{\\v}{1}");
  katex.renderToString("\\gdef\\v{2}\\v", { ...KATEX, macros: { ...macros } });
  expect(katex.renderToString("\\v", { ...KATEX, macros: { ...macros }, output: "html" })).toBe(draw("1"));
});

test("SiYuan's macros become definitions", () => {
  const list = fromSiyuanMacros('{"\\\\RR":"\\\\mathbb{R}","\\\\abs":"\\\\left|#1\\\\right|","junk":"x"}');
  expect(list.map((m) => m.tex)).toEqual(["\\newcommand{\\RR}{\\mathbb{R}}", "\\newcommand{\\abs}[1]{\\left|#1\\right|}"]);
  expect(usage(parsePreamble(list[1]!.tex).commands[0]!)).toBe("\\abs{}");
});
