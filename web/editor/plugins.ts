// Editor behaviour that isn't tied to one kind of block.
import { Extension, type Editor } from "@tiptap/core";
import { Fragment, Slice, type Node } from "@tiptap/pm/model";
import { NodeSelection, Plugin, PluginKey, TextSelection } from "@tiptap/pm/state";
import { Decoration, DecorationSet } from "@tiptap/pm/view";
import { newId } from "../../shared/ids";
import { looksLikeMarkdown, mdToDoc } from "../../shared/md";
import { ID_TYPES } from "../../shared/pm";
import { bus } from "../bus";
import { api, attempt, openId, toast } from "../store";
import { safeHref, localSrc } from "./schema";

const HAS_ID = new Set(ID_TYPES);

/** Every block keeps a unique id. When a block is split, the text keeps the id and the empty half gets a new one. */
export const UniqueIds = Extension.create({
  name: "uniqueIds",
  addProseMirrorPlugins() {
    return [new Plugin({
      key: new PluginKey("uniqueIds"),
      appendTransaction(trs, _old, state) {
        if (!trs.some((t) => t.docChanged)) return null;
        const seen = new Map<string, { pos: number; empty: boolean }>();
        const renew: number[] = [];
        state.doc.descendants((n, pos) => {
          if (n.isTextblock && !HAS_ID.has(n.type.name)) return false;
          if (!HAS_ID.has(n.type.name)) return true;
          const id = n.attrs.id as string | null, was = id ? seen.get(id) : undefined;
          if (!id) renew.push(pos);
          else if (was) {
            if (was.empty && n.content.size) { renew.push(was.pos); seen.set(id, { pos, empty: false }); } else renew.push(pos);
          } else seen.set(id, { pos, empty: !n.content.size });
          return !n.isTextblock;
        });
        if (!renew.length) return null;
        const tr = state.tr;
        for (const pos of renew) { const n = tr.doc.nodeAt(pos)!; tr.setNodeMarkup(pos, undefined, { ...n.attrs, id: newId() }, n.marks); }
        return tr.setMeta("addToHistory", false);
      },
    })];
  },
});

/** Folding a heading hides everything up to the next heading of the same level. */
export const Folding = Extension.create({
  name: "folding",
  addProseMirrorPlugins() {
    const editor = this.editor;
    return [new Plugin({
      key: new PluginKey("folding"),
      props: {
        decorations(state) {
          const out: Decoration[] = [];
          const scan = (parent: Node, base: number) => {
            let hide = 0;
            parent.forEach((n, off) => {
              const pos = base + off;
              if (n.type.name === "heading") {
                if (hide && n.attrs.level <= hide) hide = 0;
                if (hide) out.push(Decoration.node(pos, pos + n.nodeSize, { class: "fold-hidden" }));
                out.push(Decoration.widget(pos + 1, () => {
                  const b = document.createElement("button");
                  b.type = "button"; b.className = "fold-btn"; b.contentEditable = "false";
                  b.setAttribute("aria-label", n.attrs.folded ? "Expand section" : "Collapse section");
                  b.addEventListener("mousedown", (e) => { e.preventDefault(); const at = editor.view.posAtDOM(b, 0) - 1; const h = editor.state.doc.nodeAt(at); if (h) editor.view.dispatch(editor.state.tr.setNodeMarkup(at, undefined, { ...h.attrs, folded: !h.attrs.folded })); });
                  return b;
                }, { side: -1, key: `fold-${n.attrs.id}-${n.attrs.folded}`, ignoreSelection: true }));
                if (!hide && n.attrs.folded) hide = n.attrs.level;
              } else if (hide) out.push(Decoration.node(pos, pos + n.nodeSize, { class: "fold-hidden" }));
              if (!n.isTextblock && n.childCount) scan(n, pos + 1);
            });
          };
          scan(state.doc, 0);
          return DecorationSet.create(state.doc, out);
        },
      },
    })];
  },
});

export async function uploadFiles(files: File[]) {
  const out: { src: string; file: File }[] = [];
  for (const f of files) {
    const r = await attempt(api<{ src: string }>(`/assets?name=${encodeURIComponent(f.name || "pasted.png")}`, "POST", new Blob([f], { type: f.type })));
    if (r) out.push({ src: r.src, file: f });
  }
  return out;
}
export async function insertFiles(editor: Editor, files: File[], pos?: number) {
  const nodes = (await uploadFiles(files)).map(({ src, file }) => {
    if (file.type.startsWith("image/")) return { type: "image", attrs: { src, alt: file.name.replace(/\.\w+$/, "") } };
    if (/^(video|audio)\//.test(file.type)) return { type: "media", attrs: { kind: file.type.split("/")[0], src } };
    return { type: "text", text: `📎 ${file.name}`, marks: [{ type: "link", attrs: { href: src } }] };
  });
  if (nodes.length) editor.chain().focus().insertContentAt(pos ?? editor.state.selection.to, nodes).run();
}

let wasCut = false;
export const Clipboard = Extension.create({
  name: "clipboard",
  addProseMirrorPlugins() {
    const editor = this.editor;
    // Copies get new ids; a cut block keeps its id so links to it still work after moving it.
    const strip = (f: Fragment): Fragment => {
      const kids: Node[] = [];
      f.forEach((n) => kids.push(n.isText ? n : n.type.create(HAS_ID.has(n.type.name) ? { ...n.attrs, id: null } : n.attrs, strip(n.content), n.marks)));
      return Fragment.from(kids);
    };
    return [new Plugin({
      key: new PluginKey("clipboard"),
      props: {
        handleDOMEvents: { cut: () => { wasCut = true; return false; }, copy: () => { wasCut = false; return false; } },
        transformPasted: (slice, _view, plain) => { if (wasCut && !plain) { wasCut = false; return slice; } return new Slice(strip(slice.content), slice.openStart, slice.openEnd); },
        handlePaste(view, event) {
          const files = [...(event.clipboardData?.files ?? [])];
          if (files.length && !event.clipboardData?.getData("text/html")) { void insertFiles(editor, files); return true; }
          const plain = event.clipboardData?.getData("text/plain") ?? "", html = event.clipboardData?.getData("text/html") ?? "";
          if (view.state.selection.$from.parent.type.spec.code) return false;
          // A block link copied from Mycel or SiYuan.
          const ref = plain.trim().match(/^\(\((\d{14}-[0-9a-z]{7})(?: ["'](.*)["'])?\)\)$/s);
          if (ref) { editor.commands.insertContent({ type: "blockRef", attrs: { id: ref[1], label: ref[2] || "Link", dynamic: true } }); return true; }
          const rich = /<(h[1-6]|ul|ol|table|strong|b|em|pre|img)[\s>]/i.test(html);
          if (plain && !rich && !html.includes("data-pm-slice") && looksLikeMarkdown(plain)) {
            const doc = view.state.schema.nodeFromJSON(mdToDoc(plain)), one = doc.childCount === 1 && doc.firstChild!.isTextblock;
            view.dispatch(view.state.tr.replaceSelection(new Slice(doc.content, one ? 1 : 0, one ? 1 : 0)).scrollIntoView());
            return true;
          }
          return false;
        },
        handleDrop(view, event) {
          const files = [...((event as DragEvent).dataTransfer?.files ?? [])];
          if (!files.length) return false;
          event.preventDefault();
          void insertFiles(editor, files, view.posAtCoords({ left: event.clientX, top: event.clientY })?.pos);
          return true;
        },
        handleClickOn(view, _pos, node, _nodePos, event) {
          if (node.type.name === "blockRef") { if (node.attrs.missing) toast("That note doesn't exist any more"); else void openId(node.attrs.id, event.altKey); return true; }
          if (node.type.name === "tag") { bus.emit("palette", `#${node.attrs.name} `); return true; }
          return false;
        },
        handleClick(view, _pos, event) {
          const a = (event.target as HTMLElement).closest?.("a[href]") as HTMLAnchorElement | null;
          if (!a || (view.editable && !(event.metaKey || event.ctrlKey) && !a.closest(".remote") && !view.state.selection.empty)) return false;
          const href = safeHref(a.getAttribute("href") ?? "");
          if (href) { event.preventDefault(); window.open(localSrc(href), "_blank", "noopener,noreferrer"); }
          return true;
        },
      },
    })];
  },
});

export const Keys = Extension.create({
  name: "keys",
  addKeyboardShortcuts() {
    const move = (dir: -1 | 1) => () => {
      const { state, view } = this.editor, { $from } = state.selection;
      // The nearest block that has siblings to move past.
      let d = $from.depth;
      while (d > 1 && $from.node(d - 1).childCount === 1) d--;
      if (d < 1) return false;
      const parent = $from.node(d - 1), i = $from.index(d - 1), j = i + dir;
      if (j < 0 || j >= parent.childCount || parent.type.name === "tableRow" || parent.type.name === "table") return false;
      const start = $from.before(d), node = $from.node(d), other = parent.child(j), inside = $from.pos - start;
      const tr = state.tr.delete(start, start + node.nodeSize);
      const to = dir < 0 ? start - other.nodeSize : start + other.nodeSize;
      tr.insert(to, node).setSelection(TextSelection.near(tr.doc.resolve(Math.min(tr.doc.content.size, to + inside)))).scrollIntoView();
      view.dispatch(tr);
      return true;
    };
    return {
      "Alt-ArrowUp": move(-1), "Alt-ArrowDown": move(1),
      "Mod-Shift-h": () => this.editor.commands.toggleHighlight(),
      "Mod-Alt-m": () => this.editor.chain().focus().insertContent({ type: "mathInline", attrs: { latex: "" } }).run(),
      // Enter on an empty last line leaves the callout, columns or toggle.
      Enter: () => {
        const { $from, empty } = this.editor.state.selection;
        if (!empty || $from.parent.content.size || $from.depth < 2) return false;
        const wrap = $from.node(-1);
        if (!["callout", "toggle", "superBlock"].includes(wrap.type.name) || $from.index(-1) !== wrap.childCount - 1 || wrap.childCount < 2) return false;
        const { tr } = this.editor.state, after = $from.after(-1), node = $from.parent;
        tr.insert(after, node).delete($from.before(), $from.after());
        tr.setSelection(TextSelection.near(tr.doc.resolve(tr.mapping.slice(1).map(after) + 1)));
        this.editor.view.dispatch(tr.scrollIntoView());
        return true;
      },
    };
  },
});

/* ---------- finding blocks ---------- */

export function posOfBlock(doc: Node, id: string): number | null {
  let at: number | null = null;
  doc.descendants((n, pos) => { if (at === null && n.attrs.id === id && HAS_ID.has(n.type.name)) at = pos; return at === null; });
  return at;
}

export function revealBlock(editor: Editor, id: string) {
  const pos = posOfBlock(editor.state.doc, id);
  if (pos === null) return;
  const dom = editor.view.nodeDOM(pos) as HTMLElement | null;
  dom?.scrollIntoView({ block: "center" });
  dom?.classList.add("flash");
  setTimeout(() => dom?.classList.remove("flash"), 1800);
}

/** The block under a point: list items on their own, otherwise the outermost block. */
export function blockAt(editor: Editor, x: number, y: number): { pos: number; dom: HTMLElement } | null {
  const root = editor.view.dom.getBoundingClientRect();
  let hit = document.elementFromPoint(Math.min(Math.max(x, root.left + 6), root.right - 6), y) as HTMLElement | null;
  if (!hit || !editor.view.dom.contains(hit) || hit === editor.view.dom) return null;
  while (hit) {
    const parent: HTMLElement | null = hit.parentElement;
    if (!parent) return null;
    const layout = parent === editor.view.dom || parent.matches(".super, .callout-body, .toggle-body, blockquote");
    if (layout || hit.matches("li")) break;
    hit = parent;
  }
  if (!hit) return null;
  const { doc } = editor.state;
  let pos: number;
  try { pos = editor.view.posAtDOM(hit, 0); } catch { return null; }
  const $p = doc.resolve(Math.min(pos, doc.content.size));
  if (editor.view.nodeDOM($p.pos) === hit) return { pos: $p.pos, dom: hit };
  for (let d = $p.depth; d > 0; d--) if (editor.view.nodeDOM($p.before(d)) === hit) return { pos: $p.before(d), dom: hit };
  for (const p of [pos - 1, pos]) if (p >= 0 && doc.nodeAt(p) && editor.view.nodeDOM(p) === hit) return { pos: p, dom: hit };
  return null;
}

export function startDrag(editor: Editor, pos: number, e: DragEvent) {
  const { view } = editor;
  const sel = NodeSelection.create(view.state.doc, pos);
  view.dispatch(view.state.tr.setSelection(sel));
  const slice = sel.content();
  const dom = view.nodeDOM(pos) as HTMLElement;
  e.dataTransfer!.clearData();
  e.dataTransfer!.setData("text/plain", dom.innerText ?? "");
  e.dataTransfer!.effectAllowed = "move";
  e.dataTransfer!.setDragImage(dom, 0, 0);
  wasCut = true; // moving, so keep the ids
  (view as any).dragging = { slice, move: true, node: sel };
}
