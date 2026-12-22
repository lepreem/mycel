// Draws formulas, with your preamble's commands available in all of them.
import katex from "katex";
import { KATEX, parsePreamble, type Preamble } from "../../shared/preamble";

let preamble: Preamble = parsePreamble("");
const views = new Set<() => void>();

export const getPreamble = () => preamble;
/** Switches to a new preamble and redraws every formula on screen. */
export function setPreamble(text: string): Preamble {
  preamble = parsePreamble(text);
  views.forEach((redraw) => redraw());
  return preamble;
}
/** Calls back when formulas need drawing again. Returns a function that stops it. */
export function onRedraw(fn: () => void) { views.add(fn); return () => void views.delete(fn); }

// A copy each time, so a \gdef inside one formula stays in that formula.
const options = (block: boolean) => ({ ...KATEX, displayMode: block, macros: { ...preamble.macros } });

export function renderMath(target: HTMLElement, latex: string, block: boolean) {
  try { katex.render(latex || (block ? "\\text{Empty formula}" : "\\square"), target, { ...options(block), throwOnError: false }); }
  catch { target.textContent = latex; }
}
export function mathError(latex: string, block: boolean): string {
  try { katex.renderToString(latex, { ...options(block), throwOnError: true }); return ""; }
  catch (e) { return (e instanceof Error ? e.message : String(e)).replace(/^KaTeX parse error: /, "").replace(/ at (?:position \d+|end of input):[\s\S]*$/, ""); }
}

/** Common commands to suggest, with {} where something goes. */
export const BUILT_IN = ("\\alpha \\beta \\gamma \\delta \\epsilon \\varepsilon \\zeta \\eta \\theta \\vartheta \\iota \\kappa \\lambda \\mu \\nu \\xi \\pi \\rho \\sigma \\tau \\upsilon \\phi \\varphi \\chi \\psi \\omega \\Gamma \\Delta \\Theta \\Lambda \\Xi \\Pi \\Sigma \\Phi \\Psi \\Omega "
  + "\\frac{}{} \\dfrac{}{} \\tfrac{}{} \\sqrt{} \\binom{}{} \\vec{} \\hat{} \\bar{} \\tilde{} \\dot{} \\ddot{} \\overline{} \\underline{} \\overbrace{} \\underbrace{} \\overset{}{} \\underset{}{} \\text{} \\mathbb{} \\mathbf{} \\mathcal{} \\mathfrak{} \\mathrm{} \\mathsf{} \\mathscr{} \\boldsymbol{} \\operatorname{} \\boxed{} \\cancel{} \\phantom{} \\color{} \\tag{} \\ce{} \\pmod{} \\xrightarrow{} "
  + "\\sum \\prod \\int \\iint \\iiint \\oint \\lim \\limsup \\liminf \\sup \\inf \\max \\min \\sin \\cos \\tan \\arcsin \\arccos \\arctan \\sinh \\cosh \\tanh \\log \\ln \\exp \\det \\dim \\ker \\gcd \\deg \\arg \\nabla \\partial \\infty \\forall \\exists \\nexists \\in \\notin \\subset \\subseteq \\supset \\supseteq \\cup \\cap \\setminus \\emptyset \\varnothing \\land \\lor \\neg \\implies \\iff \\to \\mapsto \\rightarrow \\leftarrow \\Rightarrow \\Leftarrow \\leftrightarrow \\Leftrightarrow \\uparrow \\downarrow \\le \\ge \\leq \\geq \\ne \\neq \\approx \\equiv \\sim \\simeq \\cong \\propto \\ll \\gg \\prec \\succ \\perp \\parallel \\mid \\nmid \\times \\cdot \\div \\pm \\mp \\circ \\oplus \\otimes \\star \\ast \\bullet \\dots \\cdots \\ldots \\vdots \\ddots \\angle \\triangle \\square \\hbar \\ell \\Re \\Im \\aleph \\dagger \\langle \\rangle \\lfloor \\rfloor \\lceil \\rceil \\left \\right \\middle \\quad \\qquad \\displaystyle \\limits").split(" ");
