// Every kind of block and inline element a note can hold, and how each one looks and behaves.
import { Extension, InputRule, Mark, Node, mergeAttributes, type Editor } from "@tiptap/core";
import { Code } from "@tiptap/extension-code";
import { CodeBlockLowlight } from "@tiptap/extension-code-block-lowlight";
import { Highlight } from "@tiptap/extension-highlight";
import { ListItem, TaskItem, TaskList } from "@tiptap/extension-list";
import { Subscript } from "@tiptap/extension-subscript";
import { Superscript } from "@tiptap/extension-superscript";
import { Table, TableCell, TableHeader, TableRow } from "@tiptap/extension-table";
import type { Node as PMNode } from "@tiptap/pm/model";
import type { NodeView } from "@tiptap/pm/view";
import StarterKit from "@tiptap/starter-kit";
import katex from "katex";
import { common, createLowlight } from "lowlight";
import { ID_TYPES } from "../../shared/pm";
import { bus } from "../bus";

/* ---------- helpers ---------- */

export const el = (tag: string, cls = "", text = "") => {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text) e.textContent = text;
  return e;
};

/** Styles come from imported and pasted notes, so only let through ones that can't break the page. */
export function safeStyle(style = ""): string {
  return style.split(";").map((s) => s.trim()).filter((s) => {
    const m = s.match(/^(color|background-color|font-size|text-align|font-weight|font-family)\s*:\s*(.+)$/i);
    return m && !/url|expression|[\\<>{}]/i.test(m[2]!);
  }).join("; ");
}

/** Drops the tags that could reach another site just by being on the page, like a preconnect. */
function tameHtml(html: string) {
  const d = new DOMParser().parseFromString(html, "text/html");
  d.querySelectorAll("script, link, meta, base").forEach((e) => e.remove());
  return d.head.innerHTML + d.body.innerHTML;
}

export const localSrc = (src = "") => (/^(assets|emojis)\//.test(src) ? "/assets/" + src.replace(/^assets\//, "").split("/").map((p) => encodeURIComponent(safeDecode(p))).join("/") : src);
const safeDecode = (s: string) => { try { return decodeURIComponent(s); } catch { return s; } };
export const isRemote = (src = "") => /^(https?:)?\/\//i.test(src);
export const safeHref = (href = "") => (/^(https?:|mailto:|tel:|obsidian:|zotero:|file:|#|\/|assets\/)/i.test(href) || !/^[a-z][a-z\d+.-]*:/i.test(href) ? href : "");

export function renderMath(target: HTMLElement, latex: string, block: boolean) {
  try {
    katex.render(latex || (block ? "\\text{Empty formula}" : "\\square"), target, { displayMode: block, throwOnError: false, strict: false, trust: false, maxSize: 50, maxExpand: 500 });
  } catch { target.textContent = latex; }
}

const attr = <T,>(name: string, def: T, data = `data-${name}`) => ({
  default: def,
  parseHTML: (e: HTMLElement) => { const v = e.getAttribute(data); if (v === null) return def; return typeof def === "boolean" ? v === "true" : typeof def === "number" ? Number(v) : v; },
  renderHTML: (a: Record<string, any>) => (a[name] === null || a[name] === undefined || a[name] === "" || a[name] === false ? {} : { [data]: String(a[name]) }),
});

const update = (editor: Editor, getPos: () => number | undefined, attrs: Record<string, any>) => {
  const pos = getPos();
  if (pos === undefined) return;
  const node = editor.state.doc.nodeAt(pos);
  if (node) editor.view.dispatch(editor.state.tr.setNodeMarkup(pos, undefined, { ...node.attrs, ...attrs }));
};

function paintBlock(dom: HTMLElement, node: PMNode) {
  dom.dataset.id = node.attrs.id ?? "";
  if (node.attrs.ial?.style) dom.style.cssText = safeStyle(node.attrs.ial.style);
  dom.classList.toggle("is-folded", !!node.attrs.folded);
}

/* ---------- attributes shared by all blocks ---------- */

const BlockAttrs = Extension.create({
  name: "blockAttrs",
  addGlobalAttributes() {
    return [{
      types: ID_TYPES,
      attributes: {
        id: { default: null, keepOnSplit: false, parseHTML: (e) => e.getAttribute("data-id"), renderHTML: (a) => (a.id ? { "data-id": a.id } : {}) },
        ial: {
          default: null, keepOnSplit: false,
          parseHTML: (e) => { try { return JSON.parse(e.getAttribute("data-ial") ?? "null"); } catch { return null; } },
          renderHTML: (a) => {
            if (!a.ial) return {};
            const style = safeStyle(a.ial.style), badge = [a.ial.bookmark && `🔖 ${a.ial.bookmark}`, a.ial.name, a.ial.memo].filter(Boolean).join(" · ");
            return { "data-ial": JSON.stringify(a.ial), ...(style ? { style } : {}), ...(badge ? { "data-badge": badge } : {}) };
          },
        },
        folded: { default: false, keepOnSplit: false, parseHTML: (e) => e.getAttribute("data-folded") === "true", renderHTML: (a) => (a.folded ? { "data-folded": "true" } : {}) },
      },
    }];
  },
});

/* ---------- marks ---------- */

const TextStyle = Mark.create({
  name: "textStyle", priority: 90,
  addAttributes: () => ({ style: { default: null, parseHTML: (e: HTMLElement) => e.getAttribute("style"), renderHTML: (a: any) => ({ style: safeStyle(a.style) }) } }),
  parseHTML: () => [{ tag: "span[data-style]" }],
  renderHTML: ({ HTMLAttributes }) => ["span", mergeAttributes(HTMLAttributes, { "data-style": "" }), 0],
});
const Kbd = Mark.create({ name: "kbd", priority: 20, parseHTML: () => [{ tag: "kbd" }], renderHTML: () => ["kbd", 0] });
const Memo = Mark.create({
  name: "memo", priority: 10, inclusive: false,
  addAttributes: () => ({ text: { default: "", parseHTML: (e: HTMLElement) => e.getAttribute("title"), renderHTML: (a: any) => ({ title: a.text }) } }),
  parseHTML: () => [{ tag: "span[data-memo]" }],
  renderHTML: ({ HTMLAttributes }) => ["span", mergeAttributes(HTMLAttributes, { "data-memo": "" }), 0],
});

/* ---------- inline ---------- */

const MathInline = Node.create({
  name: "mathInline", group: "inline", inline: true, atom: true, selectable: true,
  addAttributes: () => ({ latex: attr("latex", "") }),
  parseHTML: () => [{ tag: "span[data-math]" }],
  renderHTML: ({ node, HTMLAttributes }) => ["span", mergeAttributes(HTMLAttributes, { "data-math": "" }), `$${node.attrs.latex}$`],
  renderText: ({ node }) => `$${node.attrs.latex}$`,
  addInputRules() {
    return [new InputRule({
      find: /(?<![$\\])\$([^\s$](?:[^$]*[^\s$\\])?)\$$/,
      handler: ({ state, range, match }) => {
        state.tr.replaceWith(range.from, range.to, this.type.create({ latex: match[1] }));
      },
    })];
  },
  addNodeView() {
    return ({ node, getPos, editor }) => {
      const dom = el("span", "math-inline");
      const paint = (n: PMNode) => { dom.textContent = ""; renderMath(dom, n.attrs.latex, false); };
      paint(node);
      dom.addEventListener("click", () => editor.isEditable && bus.emit("math", { editor, pos: getPos()!, dom }));
      return { dom, update: (n) => { if (n.type.name !== "mathInline") return false; if (n.attrs.latex !== node.attrs.latex) paint(n); node = n; return true; }, ignoreMutation: () => true };
    };
  },
});

const BlockRef = Node.create({
  name: "blockRef", group: "inline", inline: true, atom: true, draggable: false,
  addAttributes: () => ({ id: attr("id", "", "data-ref"), label: attr("label", ""), dynamic: attr("dynamic", false), missing: { default: false, rendered: false } }),
  parseHTML: () => [{ tag: "span[data-ref]" }],
  renderHTML: ({ node, HTMLAttributes }) => ["span", mergeAttributes(HTMLAttributes, { class: node.attrs.missing ? "ref is-missing" : "ref" }), node.attrs.label || "Untitled"],
  renderText: ({ node }) => node.attrs.label,
});

const Tag = Node.create({
  name: "tag", group: "inline", inline: true, atom: true,
  addAttributes: () => ({ name: attr("name", "", "data-tag") }),
  parseHTML: () => [{ tag: "span[data-tag]" }],
  renderHTML: ({ node, HTMLAttributes }) => ["span", mergeAttributes(HTMLAttributes, { class: "tag" }), `#${node.attrs.name}`],
  renderText: ({ node }) => `#${node.attrs.name}`,
});

/** Mycel never fetches anything from the web, so a remote picture is a link you can choose to open. */
function remoteCard(src: string, what: string) {
  const a = el("a", "remote") as HTMLAnchorElement;
  a.href = safeHref(src.startsWith("//") ? "https:" + src : src);
  a.target = "_blank"; a.rel = "noreferrer noopener";
  a.append(el("b", "", `${what} on the web`), el("span", "", src.replace(/^(https?:)?\/\//, "").slice(0, 80)));
  a.title = "Not loaded, because Mycel stays offline. Click to open it in your browser.";
  return a;
}

const Image = Node.create({
  name: "image", group: "inline", inline: true, draggable: true,
  addAttributes: () => ({
    src: attr("src", "", "src"), alt: attr("alt", "", "alt"), title: { default: null }, width: { default: null, parseHTML: (e: HTMLElement) => e.getAttribute("width") },
  }),
  parseHTML: () => [{ tag: "img[src]" }],
  renderHTML: ({ HTMLAttributes }) => ["img", HTMLAttributes],
  addNodeView() {
    return ({ node, getPos, editor }) => {
      const dom = el("span", "image");
      const paint = (n: PMNode) => {
        dom.textContent = "";
        if (isRemote(n.attrs.src)) return void dom.append(remoteCard(n.attrs.src, "Picture"));
        const img = el("img") as HTMLImageElement;
        img.src = localSrc(n.attrs.src); img.alt = n.attrs.alt ?? ""; img.loading = "lazy"; img.draggable = false;
        if (n.attrs.width) img.style.width = /%$/.test(n.attrs.width) ? n.attrs.width : `${parseFloat(n.attrs.width)}px`;
        img.addEventListener("error", () => { dom.classList.add("is-broken"); dom.dataset.label = n.attrs.alt || n.attrs.src; });
        img.addEventListener("dblclick", () => window.open(img.src, "_blank", "noopener"));
        dom.append(img);
        if (n.attrs.title) dom.append(el("span", "image-title", n.attrs.title));
        if (!editor.isEditable) return;
        const grip = el("span", "image-grip");
        grip.addEventListener("pointerdown", (e) => {
          e.preventDefault(); e.stopPropagation();
          const x = e.clientX, w = img.getBoundingClientRect().width;
          const move = (m: PointerEvent) => { img.style.width = `${Math.max(48, Math.round(w + m.clientX - x))}px`; };
          const up = () => { removeEventListener("pointermove", move); removeEventListener("pointerup", up); update(editor, getPos, { width: String(parseInt(img.style.width) || w) }); };
          addEventListener("pointermove", move); addEventListener("pointerup", up);
        });
        dom.append(grip);
      };
      paint(node);
      return { dom, update: (n) => { if (n.type.name !== "image") return false; if (n.attrs.src !== node.attrs.src || n.attrs.width !== node.attrs.width) paint(n); node = n; return true; }, ignoreMutation: () => true, stopEvent: (e) => (e.target as HTMLElement).className === "image-grip" };
    };
  },
});

/* ---------- blocks ---------- */

const MathBlock = Node.create({
  name: "mathBlock", group: "block", atom: true, selectable: true, draggable: true,
  addAttributes: () => ({ latex: attr("latex", "") }),
  parseHTML: () => [{ tag: "div[data-math-block]" }],
  renderHTML: ({ node, HTMLAttributes }) => ["div", mergeAttributes(HTMLAttributes, { "data-math-block": "" }), `$$${node.attrs.latex}$$`],
  renderText: ({ node }) => `$$\n${node.attrs.latex}\n$$`,
  addInputRules() {
    return [new InputRule({
      find: /^\$\$\s$/,
      handler: ({ state, range }) => {
        const $p = state.doc.resolve(range.from);
        state.tr.replaceRangeWith($p.before(), $p.after(), this.type.create());
        const at = $p.before();
        setTimeout(() => { const dom = this.editor.view.nodeDOM(at) as HTMLElement | null; if (dom) bus.emit("math", { editor: this.editor, pos: at, dom }); });
      },
    })];
  },
  addNodeView() {
    return ({ node, getPos, editor }) => {
      const dom = el("div", "math-block");
      const paint = (n: PMNode) => { dom.textContent = ""; renderMath(dom, n.attrs.latex, true); paintBlock(dom, n); };
      paint(node);
      dom.addEventListener("click", () => editor.isEditable && bus.emit("math", { editor, pos: getPos()!, dom }));
      return { dom, update: (n) => { if (n.type.name !== "mathBlock") return false; paint(n); return true; }, ignoreMutation: () => true };
    };
  },
});

export const CALLOUTS: Record<string, { icon: string; label: string }> = {
  note: { icon: "📝", label: "Note" }, tip: { icon: "💡", label: "Tip" }, important: { icon: "❗", label: "Important" },
  warning: { icon: "⚠️", label: "Warning" }, caution: { icon: "🚨", label: "Caution" }, question: { icon: "🤔", label: "Question" },
};
const Callout = Node.create({
  name: "callout", group: "block", content: "block+", defining: true, draggable: true,
  addAttributes: () => ({ kind: attr("kind", "note"), title: attr("title", "", "data-title"), icon: attr("icon", "") }),
  parseHTML: () => [{ tag: "div[data-callout]", contentElement: ".callout-body" }],
  renderHTML: ({ HTMLAttributes }) => ["div", mergeAttributes(HTMLAttributes, { "data-callout": "" }), ["div", { class: "callout-body" }, 0]],
  addNodeView() {
    return ({ node, getPos, editor }): NodeView => {
      const dom = el("div", "callout"), head = el("div", "callout-head"), icon = el("button", "callout-icon") as HTMLButtonElement, title = el("input", "callout-title") as HTMLInputElement, contentDOM = el("div", "callout-body");
      head.contentEditable = "false";
      icon.type = "button"; icon.title = "Change the kind of callout";
      head.append(icon, title);
      dom.append(head, contentDOM);
      const paint = (n: PMNode) => {
        const k = CALLOUTS[n.attrs.kind] ?? CALLOUTS.note!;
        dom.dataset.kind = CALLOUTS[n.attrs.kind] ? n.attrs.kind : "note";
        icon.textContent = n.attrs.icon && !/^emojis\//.test(n.attrs.icon) ? n.attrs.icon : k.icon;
        title.placeholder = k.label;
        if (document.activeElement !== title) title.value = n.attrs.title ?? "";
        paintBlock(dom, n);
      };
      paint(node);
      title.readOnly = !editor.isEditable;
      icon.addEventListener("click", () => {
        if (!editor.isEditable) return;
        const all = Object.keys(CALLOUTS), next = all[(all.indexOf(node.attrs.kind) + 1) % all.length]!;
        update(editor, getPos, { kind: next, icon: "", title: Object.values(CALLOUTS).some((c) => c.label === node.attrs.title) ? "" : node.attrs.title });
      });
      title.addEventListener("input", () => update(editor, getPos, { title: title.value }));
      title.addEventListener("keydown", (e) => { if (e.key === "Enter" || e.key === "ArrowDown") { e.preventDefault(); editor.commands.focus(getPos()! + 2); } });
      return { dom, contentDOM, update: (n) => { if (n.type.name !== "callout") return false; node = n; paint(n); return true; }, stopEvent: (e) => head.contains(e.target as HTMLElement), ignoreMutation: (m) => !contentDOM.contains(m.target) };
    };
  },
});

const Toggle = Node.create({
  name: "toggle", group: "block", content: "block+", defining: true, draggable: true,
  parseHTML: () => [{ tag: "div[data-toggle]" }],
  renderHTML: ({ HTMLAttributes }) => ["div", mergeAttributes(HTMLAttributes, { "data-toggle": "" }), 0],
  addNodeView() {
    return ({ node, getPos, editor }): NodeView => {
      const dom = el("div", "toggle"), btn = el("button", "toggle-btn") as HTMLButtonElement, contentDOM = el("div", "toggle-body");
      btn.type = "button"; btn.contentEditable = "false";
      dom.append(btn, contentDOM);
      const paint = (n: PMNode) => { paintBlock(dom, n); btn.setAttribute("aria-expanded", String(!n.attrs.folded)); btn.setAttribute("aria-label", n.attrs.folded ? "Expand" : "Collapse"); };
      paint(node);
      btn.addEventListener("click", () => (editor.isEditable ? update(editor, getPos, { folded: !node.attrs.folded }) : dom.classList.toggle("is-folded")));
      return { dom, contentDOM, update: (n) => { if (n.type.name !== "toggle") return false; node = n; paint(n); return true; }, stopEvent: (e) => e.target === btn, ignoreMutation: (m) => !contentDOM.contains(m.target) };
    };
  },
});

const SuperBlock = Node.create({
  name: "superBlock", group: "block", content: "block+", defining: true, isolating: false,
  addAttributes: () => ({ layout: attr("layout", "row") }),
  parseHTML: () => [{ tag: "div[data-super]" }],
  renderHTML: ({ HTMLAttributes }) => ["div", mergeAttributes(HTMLAttributes, { "data-super": "", class: "super" }), 0],
});

const HtmlBlock = Node.create({
  name: "htmlBlock", group: "block", atom: true, selectable: true, draggable: true,
  addAttributes: () => ({ html: attr("html", "") }),
  parseHTML: () => [{ tag: "div[data-html]" }],
  renderHTML: ({ HTMLAttributes }) => ["div", mergeAttributes(HTMLAttributes)],
  addNodeView() {
    return ({ node, getPos, editor }) => {
      const dom = el("div", "html-block");
      const paint = (n: PMNode) => {
        dom.textContent = "";
        const f = el("iframe") as HTMLIFrameElement;
        // Same origin so its height can be measured; no scripts run inside, whatever the HTML says.
        f.setAttribute("sandbox", "allow-same-origin allow-popups allow-popups-to-escape-sandbox");
        f.title = "HTML block";
        const css = getComputedStyle(document.documentElement);
        f.srcdoc = `<!doctype html><base target="_blank"><style>body{margin:0;font:16px/1.6 system-ui;color:${css.getPropertyValue("--ink")};overflow:hidden}</style>${tameHtml(n.attrs.html)}`;
        f.addEventListener("load", () => { f.style.height = `${Math.min(1200, (f.contentDocument?.documentElement.scrollHeight ?? 60) + 2)}px`; });
        dom.append(f);
        if (editor.isEditable) {
          const b = el("button", "chip-btn", "Edit HTML") as HTMLButtonElement;
          b.type = "button";
          b.addEventListener("click", () => bus.emit("source", { editor, pos: getPos()!, dom, key: "html", label: "HTML" }));
          dom.append(b);
        }
        paintBlock(dom, n);
      };
      paint(node);
      return { dom, update: (n) => { if (n.type.name !== "htmlBlock") return false; if (n.attrs.html !== node.attrs.html) paint(n); node = n; return true; }, ignoreMutation: () => true, stopEvent: (e) => (e.target as HTMLElement).tagName === "BUTTON" };
    };
  },
});

const Media = Node.create({
  name: "media", group: "block", atom: true, selectable: true, draggable: true,
  addAttributes: () => ({ kind: attr("kind", "video"), src: attr("src", ""), width: { default: null }, height: { default: null } }),
  parseHTML: () => [{ tag: "div[data-src][data-kind]" }],
  renderHTML: ({ HTMLAttributes }) => ["div", mergeAttributes(HTMLAttributes)],
  addNodeView() {
    return ({ node }) => {
      const dom = el("div", "media"), { kind, src, width } = node.attrs;
      paintBlock(dom, node);
      if (isRemote(src) || kind === "iframe") dom.append(remoteCard(src, kind === "iframe" ? "Embedded page" : kind === "audio" ? "Audio" : "Video"));
      else {
        const m = el(kind === "audio" ? "audio" : "video") as HTMLVideoElement;
        m.controls = true; m.preload = "metadata"; m.src = localSrc(src);
        if (width && kind !== "audio") m.style.width = `${width}px`;
        dom.append(m);
      }
      return { dom, ignoreMutation: () => true, stopEvent: (e) => !/^drag/.test(e.type) && (e.target as HTMLElement).tagName !== "DIV" };
    };
  },
});

const QueryEmbed = Node.create({
  name: "queryEmbed", group: "block", atom: true, selectable: true, draggable: true,
  addAttributes: () => ({ sql: attr("sql", "") }),
  parseHTML: () => [{ tag: "div[data-sql]" }],
  renderHTML: ({ HTMLAttributes }) => ["div", mergeAttributes(HTMLAttributes)],
  addNodeView() {
    return ({ node, getPos, editor }) => {
      const dom = el("div", "query"), list = el("div", "query-list"), foot = el("div", "query-foot");
      dom.append(list, foot);
      const paint = (n: PMNode) => { paintBlock(dom, n); bus.emit("query", { sql: n.attrs.sql, list, foot, editable: editor.isEditable, edit: () => bus.emit("source", { editor, pos: getPos()!, dom, key: "sql", label: "Query" }) }); };
      paint(node);
      return { dom, update: (n) => { if (n.type.name !== "queryEmbed") return false; if (n.attrs.sql !== node.attrs.sql) paint(n); node = n; return true; }, ignoreMutation: () => true, stopEvent: (e) => !/^drag/.test(e.type) };
    };
  },
});

const lowlight = createLowlight(common);
export const LANGUAGES = [...lowlight.listLanguages(), "mermaid"].sort();
const CodeBlock = CodeBlockLowlight.extend({
  addNodeView() {
    return ({ node, getPos, editor }): NodeView => {
      const dom = el("div", "code"), bar = el("div", "code-bar"), lang = el("input", "code-lang") as HTMLInputElement, copy = el("button", "chip-btn", "Copy") as HTMLButtonElement, pre = el("pre"), contentDOM = el("code"), out = el("div", "code-out");
      bar.contentEditable = "false"; out.contentEditable = "false"; copy.type = "button";
      lang.placeholder = "plain text"; lang.setAttribute("list", "languages"); lang.setAttribute("aria-label", "Language"); lang.readOnly = !editor.isEditable; lang.spellcheck = false;
      bar.append(lang, copy); pre.append(contentDOM); dom.append(bar, pre, out);
      let drawn = "", timer = 0;
      const paint = (n: PMNode) => {
        paintBlock(dom, n);
        if (document.activeElement !== lang) lang.value = n.attrs.language ?? "";
        const isMermaid = n.attrs.language === "mermaid";
        dom.classList.toggle("is-diagram", isMermaid);
        if (isMermaid && n.textContent !== drawn) { clearTimeout(timer); timer = window.setTimeout(() => { drawn = n.textContent; bus.emit("mermaid", { code: n.textContent, out }); }, drawn ? 400 : 0); }
        if (!isMermaid) { out.textContent = ""; drawn = ""; }
      };
      paint(node);
      lang.addEventListener("change", () => update(editor, getPos, { language: lang.value.trim() || null }));
      copy.addEventListener("click", async () => { await navigator.clipboard.writeText(node.textContent); copy.textContent = "Copied"; setTimeout(() => (copy.textContent = "Copy"), 1200); });
      return { dom, contentDOM, update: (n) => { if (n.type.name !== "codeBlock") return false; node = n; paint(n); return true; }, stopEvent: (e) => bar.contains(e.target as HTMLElement) || out.contains(e.target as HTMLElement), ignoreMutation: (m) => !contentDOM.contains(m.target) };
    };
  },
}).configure({ lowlight, defaultLanguage: null, enableTabIndentation: true });

/* ---------- the set ---------- */

export const extensions = [
  StarterKit.configure({
    codeBlock: false, trailingNode: false, heading: { levels: [1, 2, 3, 4, 5, 6] }, listItem: false, code: false,
    link: { openOnClick: false, autolink: true, defaultProtocol: "https", protocols: ["file", "zotero", "obsidian", { scheme: "assets", optionalSlashes: true }], isAllowedUri: (url) => !!safeHref(url), HTMLAttributes: { target: null, rel: "noreferrer noopener" } },
    dropcursor: { width: 3, class: "dropline" }, undoRedo: { depth: 300 },
  }),
  BlockAttrs,
  // SiYuan lets code be bold, linked and so on, and lets list items start with any block.
  Code.extend({ excludes: "" }),
  ListItem.extend({ content: "block+" }),
  TaskItem.extend({ content: "block+" }).configure({ nested: true }),
  TaskList, Highlight.extend({ priority: 50 }), Subscript.extend({ priority: 40 }), Superscript.extend({ priority: 30 }), Kbd, Memo, TextStyle,
  MathInline, BlockRef, Tag, Image,
  MathBlock, Callout, Toggle, SuperBlock, HtmlBlock, Media, QueryEmbed, CodeBlock,
  Table.configure({ resizable: true, cellMinWidth: 60 }), TableRow, TableCell, TableHeader,
];
