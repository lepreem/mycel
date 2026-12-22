// The note format: ProseMirror JSON. Everything here runs on both the server and the client.
import { newId } from "./ids";

export type Mark = { type: string; attrs?: Record<string, any> };
export type PMNode = {
  type: string;
  attrs?: Record<string, any>;
  content?: PMNode[];
  text?: string;
  marks?: Mark[];
};

/** Block types that carry an id. Table rows and cells don't. */
export const ID_TYPES = [
  "paragraph", "heading", "bulletList", "orderedList", "taskList", "listItem", "taskItem", "blockquote",
  "codeBlock", "horizontalRule", "table", "mathBlock", "callout", "superBlock", "toggle", "htmlBlock",
  "media", "queryEmbed",
];
const ID_SET = new Set(ID_TYPES);

/** Marks are stored in schema order; test/import.test.ts checks this list against the real schema. */
export const MARK_ORDER = [
  "link", "bold", "italic", "strike", "underline", "code", "textStyle", "highlight", "subscript", "superscript", "kbd", "memo",
];
export const sortMarks = (m: Mark[]) =>
  [...m].sort((a, b) => MARK_ORDER.indexOf(a.type) - MARK_ORDER.indexOf(b.type));

export const text = (t: string, marks?: Mark[]): PMNode =>
  marks?.length ? { type: "text", text: t, marks: sortMarks(marks) } : { type: "text", text: t };
export const para = (...content: PMNode[]): PMNode => ({ type: "paragraph", attrs: { id: newId() }, content });
export const emptyDoc = (): PMNode => ({ type: "doc", content: [para()] });

export function walk(n: PMNode, fn: (n: PMNode, parent: PMNode | null) => void, parent: PMNode | null = null) {
  fn(n, parent);
  if (n.content) for (const c of n.content) walk(c, fn, n);
}

/** Gives every block an id and replaces duplicates within the document. Mutates. */
export function ensureIds(doc: PMNode): PMNode {
  const seen = new Set<string>();
  walk(doc, (n) => {
    if (!ID_SET.has(n.type)) return;
    n.attrs ??= {};
    if (!n.attrs.id || seen.has(n.attrs.id)) n.attrs.id = newId();
    seen.add(n.attrs.id);
  });
  return doc;
}

const INLINE = new Set(["text", "hardBreak", "blockRef", "mathInline", "tag", "image"]);

export function inlineText(n: PMNode): string {
  switch (n.type) {
    case "text": return n.text ?? "";
    case "hardBreak": return "\n";
    case "blockRef": return n.attrs?.label ?? "";
    case "mathInline": return n.attrs?.latex ?? "";
    case "tag": return `#${n.attrs?.name}#`;
    case "image": return n.attrs?.alt ?? "";
    default: return "";
  }
}

export function plainText(n: PMNode): string {
  switch (n.type) {
    case "mathBlock": return n.attrs?.latex ?? "";
    case "htmlBlock": return String(n.attrs?.html ?? "").replace(/<[^>]*>/g, " ");
    case "queryEmbed": return n.attrs?.sql ?? "";
    case "media": return n.attrs?.src ?? "";
    case "tableRow": return (n.content ?? []).map(plainText).join(" | ");
  }
  if (!n.content) return inlineText(n);
  const inline = n.content.some((c) => INLINE.has(c.type));
  const own = n.type === "callout" && n.attrs?.title ? n.attrs.title + "\n" : "";
  return own + n.content.map(plainText).join(inline ? "" : "\n");
}

/* ---------- Markdown ---------- */

export type MdOptions = {
  /** How to write a reference to another note or block. */
  ref: (id: string, label: string) => string;
  asset?: (src: string) => string;
};
const kramdown: MdOptions = { ref: (id, label) => `((${id} "${label.replace(/"/g, "'")}"))` };

const WRAP: Record<string, [string, string]> = {
  bold: ["**", "**"], italic: ["*", "*"], strike: ["~~", "~~"], highlight: ["==", "=="], underline: ["<u>", "</u>"],
  subscript: ["<sub>", "</sub>"], superscript: ["<sup>", "</sup>"], kbd: ["<kbd>", "</kbd>"],
};
const dest = (u: string) => (/[\s()]/.test(u) ? `<${u}>` : u);

function mdInline(nodes: PMNode[] = [], o: MdOptions): string {
  const asset = o.asset ?? ((s: string) => s);
  let out = "";
  for (const n of nodes) {
    let s: string;
    if (n.type === "text") s = n.text ?? "";
    else if (n.type === "hardBreak") s = "  \n";
    else if (n.type === "mathInline") s = `$${n.attrs?.latex ?? ""}$`;
    else if (n.type === "tag") s = `#${n.attrs?.name}${/\s/.test(n.attrs?.name ?? "") ? "#" : ""}`;
    else if (n.type === "blockRef") s = o.ref(n.attrs?.id, n.attrs?.label ?? "");
    else if (n.type === "image") s = `![${n.attrs?.alt ?? ""}](${dest(asset(n.attrs?.src ?? ""))})`;
    else s = inlineText(n);
    const marks = n.marks ?? [];
    const code = marks.some((m) => m.type === "code");
    if (n.type === "text" && !code) s = s.replace(/([\\`*])/g, "\\$1");
    if (code) s = s.includes("`") ? "`` " + s + " ``" : "`" + s + "`";
    // Emphasis can't start or end with a space in Markdown, so keep the spaces outside.
    const [, lead, core, trail] = s.match(/^(\s*)([\s\S]*?)(\s*)$/)!;
    let c = core!;
    if (c) {
      for (const m of [...marks].reverse()) {
        const w = WRAP[m.type];
        if (w) c = w[0] + c + w[1];
        else if (m.type === "memo" && m.attrs?.text) c += ` (${m.attrs.text})`;
        else if (m.type === "link") c = `[${c}](${dest(asset(m.attrs?.href ?? ""))})`;
      }
    }
    out += lead + c + trail;
  }
  return out;
}

const quote = (s: string) => s.split("\n").map((l) => `> ${l}`.trimEnd()).join("\n");

export function toMarkdown(n: PMNode, o: MdOptions = kramdown): string {
  const asset = o.asset ?? ((s: string) => s);
  const kids = () => (n.content ?? []).map((c) => toMarkdown(c, o)).join("\n\n");
  const a = n.attrs ?? {};
  switch (n.type) {
    case "doc": case "superBlock": case "toggle": return kids();
    case "paragraph": return mdInline(n.content, o);
    case "heading": return "#".repeat(a.level ?? 1) + " " + mdInline(n.content, o).replace(/\s*\n/g, " ");
    case "blockquote": return quote(kids());
    case "callout": return quote(`[!${String(a.kind ?? "note").toUpperCase()}] ${a.title ?? ""}`.trim() + "\n" + kids());
    case "codeBlock": {
      const body = (n.content ?? []).map((c) => c.text ?? "").join("");
      const fence = body.includes("```") ? "````" : "```";
      return `${fence}${a.language ?? ""}\n${body}\n${fence}`;
    }
    case "mathBlock": return `$$\n${a.latex ?? ""}\n$$`;
    case "horizontalRule": return "---";
    case "htmlBlock": return a.html ?? "";
    case "media": {
      const src = asset(a.src ?? "").replace(/"/g, "&quot;");
      return a.kind === "iframe" ? `<iframe src="${src}"></iframe>` : `<${a.kind} controls src="${src}"></${a.kind}>`;
    }
    case "queryEmbed": return `{{ ${a.sql ?? ""} }}`;
    case "bulletList": case "orderedList": case "taskList": {
      let i = a.start ?? 1;
      return (n.content ?? []).map((li) => mdItem(li, n.type === "orderedList" ? `${i++}. ` : "- ", o)).join("\n");
    }
    case "listItem": case "taskItem": return mdItem(n, "- ", o);
    case "table": {
      const rows = (n.content ?? []).map((r) => (r.content ?? []).flatMap((c) => {
        const cell = (c.content ?? []).map((b) => toMarkdown(b, o)).join("<br>").replace(/\s*\n/g, "<br>").replace(/\|/g, "\\|");
        return [cell, ...Array(Math.max(0, (c.attrs?.colspan ?? 1) - 1)).fill("")] as string[];
      }));
      const w = Math.max(1, ...rows.map((r) => r.length));
      const line = (r: string[]) => `| ${Array.from({ length: w }, (_, i) => r[i] ?? "").join(" | ")} |`;
      return [line(rows[0] ?? []), `|${" --- |".repeat(w)}`, ...rows.slice(1).map(line)].join("\n");
    }
    default: return n.content ? kids() : mdInline([n], o);
  }
}

function mdItem(li: PMNode, bullet: string, o: MdOptions): string {
  const box = li.type === "taskItem" ? (li.attrs?.checked ? "[x] " : "[ ] ") : "";
  const body = (li.content ?? [])
    .map((c, i) => (i === 0 ? "" : /List$/.test(c.type) ? "\n" : "\n\n") + toMarkdown(c, o))
    .join("");
  const pad = " ".repeat(bullet.length);
  return bullet + box + body.split("\n").map((l, i) => (i && l ? pad + l : l)).join("\n");
}
