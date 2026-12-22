// Turns one SiYuan .sy file (a JSON syntax tree) into our note format. Pure: no disk, no database.
import { ID_RE, newId } from "../../shared/ids";
import { ensureIds, para, sortMarks, text, type Mark, type PMNode } from "../../shared/pm";

export type SyNode = { Type?: string; ID?: string; Data?: string; Children?: SyNode[]; Properties?: Record<string, string>; [k: string]: any };
export type Note = { kind: string; detail?: string };
export type Converted = {
  id: string;
  title: string;
  icon: string;
  updated: string;
  ial: Record<string, string>;
  content: PMNode;
  /** Things that came across in a different shape than they had in SiYuan. */
  notes: Note[];
};
export type Ctx = { av?: (id: string) => any | null };

const ENT: Record<string, string> = { lt: "<", gt: ">", amp: "&", quot: '"', apos: "'", nbsp: "\u00a0" };
export const unescapeHtml = (s: string) =>
  s.replace(/&(?:#(\d+)|#x([0-9a-f]+)|(lt|gt|amp|quot|apos|nbsp));/gi, (m, d, h, n) => {
    if (n) return ENT[n.toLowerCase()] ?? m;
    const code = d ? Number(d) : parseInt(h, 16);
    return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : m;
  });
// SiYuan pads inline elements with zero-width spaces as cursor anchors. They aren't content.
const clean = (s = "") => s.replace(/\u200b|\ufeff/g, "");
const fromB64 = (s = "") => { try { return new TextDecoder().decode(Uint8Array.from(atob(s), (c) => c.charCodeAt(0))); } catch { return ""; } };

const TEXT_MARKS: Record<string, string> = {
  strong: "bold", em: "italic", s: "strike", u: "underline", mark: "highlight", code: "code", kbd: "kbd", sup: "superscript", sub: "subscript",
};
const LEGACY_WRAP: Record<string, string> = {
  NodeStrong: "bold", NodeEmphasis: "italic", NodeStrikethrough: "strike", NodeUnderline: "underline", NodeMark: "highlight",
  NodeSup: "superscript", NodeSub: "subscript", NodeKbd: "kbd",
};
// Syntax bookkeeping with no content of its own.
const SILENT = /Marker$|^Node(KramdownSpanIAL|KramdownBlockIAL|Bang|Open\w+|Close\w+|Less|Greater|LinkSpace|LinkRefDef\w*)$/;

export function iconOf(raw = ""): string {
  if (!raw) return "";
  if (/^[0-9a-f]{2,6}(-[0-9a-f]{2,6})*$/i.test(raw)) {
    try { return String.fromCodePoint(...raw.split("-").map((h) => parseInt(h, 16))); } catch { return ""; }
  }
  if (/^api\/icon/.test(raw)) return "";
  return /\.(png|jpe?g|gif|webp|svg)$/i.test(raw) ? `emojis/${raw.replace(/^\/?(emojis\/)?/, "")}` : "";
}

export function convertDoc(root: SyNode, ctx: Ctx = {}): Converted {
  const notes: Note[] = [];
  const props = root.Properties ?? {};
  const note = (kind: string, detail?: string) => notes.push({ kind, detail });

  const find = (n: SyNode, type: string) => n.Children?.find((c) => c.Type === type);

  function attrs(n: SyNode, extra: Record<string, any> = {}): Record<string, any> {
    const { id, updated, fold, ...rest } = n.Properties ?? {};
    const a: Record<string, any> = { id: n.ID || id || newId(), ...extra };
    const ial: Record<string, string> = {};
    for (const [k, v] of Object.entries(rest)) if (v !== "" && !/^(colgroup|refcount)$/.test(k)) ial[k] = unescapeHtml(String(v));
    if (updated) ial.updated = updated;
    if (Object.keys(ial).length) a.ial = ial;
    if (fold === "1") a.folded = true;
    return a;
  }

  /* ---------- inline ---------- */

  function pushText(out: PMNode[], s: string, marks: Mark[]) {
    s = clean(s);
    // A line break inside a SiYuan paragraph is shown as one, so keep it.
    s.split("\n").forEach((line, i) => {
      if (i) out.push({ type: "hardBreak" });
      if (!line) return;
      const last = out[out.length - 1];
      const m = sortMarks(marks);
      if (last?.type === "text" && JSON.stringify(last.marks ?? []) === JSON.stringify(m)) last.text += line;
      else out.push(text(line, m));
    });
  }
  const atom = (type: string, a: Record<string, any>, marks: Mark[]): PMNode =>
    marks.length ? { type, attrs: a, marks: sortMarks(marks) } : { type, attrs: a };

  function ref(id: string, label: string, dynamic: boolean, marks: Mark[]): PMNode {
    return atom("blockRef", { id, label: clean(label) || id, dynamic }, marks);
  }

  function link(href: string, title?: string): Mark {
    return { type: "link", attrs: { href: unescapeHtml(href), ...(title ? { title } : {}) } };
  }

  function textMark(n: SyNode, out: PMNode[], outer: Mark[]) {
    const types = (n.TextMarkType ?? "").split(" ").filter(Boolean);
    const body = unescapeHtml(n.TextMarkTextContent ?? "");
    const marks: Mark[] = [...outer];
    for (const t of types) {
      if (TEXT_MARKS[t]) marks.push({ type: TEXT_MARKS[t]! });
      else if (t === "inline-memo") marks.push({ type: "memo", attrs: { text: unescapeHtml(n.TextMarkInlineMemoContent ?? "") } });
      else if (!["a", "block-ref", "inline-math", "tag", "text", "file-annotation-ref", "virtual-block-ref", "search-mark"].includes(t)) note("Unknown text style", t);
    }
    const style = n.Properties?.style;
    if (style) marks.push({ type: "textStyle", attrs: { style: unescapeHtml(style) } });

    if (types.includes("inline-math")) out.push(atom("mathInline", { latex: unescapeHtml(n.TextMarkInlineMathContent ?? "") }, marks));
    else if (types.includes("block-ref")) out.push(ref(n.TextMarkBlockRefID ?? "", body, n.TextMarkBlockRefSubtype === "d", marks));
    else if (types.includes("tag")) { const name = clean(body).trim(); if (name) out.push(atom("tag", { name }, marks)); }
    else if (types.includes("file-annotation-ref")) {
      const file = String(n.TextMarkFileAnnotationRefID ?? "").replace(/\/[^/]*$/, "");
      note("PDF annotation link now opens the PDF, not the highlighted spot");
      pushText(out, body, [...marks, link(file)]);
    } else if (types.includes("a")) {
      const href = n.TextMarkAHref ?? "";
      const block = href.match(/^siyuan:\/\/blocks\/(\d{14}-[0-9a-z]{7})/);
      if (block) out.push(ref(block[1]!, body, false, marks));
      else pushText(out, body, [...marks, link(href, n.TextMarkATitle)]);
    } else pushText(out, body, marks);
  }

  function inline(nodes: SyNode[] = [], marks: Mark[] = [], out: PMNode[] = []): PMNode[] {
    for (const n of nodes) {
      const t = n.Type ?? "";
      if (t === "NodeText") pushText(out, n.Data ?? "", marks);
      else if (t === "NodeTextMark") textMark(n, out, marks);
      else if (t === "NodeBr" || t === "NodeHardBreak" || t === "NodeSoftBreak") out.push({ type: "hardBreak" });
      else if (t === "NodeImage") {
        const src = find(n, "NodeLinkDest")?.Data ?? "";
        const width = n.Properties?.style?.match(/width:\s*([\d.]+)(px|%)/);
        out.push(atom("image", {
          src: unescapeHtml(src),
          alt: clean(find(n, "NodeLinkText")?.Data),
          title: find(n, "NodeLinkTitle")?.Data ?? null,
          width: width ? width[1]! + (width[2] === "%" ? "%" : "") : null,
        }, marks.filter((m) => m.type === "link")));
      } else if (t === "NodeBackslash") inline(n.Children, marks, out);
      else if (LEGACY_WRAP[t]) inline(n.Children, [...marks, { type: LEGACY_WRAP[t]! }], out);
      else if (t === "NodeCodeSpan") pushText(out, unescapeHtml(find(n, "NodeCodeSpanContent")?.Data ?? ""), [...marks, { type: "code" }]);
      else if (t === "NodeInlineMath") out.push(atom("mathInline", { latex: unescapeHtml(find(n, "NodeInlineMathContent")?.Data ?? "") }, marks));
      else if (t === "NodeTag") { const name = clean((n.Children ?? []).map((c) => c.Data ?? "").join("")).replace(/^#|#$/g, "").trim(); if (name) out.push(atom("tag", { name }, marks)); }
      else if (t === "NodeLink") pushText(out, find(n, "NodeLinkText")?.Data ?? "", [...marks, link(find(n, "NodeLinkDest")?.Data ?? "")]);
      else if (t === "NodeBlockRef") {
        const id = find(n, "NodeBlockRefID")?.Data ?? "";
        const dyn = find(n, "NodeBlockRefDynamicText")?.Data;
        out.push(ref(id, dyn ?? find(n, "NodeBlockRefText")?.Data ?? "", !!dyn || !find(n, "NodeBlockRefText"), marks));
      } else if (t === "NodeEmoji") inline(n.Children, marks, out);
      else if (t === "NodeEmojiUnicode") pushText(out, n.Data ?? "", marks);
      else if (t === "NodeEmojiImg") pushText(out, n.Data?.match(/alt="([^"]*)"/)?.[1] ?? "", marks);
      else if (t === "NodeEmojiAlias" || SILENT.test(t)) continue;
      else if (t === "NodeInlineHTML" || t === "NodeHTMLEntity") pushText(out, t === "NodeHTMLEntity" ? unescapeHtml(n.Data ?? "") : n.Data ?? "", marks);
      else {
        note("Unknown inline element kept as text", t);
        if (n.Children) inline(n.Children, marks, out); else if (n.Data) pushText(out, n.Data, marks);
      }
    }
    return out;
  }

  /* ---------- blocks ---------- */

  const filled = (c: PMNode[]) => (c.length ? c : [para()]);
  const blocks = (nodes: SyNode[] = []): PMNode[] => nodes.flatMap(block);

  function list(n: SyNode): PMNode {
    const typ = n.ListData?.Typ ?? 0;
    const items = (n.Children ?? []).filter((c) => /ListItem$|MindmapItem$/.test(c.Type ?? ""));
    const type = typ === 3 ? "taskList" : typ === 1 ? "orderedList" : "bulletList";
    const start = items[0]?.ListData?.Num ?? items[0]?.ListData?.Start ?? 1;
    return {
      type,
      attrs: attrs(n, type === "orderedList" ? { start: start > 0 ? start : 1 } : {}),
      content: (items.length ? items : [{ Type: "NodeListItem" } as SyNode]).map((li) => {
        const mark = find(li, "NodeTaskListItemMarker");
        const kids = filled(blocks((li.Children ?? []).filter((c) => c !== mark)));
        return typ === 3
          ? { type: "taskItem", attrs: attrs(li, { checked: !!mark?.TaskListItemChecked }), content: kids }
          : { type: "listItem", attrs: attrs(li), content: kids };
      }),
    };
  }

  function table(n: SyNode): PMNode[] {
    const widths = (n.Properties?.colgroup ?? "").split("|").map((w) => { const m = w.match(/(\d+)(?:\.\d+)?px/); return m ? Number(m[1]) : null; });
    const rows: SyNode[] = [];
    for (const c of n.Children ?? []) {
      if (c.Type === "NodeTableRow") rows.push(c);
      else if (c.Type === "NodeTableHead" || c.Type === "NodeTableBody") rows.push(...(c.Children ?? []).filter((r) => r.Type === "NodeTableRow"));
    }
    const headRows = new Set((n.Children ?? []).filter((c) => c.Type === "NodeTableHead").flatMap((c) => c.Children ?? []));
    if (!rows.length) return [];
    return [{
      type: "table",
      attrs: attrs(n),
      content: rows.map((r) => ({
        type: "tableRow",
        content: (r.Children ?? []).filter((c) => c.Type === "NodeTableCell")
          // Cells swallowed by a merge are kept in the file but hidden.
          .map((c, col) => ({ c, col })).filter(({ c }) => !/fn__none/.test(c.Properties?.class ?? ""))
          .map(({ c, col }) => {
            const span = Math.max(1, Number(c.Properties?.colspan ?? 1) || 1);
            const align = [null, "left", "center", "right"][c.TableCellAlign || n.TableAligns?.[col] || 0];
            const w = widths.slice(col, col + span);
            const p = para(...inline(c.Children));
            if (align) p.attrs!.ial = { style: `text-align: ${align};` };
            return {
              type: headRows.has(r) ? "tableHeader" : "tableCell",
              attrs: { colspan: span, rowspan: Math.max(1, Number(c.Properties?.rowspan ?? 1) || 1), colwidth: w.length === span && w.every(Boolean) ? w : null },
              content: [p],
            };
          }),
      })).map((r) => (r.content.length ? r : { ...r, content: [{ type: "tableCell", attrs: { colspan: 1, rowspan: 1, colwidth: null }, content: [para()] }] })),
    }];
  }

  function media(n: SyNode, kind: string): PMNode[] {
    const tag = n.Data ?? "";
    const src = unescapeHtml(tag.match(/\ssrc="([^"]*)"/)?.[1] ?? "");
    const h = tag.match(/height:\s*(\d+)px/)?.[1], w = tag.match(/width:\s*(\d+)px/)?.[1];
    return [{ type: "media", attrs: attrs(n, { kind, src: src.startsWith("//") ? `https:${src}` : src, width: w ? Number(w) : null, height: h ? Number(h) : null }) }];
  }

  function block(n: SyNode): PMNode[] {
    const t = n.Type ?? "";
    switch (t) {
      case "NodeParagraph": return [{ type: "paragraph", attrs: attrs(n), content: inline(n.Children) }];
      case "NodeHeading": return [{ type: "heading", attrs: attrs(n, { level: Math.min(6, Math.max(1, n.HeadingLevel ?? 1)) }), content: inline(n.Children) }];
      case "NodeList": return [list(n)];
      case "NodeMindmap": note("Mind map block became a nested list"); return [list(n)];
      case "NodeListItem": case "NodeMindmapItem": return [list({ Type: "NodeList", ListData: n.ListData, Children: [n] })];
      case "NodeBlockquote": return [{ type: "blockquote", attrs: attrs(n), content: filled(blocks(n.Children)) }];
      case "NodeCallout": return [{
        type: "callout",
        attrs: attrs(n, { kind: String(n.CalloutType ?? "NOTE").toLowerCase(), title: n.CalloutTitle ?? "", icon: iconOf(n.CalloutIcon) || n.CalloutIcon || "" }),
        content: filled(blocks(n.Children)),
      }];
      case "NodeSuperBlock": return [{
        type: "superBlock", attrs: attrs(n, { layout: find(n, "NodeSuperBlockLayoutMarker")?.Data === "col" ? "col" : "row" }), content: filled(blocks(n.Children)),
      }];
      case "NodeTabs": note("Tabs became collapsible sections"); return blocks(n.Children);
      case "NodeTabItem": return [{
        type: "toggle", attrs: attrs(n), content: [para(text(n.TabItemTitle || "Tab", [{ type: "bold" }])), ...blocks(n.Children)],
      }];
      case "NodeCodeBlock": {
        const info = find(n, "NodeCodeBlockFenceInfoMarker")?.CodeBlockInfo ?? n.CodeBlockInfo;
        const body = clean(find(n, "NodeCodeBlockCode")?.Data).replace(/\n$/, "");
        return [{ type: "codeBlock", attrs: attrs(n, { language: fromB64(info).trim() || null }), content: body ? [{ type: "text", text: body }] : [] }];
      }
      case "NodeMathBlock": return [{ type: "mathBlock", attrs: attrs(n, { latex: unescapeHtml(find(n, "NodeMathBlockContent")?.Data ?? "") }) }];
      case "NodeTable": return table(n);
      case "NodeThematicBreak": return [{ type: "horizontalRule", attrs: attrs(n) }];
      case "NodeHTMLBlock": return [{ type: "htmlBlock", attrs: attrs(n, { html: clean(n.Data).replace(/^<div>\n?([\s\S]*?)\n?<\/div>$/, "$1") }) }];
      case "NodeIFrame": return media(n, "iframe");
      case "NodeVideo": return media(n, "video");
      case "NodeAudio": return media(n, "audio");
      case "NodeWidget": note("Widget kept as an embedded frame; it may need SiYuan to work"); return media(n, "iframe");
      case "NodeBlockQueryEmbed": return [{ type: "queryEmbed", attrs: attrs(n, { sql: unescapeHtml(find(n, "NodeBlockQueryEmbedScript")?.Data ?? "").trim() }) }];
      case "NodeAttributeView": return database(n);
      case "NodeYamlFrontMatter": return [{ type: "codeBlock", attrs: attrs(n, { language: "yaml" }), content: [{ type: "text", text: find(n, "NodeYamlFrontMatterContent")?.Data || "---" }] }];
    }
    if (SILENT.test(t)) return [];
    // A stray inline node at block level.
    if (/^Node(Text|TextMark|Br|Image|Link)$/.test(t)) { const c = inline([n]); return c.length ? [para(...c)] : []; }
    note("Unknown block kept as its text", t);
    const kids = blocks(n.Children);
    return kids.length ? kids : n.Data ? [para(text(clean(n.Data)))] : [];
  }

  /* ---------- databases ---------- */

  function database(n: SyNode): PMNode[] {
    const av = ctx.av?.(n.AttributeViewID);
    if (!av) {
      note("Database not found in the export", n.AttributeViewID);
      return [{ type: "paragraph", attrs: attrs(n), content: [text("[SiYuan database missing from the export]")] }];
    }
    note("Database became a plain table", av.name || undefined);
    const keyValues: any[] = av.keyValues ?? [];
    const byKey = new Map(keyValues.map((kv) => [kv.key.id, kv]));
    const viewId = n.Properties?.["custom-sy-av-view"] || av.viewID;
    const view = (av.views ?? []).find((v: any) => v.id === viewId) ?? av.views?.[0];
    const layout = view?.table ?? view?.gallery ?? view?.kanban ?? {};
    const order: any[] = (layout.columns ?? layout.fields ?? layout.cardFields ?? []).filter((c: any) => byKey.has(c.id));
    const keys = [...order.map((c) => byKey.get(c.id)), ...keyValues.filter((kv) => !order.some((c) => c.id === kv.key.id))]
      .filter((kv) => kv.key.type !== "lineNumber");
    const primary = keyValues.find((kv) => kv.key.type === "block") ?? keyValues[0];
    const known: string[] = (primary?.values ?? []).map((v: any) => v.blockID);
    const listed: string[] = view?.itemIds ?? layout.rowIds ?? layout.cardIds ?? [];
    const rows = [...listed.filter((r) => known.includes(r)), ...known.filter((r) => !listed.includes(r))];
    const primaryOf = new Map<string, any>((primary?.values ?? []).map((v: any) => [v.blockID, v]));

    const relatedName = (avId: string, blockId: string): PMNode => {
      const other = avId === av.id ? av : ctx.av?.(avId);
      const v = other?.keyValues?.find((kv: any) => kv.key.type === "block")?.values?.find((x: any) => x.blockID === blockId);
      const label = v?.block?.content || "";
      return v && !v.isDetached && ID_RE.test(v.block?.id ?? "") && label ? ref(v.block.id, label, true, []) : text(label || "?");
    };
    const when = (ms: number, time: boolean) => { const d = new Date(ms); const p = (x: number) => String(x).padStart(2, "0"); return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}${time ? ` ${p(d.getHours())}:${p(d.getMinutes())}` : ""}`; };

    function cell(key: any, v: any, row: string): PMNode[] {
      const out: PMNode[] = [];
      switch (key.type) {
        case "block": {
          const label = clean(v?.block?.content ?? "");
          if (label) out.push(!v.isDetached && ID_RE.test(v.block?.id ?? "") ? ref(v.block.id, label, true, []) : text(label));
          break;
        }
        case "number": if (v?.number?.isNotEmpty) pushText(out, v.number.formattedContent || String(v.number.content), []); break;
        case "date": if (v?.date?.isNotEmpty) pushText(out, when(v.date.content, !v.date.isNotTime) + (v.date.hasEndDate && v.date.isNotEmpty2 ? ` → ${when(v.date.content2, !v.date.isNotTime)}` : ""), []); break;
        case "select": case "mSelect": pushText(out, (v?.mSelect ?? []).map((s: any) => s.content).join(", "), []); break;
        case "checkbox": pushText(out, v?.checkbox?.checked ? "✅" : "☐", []); break;
        case "url": if (v?.url?.content) pushText(out, v.url.content, [link(v.url.content)]); break;
        case "mAsset": for (const a of v?.mAsset ?? []) {
          if (out.length) pushText(out, " ", []);
          if (a.type === "image") out.push({ type: "image", attrs: { src: a.content, alt: a.name ?? "", title: null, width: null } });
          else pushText(out, a.name || a.content, [link(a.content)]);
        } break;
        case "relation": (v?.relation?.blockIDs ?? []).forEach((id: string, i: number) => { if (i) pushText(out, ", ", []); out.push(relatedName(key.relation?.avID, id)); }); break;
        case "created": case "updated": {
          const p = primaryOf.get(row); const ms = key.type === "created" ? p?.createdAt : p?.updatedAt;
          if (ms) pushText(out, when(ms, true), []);
          break;
        }
        case "template": case "rollup": break;
        default: pushText(out, String(v?.[key.type]?.content ?? ""), []);
      }
      return out;
    }
    for (const kv of keys) if (kv.key.type === "template" || kv.key.type === "rollup") note("Computed database column left blank", `${av.name || "Untitled"} → ${kv.key.name}`);

    const td = (type: string, content: PMNode[]) => ({ type, attrs: { colspan: 1, rowspan: 1, colwidth: null }, content: [para(...content)] });
    const tableNode: PMNode = {
      type: "table",
      attrs: attrs(n),
      content: [
        { type: "tableRow", content: keys.map((kv) => td("tableHeader", kv.key.name ? [text(kv.key.name)] : [])) },
        ...rows.map((row) => ({ type: "tableRow", content: keys.map((kv) => td("tableCell", cell(kv.key, (kv.values ?? []).find((v: any) => v.blockID === row), row))) })),
      ],
    };
    const title = para(text(av.name || "Database", [{ type: "bold" }]));
    title.attrs!.ial = { "custom-av-title": "1" };
    return keys.length ? [...(av.name ? [title] : []), tableNode] : [para(text(av.name || "Empty database"))];
  }

  const content = ensureIds({ type: "doc", content: filled(blocks(root.Children)) });
  const { id: _i, title: _t, icon: _c, updated: _u, type: _y, ...ial } = props;
  return {
    id: root.ID ?? props.id ?? newId(),
    title: unescapeHtml(props.title ?? "Untitled"),
    icon: iconOf(props.icon),
    updated: props.updated ?? "",
    ial: Object.fromEntries(Object.entries(ial).map(([k, v]) => [k, unescapeHtml(String(v))])),
    content,
    notes,
  };
}

/** Every piece of text in a .sy tree, read without the converter, so an import can be checked against it. */
export function sourceText(root: SyNode): string {
  let out = "";
  (function go(n: SyNode) {
    const t = n.Type ?? "";
    if (t === "NodeText" || t === "NodeCodeSpanContent" || t === "NodeInlineMathContent" || t === "NodeLinkText") out += n.Data ?? "";
    else if (t === "NodeCodeBlockCode") out += n.Data ?? "";
    else if (t === "NodeMathBlockContent") out += unescapeHtml(n.Data ?? "");
    else if (t === "NodeTextMark") out += unescapeHtml((n.TextMarkInlineMathContent ?? "") + (n.TextMarkTextContent ?? ""));
    else if (t === "NodeCallout") out += n.CalloutTitle ?? "";
    else if (t === "NodeTabItem") out += n.TabItemTitle ?? "";
    for (const c of n.Children ?? []) go(c);
  })(root);
  return normalise(out);
}
/** The same text from a converted note. Databases, embeds and media are reported separately. */
export function convertedText(doc: PMNode, avBlocks: Set<string>): string {
  let out = "";
  (function go(n: PMNode) {
    if (n.type === "table" && avBlocks.has(n.attrs?.id)) return;
    if (n.attrs?.ial?.["custom-av-title"]) return;
    if (n.type === "text") out += n.text ?? "";
    else if (n.type === "mathInline" || n.type === "mathBlock") out += n.attrs?.latex ?? "";
    else if (n.type === "blockRef") out += n.attrs?.label ?? "";
    else if (n.type === "tag") out += n.attrs?.name ?? "";
    else if (n.type === "image") out += n.attrs?.alt ?? "";
    else if (n.type === "callout") out += n.attrs?.title ?? "";
    n.content?.forEach(go);
  })(doc);
  return normalise(out);
}
const normalise = (s: string) => s.replace(/[\s\u200b\ufeff]+/g, "");
