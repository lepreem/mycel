// Markdown to our note format. Used for Markdown imports and for pasting.
import { Lexer, type Token, type Tokens } from "marked";
import { newId } from "./ids";
import { ensureIds, para, text, type Mark, type PMNode } from "./pm";

/** Finds the note a [[wikilink]] or relative .md link points at. */
export type Resolve = (target: string) => string | null;

const HTML_MARK: Record<string, string> = { u: "underline", ins: "underline", sub: "subscript", sup: "superscript", kbd: "kbd", mark: "highlight", b: "bold", strong: "bold", i: "italic", em: "italic", s: "strike", del: "strike", code: "code" };
const SPECIAL = /(\$\$[^$]+\$\$|\$(?![\s$])(?:\\.|[^$\\\n])*?[^\s\\$]\$(?!\d)|\$[^\s$]\$(?!\d)|!?\[\[[^\]\n]+\]\]|==(?=\S)[^=\n]+?==|(?<![\w&/#])#[\p{L}\p{N}_][\p{L}\p{N}_/-]*)/u;

export function mdToDoc(md: string, resolve: Resolve = () => null): PMNode {
  const content = blocks(new Lexer({ gfm: true, breaks: false }).lex(protect(md.replace(/\r\n?/g, "\n"))), resolve);
  return ensureIds({ type: "doc", content: content.length ? content : [para()] });
}

// Marked would treat _ and * inside maths as emphasis, so hide maths from it until later.
const HOLD = /\u0001(\d+)\u0002/g;
let held: string[] = [];
function protect(md: string): string {
  held = [];
  const keep = (s: string) => `\u0001${held.push(s) - 1}\u0002`;
  return md.split(/(^(?:```|~~~)[\s\S]*?^(?:```|~~~)[^\n]*$|`[^`\n]+`)/m).map((part, i) => i % 2 ? part : part
    .replace(/^[ \t]*\$\$\n?([\s\S]+?)\n?[ \t]*\$\$[ \t]*$/gm, (_, t) => "\n" + keep(`$$${t}$$`) + "\n")
    .replace(/\\\[([\s\S]+?)\\\]/g, (_, t) => "\n\n" + keep(`$$${t}$$`) + "\n\n")
    .replace(/\\\((.+?)\\\)/g, (_, t) => keep(`$${t}$`))
    .replace(/\$(?![\s$])(?:\\.|[^$\\\n])*?[^\s\\$]\$(?!\d)|\$[^\s$\\]\$(?!\d)/g, keep)).join("");
}
const release = (s: string) => s.replace(HOLD, (_, i) => held[Number(i)] ?? "");

function blocks(tokens: Token[], r: Resolve): PMNode[] {
  return tokens.flatMap((t) => block(t, r));
}
const some = (c: PMNode[]) => (c.length ? c : [para()]);

function block(token: Token, r: Resolve): PMNode[] {
  const t = token as any;
  switch (token.type) {
    case "space": case "def": return [];
    case "heading": return [{ type: "heading", attrs: { id: newId(), level: t.depth }, content: inline(t.tokens, r) }];
    case "paragraph": case "text": {
      const raw = release(t.text ?? "").trim();
      const m = raw.match(/^\$\$([\s\S]+)\$\$$/);
      if (m && !m[1]!.includes("$$")) return [{ type: "mathBlock", attrs: { id: newId(), latex: m[1]!.trim() } }];
      return [para(...inline(t.tokens ?? [{ type: "text", raw: t.text, text: t.text }], r))];
    }
    case "code": return [{ type: "codeBlock", attrs: { id: newId(), language: (t.lang ?? "").split(/\s/)[0] || null }, content: t.text ? [text(t.text)] : [] }];
    case "hr": return [{ type: "horizontalRule", attrs: { id: newId() } }];
    case "blockquote": {
      const kids = some(blocks(t.tokens, r));
      const first = kids[0]!, head = first.content?.[0]?.text?.match(/^\[!(\w+)\][+-]?[ \t]*(.*)/);
      if (first.type === "paragraph" && head) {
        const rest = first.content!.slice(1);
        const nl = (first.content![0]!.text ?? "").indexOf("\n");
        const body = nl >= 0 ? [text(first.content![0]!.text!.slice(nl + 1)), ...rest] : rest[0]?.type === "hardBreak" ? rest.slice(1) : rest;
        return [{ type: "callout", attrs: { id: newId(), kind: head[1]!.toLowerCase(), title: head[2] || "", icon: "" }, content: some([...(body.length ? [para(...body)] : []), ...kids.slice(1)]) }];
      }
      return [{ type: "blockquote", attrs: { id: newId() }, content: kids }];
    }
    case "list": {
      const l = t as Tokens.List;
      const task = l.items.some((i) => i.task);
      return [{
        type: task ? "taskList" : l.ordered ? "orderedList" : "bulletList",
        attrs: { id: newId(), ...(l.ordered && !task ? { start: Number(l.start) || 1 } : {}) },
        content: l.items.map((i) => ({
          type: task ? "taskItem" : "listItem",
          attrs: { id: newId(), ...(task ? { checked: !!i.checked } : {}) },
          content: some(blocks(i.tokens.filter((x) => (x.type as string) !== "checkbox"), r)),
        })),
      }];
    }
    case "table": {
      const tb = t as Tokens.Table;
      const cell = (type: string, c: Tokens.TableCell, i: number): PMNode => {
        const p = para(...inline(c.tokens, r));
        if (tb.align[i]) p.attrs!.ial = { style: `text-align: ${tb.align[i]};` };
        return { type, attrs: { colspan: 1, rowspan: 1, colwidth: null }, content: [p] };
      };
      return [{
        type: "table", attrs: { id: newId() },
        content: [{ type: "tableRow", content: tb.header.map((c, i) => cell("tableHeader", c, i)) }, ...tb.rows.map((row) => ({ type: "tableRow", content: row.map((c, i) => cell("tableCell", c, i)) }))],
      }];
    }
    case "html": {
      const html = release(t.text).trim();
      return html && !/^<!--[\s\S]*-->$/.test(html) ? [{ type: "htmlBlock", attrs: { id: newId(), html } }] : [];
    }
    default: return t.text ? [para(text(release(t.text)))] : [];
  }
}

const unesc = (s: string) => s.replace(/&(amp|lt|gt|quot|#39);/g, (_, e) => ({ amp: "&", lt: "<", gt: ">", quot: '"', "#39": "'" })[e as string]!);

function plain(s: string, marks: Mark[], r: Resolve): PMNode[] {
  const out: PMNode[] = [];
  const put = (t: string, m = marks) => t.split("\n").forEach((line, i) => { if (i) out.push({ type: "hardBreak" }); if (line) out.push(text(line, m)); });
  const at = (type: string, attrs: Record<string, any>) => out.push(marks.length ? { type, attrs, marks } : { type, attrs });
  for (const part of release(s).split(SPECIAL)) {
    if (!part) continue;
    if (/^\$\$?[^$]/.test(part) && part.endsWith("$") && part.length > 2) at("mathInline", { latex: part.replace(/^\$+|\$+$/g, "") });
    else if (/^!?\[\[/.test(part)) {
      const body = part.replace(/^!?\[\[|\]\]$/g, "");
      const [target, label] = [body.split("|")[0]!, body.split("|").slice(1).join("|")];
      if (part.startsWith("!") && /\.(png|jpe?g|gif|webp|svg|avif)$/i.test(target)) { out.push({ type: "image", attrs: { src: target, alt: label, title: null, width: null } }); continue; }
      const id = resolve_(r, target);
      if (id) at("blockRef", { id, label: label || target.split("/").pop()!.split("#")[0], dynamic: !label });
      else put(part);
    } else if (/^==.+==$/.test(part)) put(part.slice(2, -2), [...marks, { type: "highlight" }]);
    else if (/^#[^\s#]/.test(part) && SPECIAL.test(part) && !/^#\d+$/.test(part)) at("tag", { name: part.slice(1) });
    else put(part);
  }
  return out;
}
const resolve_ = (r: Resolve, target: string) => { try { return r(decodeURIComponent(target)); } catch { return r(target); } };

function inline(tokens: Token[] = [], r: Resolve, marks: Mark[] = []): PMNode[] {
  const out: PMNode[] = [];
  let html: Mark[] = [];
  for (const token of tokens) {
    const t = token as any, m = [...marks, ...html];
    switch (token.type) {
      case "text": case "escape": out.push(...(t.tokens ? inline(t.tokens, r, m) : token.type === "escape" ? [text(unesc(t.text), m)] : plain(unesc(t.text), m, r))); break;
      case "strong": out.push(...inline(t.tokens, r, [...m, { type: "bold" }])); break;
      case "em": out.push(...inline(t.tokens, r, [...m, { type: "italic" }])); break;
      case "del": out.push(...inline(t.tokens, r, [...m, { type: "strike" }])); break;
      case "codespan": if (t.text) out.push(text(release(unesc(t.text)), [...m, { type: "code" }])); break;
      case "br": out.push({ type: "hardBreak" }); break;
      case "link": {
        const id = /^[a-z][a-z\d+.-]*:|^#/i.test(t.href) ? null : resolve_(r, t.href);
        if (id) out.push({ type: "blockRef", attrs: { id, label: release(t.text), dynamic: false }, ...(m.length ? { marks: m } : {}) });
        else out.push(...inline(t.tokens, r, [...m, { type: "link", attrs: { href: t.href, ...(t.title ? { title: t.title } : {}) } }]));
        break;
      }
      case "image": out.push({ type: "image", attrs: { src: t.href, alt: t.text ?? "", title: t.title ?? null, width: null } }); break;
      case "html": {
        const tag = String(t.text).match(/^<(\/?)([a-z]+)[^>]*>$/i);
        const name = tag?.[2]?.toLowerCase() ?? "";
        if (name === "br") out.push({ type: "hardBreak" });
        else if (HTML_MARK[name]) html = tag![1] ? html.filter((x) => x.type !== HTML_MARK[name]) : [...html, { type: HTML_MARK[name]! }];
        else if (!/^<!--/.test(t.text)) out.push(...plain(t.text, m, r));
        break;
      }
      default: if (t.text) out.push(...plain(t.text, m, r));
    }
  }
  return out.map((n) => (n.type === "text" && n.marks ? text(n.text!, dedupe(n.marks)) : n)).filter((n) => n.type !== "text" || n.text);
}
const dedupe = (m: Mark[]) => m.filter((x, i) => m.findIndex((y) => y.type === x.type) === i);

/** Is this pasted text worth reading as Markdown rather than as is? */
export const looksLikeMarkdown = (s: string) =>
  /^(#{1,6} |[-*+] |\d+\. |> |```|\|.*\|$|- \[[ x]\] |\$\$)/m.test(s) || /\*\*[^*\n]+\*\*|\[[^\]\n]+\]\([^)\n]+\)|(^|\s)\$[^\s$][^$\n]*\$/.test(s);
