// The things that float over the editor: slash menu, link picker, formula editor, block menu.
import { Extension, type Editor, type Range } from "@tiptap/core";
import { PluginKey, Selection, TextSelection } from "@tiptap/pm/state";
import { Suggestion } from "@tiptap/suggestion";
import { BubbleMenu } from "@tiptap/react/menus";
import {
  AlignCenter, AlignLeft, AlignRight, Bold, Braces, Code2, Columns2, Copy, CopyPlus, Database, FilePlus2, FileText, Hash, Heading1, Heading2, Heading3, Highlighter, Image as ImageIcon, Italic, Layers, Link2, List,
  ListChecks, ListOrdered, Minus, Palette, Paperclip, PanelTopClose, Quote, Rows2, Sigma, SquareCode, Strikethrough, Table2, Text, Trash2, Underline, Workflow, MessageSquareWarning, CalendarDays, Radical,
} from "lucide-react";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { bus } from "../bus";
import { api, attempt, go, loadTree, toast, type Hit } from "../store";
import { insertFiles } from "./plugins";
import { example, usage, type Command } from "../../shared/preamble";
import { BUILT_IN, getPreamble, mathError, renderMath } from "./math";

/* ---------- a popup that stays on screen ---------- */

export function Popup({ rect, onClose, children, className = "", side = "below" }: { rect: DOMRect; onClose: (byKey?: boolean) => void; children: ReactNode; className?: string; side?: "below" | "right" }) {
  const ref = useRef<HTMLDivElement>(null);
  const [at, setAt] = useState({ left: rect.left, top: rect.bottom + 6 });
  useLayoutEffect(() => {
    const place = () => {
      const b = ref.current!.getBoundingClientRect();
      const left = Math.max(8, Math.min(side === "right" ? rect.right + 6 : rect.left, innerWidth - b.width - 8));
      const below = side === "right" ? rect.top : rect.bottom + 6;
      const top = below + b.height > innerHeight - 8 ? Math.max(8, (side === "right" ? innerHeight - 8 : rect.top - 6) - b.height) : below;
      setAt((p) => (p.left === left && p.top === top ? p : { left, top }));
    };
    place();
    const ro = new ResizeObserver(place);
    ro.observe(ref.current!);
    return () => ro.disconnect();
  }, [rect.left, rect.top, rect.bottom, rect.right, side]);
  useEffect(() => {
    const down = (e: PointerEvent) => { if (!ref.current?.contains(e.target as Node)) onClose(); };
    const key = (e: KeyboardEvent) => { if (e.key === "Escape") { e.stopPropagation(); onClose(true); } };
    addEventListener("pointerdown", down, true); addEventListener("keydown", key, true);
    return () => { removeEventListener("pointerdown", down, true); removeEventListener("keydown", key, true); };
  }, [onClose]);
  return <div ref={ref} className={`popup ${className}`} style={at}>{children}</div>;
}

/* ---------- typing triggers ---------- */

export type Item = { key: string; label: string; hint?: string; icon?: ReactNode; run: (e: Editor, r: Range) => void; words?: string };
type MenuState = { items: Item[]; rect: DOMRect; pick: (i: Item) => void; empty: string } | null;

const ins = (json: any) => (e: Editor, r: Range) => void e.chain().focus().deleteRange(r).insertContent(json).run();
const chain = (fn: (c: ReturnType<Editor["chain"]>) => ReturnType<Editor["chain"]>) => (e: Editor, r: Range) => void fn(e.chain().focus().deleteRange(r)).run();
const pick = (accept: string) => (e: Editor, r: Range) => {
  e.chain().focus().deleteRange(r).run();
  const i = document.createElement("input");
  i.type = "file"; i.multiple = true; i.accept = accept;
  i.onchange = () => void insertFiles(e, [...(i.files ?? [])]);
  i.click();
};
/** Inserts a block that needs filling in, and opens its editor straight away. */
const openAfter = (json: any, event: "math" | "source", extra: object = {}) => (e: Editor, r: Range) => {
  e.chain().focus().deleteRange(r).insertContent(json).run();
  let pos = -1;
  e.state.doc.nodesBetween(Math.max(0, r.from - 2), Math.min(e.state.doc.content.size, r.from + 4), (n, p) => { if (n.type.name === json.type && pos < 0) pos = p; });
  const dom = pos >= 0 ? (e.view.nodeDOM(pos) as HTMLElement) : null;
  if (dom) requestAnimationFrame(() => bus.emit(event, { editor: e, pos, dom, ...extra }));
};
const I = { size: 17, strokeWidth: 1.8 };
const p = { type: "paragraph" };

const SLASH: Item[] = [
  { key: "text", label: "Text", icon: <Text {...I} />, run: chain((c) => c.setParagraph()), words: "paragraph plain" },
  { key: "h1", label: "Heading 1", hint: "#", icon: <Heading1 {...I} />, run: chain((c) => c.setHeading({ level: 1 })), words: "title h1" },
  { key: "h2", label: "Heading 2", hint: "##", icon: <Heading2 {...I} />, run: chain((c) => c.setHeading({ level: 2 })), words: "h2" },
  { key: "h3", label: "Heading 3", hint: "###", icon: <Heading3 {...I} />, run: chain((c) => c.setHeading({ level: 3 })), words: "h3" },
  { key: "ul", label: "Bullet list", hint: "-", icon: <List {...I} />, run: chain((c) => c.toggleBulletList()), words: "unordered" },
  { key: "ol", label: "Numbered list", hint: "1.", icon: <ListOrdered {...I} />, run: chain((c) => c.toggleOrderedList()), words: "ordered" },
  { key: "task", label: "To-do list", hint: "[ ]", icon: <ListChecks {...I} />, run: chain((c) => c.toggleTaskList()), words: "task checkbox check" },
  { key: "math", label: "Formula block", hint: "$$", icon: <Sigma {...I} />, run: openAfter({ type: "mathBlock", attrs: { latex: "" } }, "math"), words: "latex math equation katex" },
  { key: "imath", label: "Inline formula", hint: "$x$", icon: <Radical {...I} />, run: openAfter({ type: "mathInline", attrs: { latex: "" } }, "math"), words: "latex math equation katex" },
  { key: "table", label: "Table", icon: <Table2 {...I} />, run: chain((c) => c.insertTable({ rows: 3, cols: 3, withHeaderRow: true })), words: "grid" },
  { key: "image", label: "Image", icon: <ImageIcon {...I} />, run: pick("image/*"), words: "picture photo" },
  { key: "file", label: "File", icon: <Paperclip {...I} />, run: pick(""), words: "attachment upload pdf video audio" },
  { key: "callout", label: "Callout", icon: <MessageSquareWarning {...I} />, run: ins({ type: "callout", attrs: { kind: "note" }, content: [p] }), words: "note tip warning admonition" },
  { key: "toggle", label: "Toggle", icon: <PanelTopClose {...I} />, run: ins({ type: "toggle", content: [p, p] }), words: "collapse fold details" },
  { key: "cols", label: "Two columns", icon: <Columns2 {...I} />, run: ins({ type: "superBlock", attrs: { layout: "col" }, content: [{ type: "superBlock", attrs: { layout: "row" }, content: [p] }, { type: "superBlock", attrs: { layout: "row" }, content: [p] }] }), words: "column layout side super" },
  { key: "code", label: "Code block", hint: "```", icon: <SquareCode {...I} />, run: chain((c) => c.setCodeBlock()), words: "snippet" },
  { key: "mermaid", label: "Diagram", icon: <Workflow {...I} />, run: ins({ type: "codeBlock", attrs: { language: "mermaid" }, content: [{ type: "text", text: "graph LR\n  A[Idea] --> B[Note] --> C[Insight]" }] }), words: "mermaid flowchart chart" },
  { key: "quote", label: "Quote", hint: ">", icon: <Quote {...I} />, run: chain((c) => c.setBlockquote()), words: "blockquote" },
  { key: "hr", label: "Divider", hint: "---", icon: <Minus {...I} />, run: chain((c) => c.setHorizontalRule()), words: "line rule separator" },
  { key: "sub", label: "New note inside this one", icon: <FilePlus2 {...I} />, run: (e, r) => { e.chain().focus().deleteRange(r).run(); bus.emit("sub-note", e); }, words: "child page subpage" },
  { key: "query", label: "Live query", icon: <Database {...I} />, run: openAfter({ type: "queryEmbed", attrs: { sql: "SELECT * FROM blocks WHERE type = 'i' AND subtype = 't' AND markdown LIKE '%[ ]%' ORDER BY updated DESC LIMIT 20" } }, "source", { key: "sql", label: "Query" }), words: "sql embed select database" },
  { key: "html", label: "HTML", icon: <Braces {...I} />, run: openAfter({ type: "htmlBlock", attrs: { html: "" } }, "source", { key: "html", label: "HTML" }), words: "embed raw" },
  { key: "today", label: "Today's date", icon: <CalendarDays {...I} />, run: (e, r) => ins(new Date().toLocaleDateString([], { weekday: "long", day: "numeric", month: "long", year: "numeric" }))(e, r), words: "date now" },
];

const refItem = (h: Hit): Item => ({
  key: h.id, label: h.type === "d" ? h.title : h.content.slice(0, 90) || "Empty block", hint: h.type === "d" ? h.hpath.split("/").slice(1, -1).join(" / ") : h.title,
  icon: h.type === "d" ? <span className="emoji">{h.icon && !h.icon.startsWith("emojis/") ? h.icon : <FileText {...I} />}</span> : <Text {...I} />,
  run: ins([{ type: "blockRef", attrs: { id: h.id, label: h.type === "d" ? h.title : h.content.split("\n")[0]!.slice(0, 80), dynamic: true } }, { type: "text", text: " " }]),
});

export function triggers(docId: () => string, setMenu: (m: MenuState) => void, keyRef: { current: ((e: KeyboardEvent) => boolean) | null }) {
  const make = (name: string, char: string, items: (q: string, e: Editor) => Item[] | Promise<Item[]>, empty: string, extra: object = {}) =>
    Extension.create({
      name,
      addProseMirrorPlugins() {
        let dismissed = false;
        return [Suggestion<Item, Item>({
          editor: this.editor, char, pluginKey: new PluginKey(name), allowSpaces: char.length > 1, allowedPrefixes: char.length > 1 ? null : [" ", "\u00a0"],
          allow: ({ state }) => !state.selection.$from.parent.type.spec.code && !state.selection.$from.marks().some((m) => m.type.name === "code"),
          items: ({ query, editor }) => items(query, editor),
          command: ({ editor, range, props }) => props.run(editor, range),
          render: () => {
            const show = (props: any) => { const rect = props.clientRect?.(); if (rect && !dismissed) setMenu({ items: props.items, rect, pick: (i) => props.command(i), empty }); };
            return {
              onStart: (props) => { dismissed = false; show(props); }, onUpdate: show, onExit: () => setMenu(null),
              onKeyDown: ({ event }) => { if (event.key === "Escape") { dismissed = true; setMenu(null); return true; } return !dismissed && (keyRef.current?.(event) ?? false); },
            };
          },
          ...extra,
        })];
      },
    });
  const refs = async (q: string, e: Editor) => {
    const query = q.replace(/\]+$|\)+$/, "");
    const hits = await api<Hit[]>(`/suggest?q=${encodeURIComponent(query)}&not=${docId()}`).catch(() => []);
    const out = hits.map(refItem), title = query.trim();
    if (title && !hits.some((h) => h.type === "d" && h.title.toLowerCase() === title.toLowerCase())) out.push({
      key: "new", label: `Create “${title}”`, hint: "inside this note", icon: <FilePlus2 {...I} />,
      run: async (ed, r) => {
        ed.chain().focus().deleteRange(r).run();
        const made = await attempt(api<{ id: string }>("/docs", "POST", { parentId: docId(), title }));
        if (made) { void loadTree(); ed.chain().focus().insertContent([{ type: "blockRef", attrs: { id: made.id, label: title, dynamic: true } }, { type: "text", text: " " }]).run(); }
      },
    });
    return out;
  };
  const NOREF = "Keep typing to find a note";
  return [
    make("slash", "/", (q) => { const s = q.toLowerCase(); return SLASH.filter((i) => (i.label + " " + i.words).toLowerCase().split(" ").some((w) => w.startsWith(s)) || i.label.toLowerCase().includes(s)); }, "Nothing by that name"),
    make("wiki", "[[", refs, NOREF), make("wikiZh", "【【", refs, NOREF), make("blockPick", "((", refs, NOREF), make("blockPickZh", "（（", refs, NOREF),
    make("tagPick", "#", async (q) => {
      const all = await api<{ tag: string; n: number }[]>("/tags").catch(() => []);
      const s = q.toLowerCase(), tag = (name: string, hint: string): Item => ({ key: name, label: `#${name}`, hint, icon: <Hash {...I} />, run: ins([{ type: "tag", attrs: { name } }, { type: "text", text: " " }]) });
      const out = all.filter((t) => t.tag.toLowerCase().includes(s)).slice(0, 8).map((t) => tag(t.tag, String(t.n)));
      return q && !all.some((t) => t.tag.toLowerCase() === s) ? [tag(q, "new tag"), ...out] : out;
    }, "Type a tag name"),
  ];
}

export function TriggerMenu({ menu, keyRef }: { menu: MenuState; keyRef: { current: ((e: KeyboardEvent) => boolean) | null } }) {
  const [at, setAt] = useState(0);
  const list = useRef<HTMLDivElement>(null);
  useEffect(() => setAt(0), [menu?.items]);
  keyRef.current = (e) => {
    if (!menu?.items.length) return false;
    const n = menu.items.length;
    if (e.key === "ArrowDown" || e.key === "ArrowUp") { setAt((a) => (a + (e.key === "ArrowDown" ? 1 : n - 1)) % n); return true; }
    if (e.key === "Enter" || e.key === "Tab") { menu.pick(menu.items[Math.min(at, n - 1)]!); return true; }
    return false;
  };
  useEffect(() => { list.current?.children[at]?.scrollIntoView({ block: "nearest" }); }, [at]);
  if (!menu) return null;
  return (
    <Popup rect={menu.rect} onClose={() => {}} className="menu">
      <div ref={list} role="listbox">
        {menu.items.map((i, n) => (
          <button key={i.key} type="button" role="option" aria-selected={n === at} className={n === at ? "is-on" : ""} onPointerMove={() => n !== at && setAt(n)} onMouseDown={(e) => { e.preventDefault(); menu.pick(i); }}>
            {i.icon}<span className="menu-label">{i.label}</span>{i.hint && <span className="menu-hint">{i.hint}</span>}
          </button>
        ))}
        {!menu.items.length && <p className="menu-empty">{menu.empty}</p>}
      </div>
    </Popup>
  );
}

/* ---------- formula and source editing ---------- */

const SNIPPETS: [string, string][] = [["\\frac{a}{b}", "\\frac{}{}"], ["\\sqrt{x}", "\\sqrt{}"], ["x^2", "^{}"], ["x_i", "_{}"], ["\\sum", "\\sum_{i=1}^{n} "], ["\\int", "\\int_{a}^{b} "], ["\\lim", "\\lim_{x \\to 0} "], ["\\vec{v}", "\\vec{}"],
  ["\\begin{smallmatrix}a&b\\\\c&d\\end{smallmatrix}", "\\begin{pmatrix} a & b \\\\ c & d \\end{pmatrix}"], ["\\{\\,", "\\begin{cases} a & x > 0 \\\\ b & \\text{otherwise} \\end{cases}"], ["\\alpha", "\\alpha "], ["\\theta", "\\theta "], ["\\pi", "\\pi "], ["\\infty", "\\infty "], ["\\le", "\\le "], ["\\ne", "\\ne "], ["\\approx", "\\approx "], ["\\to", "\\to "], ["\\in", "\\in "], ["\\partial", "\\partial "]];

function Tex({ tex }: { tex: string }) {
  const ref = useRef<HTMLSpanElement>(null);
  useEffect(() => { if (ref.current) renderMath(ref.current, tex, false); }, [tex]);
  return <span ref={ref} />;
}

type Target = { editor: Editor; pos: number; dom: HTMLElement; key?: string; label?: string };
export function FloatingEditors() {
  const [math, setMath] = useState<Target | null>(null);
  const [source, setSource] = useState<Target | null>(null);
  useEffect(() => { const a = bus.on("math", setMath), b = bus.on("source", setSource); return () => { a(); b(); }; }, []);
  return <>
    {math && <AttrEditor key={"m" + math.pos} t={math} attr="latex" onClose={() => setMath(null)} math />}
    {source && <AttrEditor key={"s" + source.pos} t={source} attr={source.key!} label={source.label} onClose={() => setSource(null)} />}
  </>;
}

/** Puts the cursor after something, adding a paragraph if there's nowhere to type. */
function carryOn(editor: Editor, end: number, inline: boolean) {
  const { tr } = editor.state;
  if (inline) tr.setSelection(TextSelection.create(tr.doc, end));
  else {
    if (!tr.doc.resolve(end).nodeAfter) tr.insert(end, editor.schema.nodes.paragraph!.create());
    tr.setSelection(Selection.near(tr.doc.resolve(end)));
  }
  editor.view.dispatch(tr.scrollIntoView());
  editor.view.focus();
}

/** Edits one attribute of a block as text, updating the block as you type. */
function AttrEditor({ t, attr, label, math, onClose }: { t: Target; attr: string; label?: string; math?: boolean; onClose: () => void }) {
  const { editor, pos } = t;
  const node = editor.state.doc.nodeAt(pos);
  const inline = node?.type.name === "mathInline";
  const [value, setValue] = useState<string>(node?.attrs[attr] ?? "");
  const [rect] = useState(() => t.dom.getBoundingClientRect());
  const ref = useRef<HTMLTextAreaElement>(null);
  const live = useRef(value);
  useEffect(() => { ref.current?.focus(); ref.current?.select(); }, []);
  const write = (v: string) => {
    live.current = v;
    setValue(v);
    const n = editor.state.doc.nodeAt(pos);
    // Queries and HTML run when you finish, not on every keystroke.
    if (math && n?.type === node?.type) editor.view.dispatch(editor.state.tr.setNodeMarkup(pos, undefined, { ...n!.attrs, [attr]: v }));
  };
  const close = useCallback((back = false) => {
    const n = editor.state.doc.nodeAt(pos);
    if (n && n.type === node?.type) {
      if (!live.current.trim()) editor.view.dispatch(editor.state.tr.delete(pos, pos + n.nodeSize));
      else if (n.attrs[attr] !== live.current) editor.view.dispatch(editor.state.tr.setNodeMarkup(pos, undefined, { ...n.attrs, [attr]: live.current }));
      if (back) carryOn(editor, live.current.trim() ? pos + n.nodeSize : pos, inline);
    }
    onClose();
  }, []);
  const [caret, setCaret] = useState(0), [pick, setPick] = useState(-1);
  const mine = math ? getPreamble().commands : [];
  // The command being typed at the cursor, and what it could turn into.
  const typed = math ? value.slice(0, caret).match(/\\[a-zA-Z]*$/)?.[0] ?? "" : "";
  const ideas = useMemo(() => {
    if (!typed) return [];
    const own = mine.filter((c) => c.name.startsWith(typed)).map((c: Command) => ({ name: c.name, text: usage(c), show: example(c), own: true }));
    const names = new Set(own.map((c) => c.name));
    const rest = typed.length < 2 ? [] : BUILT_IN.map((t) => ({ name: t.replace(/\{\}/g, ""), text: t.includes("{}") ? t : t + " ", show: "", own: false })).filter((c) => c.name.startsWith(typed) && !names.has(c.name));
    const all = [...own, ...rest.sort((x, y) => x.name.length - y.name.length)].slice(0, 6);
    return all.length === 1 && all[0]!.name === typed ? [] : all;
  }, [typed]);
  const wrong = useMemo(() => (math && value.trim() && !typed ? mathError(value, !inline) : ""), [value, typed]);
  const accept = (text: string) => {
    const from = caret - typed.length, hole = text.indexOf("{}"), to = from + (hole >= 0 ? hole + 1 : text.length);
    write(value.slice(0, from) + text + value.slice(caret).replace(/^[a-zA-Z]+/, ""));
    setPick(-1); setCaret(to);
    requestAnimationFrame(() => { ref.current?.focus(); ref.current?.setSelectionRange(to, to); });
  };
  const snippet = (s: string) => {
    const el = ref.current!, a = el.selectionStart, picked = value.slice(a, el.selectionEnd), hole = s.indexOf("{}");
    const text = hole >= 0 ? s.slice(0, hole + 1) + picked + s.slice(hole + 1) : s;
    write(value.slice(0, a) + text + value.slice(el.selectionEnd));
    const to = a + (hole >= 0 ? hole + 1 + picked.length : text.length);
    requestAnimationFrame(() => { el.focus(); el.setSelectionRange(to, to); });
  };
  if (!node) return null;
  return (
    <Popup rect={rect} onClose={close} className="attr-editor">
      {math && <div className="snippets">{SNIPPETS.map(([show, s]) => <button key={show} type="button" title={s.trim()} onMouseDown={(e) => { e.preventDefault(); snippet(s); }}><Tex tex={show} /></button>)}</div>}
      {mine.length > 0 && <div className="snippets is-mine" aria-label="Your commands">{mine.slice(0, 20).map((c) => <button key={c.name} type="button" title={c.name} onMouseDown={(e) => { e.preventDefault(); snippet(usage(c)); }}><Tex tex={example(c)} /></button>)}</div>}
      <textarea ref={ref} value={value} rows={inline ? 1 : 4} spellCheck={false} aria-label={math ? "LaTeX" : label} placeholder={math ? "LaTeX, like \\frac{a}{b}" : attr === "sql" ? "SELECT * FROM blocks WHERE …" : "<b>HTML</b>"}
        onSelect={(e) => setCaret(e.currentTarget.selectionStart)} onChange={(e) => { write(e.target.value); setCaret(e.target.selectionStart); setPick(-1); }} onKeyDown={(e) => {
          if (ideas.length && !e.nativeEvent.isComposing) {
            if (e.key === "ArrowDown" || e.key === "ArrowUp") { e.preventDefault(); setPick((p) => (p + (e.key === "ArrowDown" ? 1 : p < 0 ? 0 : -1) + ideas.length) % ideas.length); return; }
            // Enter still finishes the formula unless you've moved into the list.
            if ((e.key === "Tab" && !e.shiftKey) || (e.key === "Enter" && pick >= 0)) { e.preventDefault(); accept(ideas[Math.max(0, pick)]!.text); return; }
          }
          if (e.key === "Enter" && (inline ? !e.shiftKey : e.metaKey || e.ctrlKey)) { e.preventDefault(); close(true); } }} />
      {ideas.length > 0 && <ul className="ideas" aria-label="Suggestions">{ideas.map((c, i) => <li key={c.name}><button type="button" className={i === Math.max(0, pick) ? "is-on" : ""} onMouseDown={(e) => { e.preventDefault(); accept(c.text); }}><code>{c.name}</code><Tex tex={c.show || c.text.replace("{}", "{x}").replace("{}", "{y}")} />{i === Math.max(0, pick) && <kbd>Tab</kbd>}</button></li>)}</ul>}
      {wrong && <p className="math-wrong" role="status">{wrong}</p>}
      <footer><span>{inline ? "Enter to finish" : "⌘ or Ctrl + Enter to finish"}</span><span className="foot-btns">{math && <button type="button" className="chip-btn" onClick={() => { close(); go("preamble"); }}>Edit preamble</button>}<button type="button" className="chip-btn" onClick={() => close(true)}>Done</button></span></footer>
    </Popup>
  );
}

/* ---------- selection toolbar ---------- */

const COLORS = Array.from({ length: 13 }, (_, i) => i + 1);
export function Toolbar({ editor }: { editor: Editor }) {
  const [mode, setMode] = useState<"" | "link" | "color">("");
  const [href, setHref] = useState("");
  const [, tick] = useState(0);
  useEffect(() => { const f = () => { tick((n) => n + 1); if (editor.state.selection.empty) setMode(""); }; editor.on("selectionUpdate", f); editor.on("transaction", f); return () => { editor.off("selectionUpdate", f); editor.off("transaction", f); }; }, [editor]);
  const B = ({ on, label, run, children }: { on?: boolean; label: string; run: () => void; children: ReactNode }) => (
    <button type="button" aria-label={label} title={label} aria-pressed={on} onMouseDown={(e) => { e.preventDefault(); run(); }}>{children}</button>
  );
  const m = (name: string) => editor.isActive(name), c = () => editor.chain().focus(), i = { size: 16, strokeWidth: 2 };
  const style = (css: string | null) => { css ? c().setMark("textStyle", { style: css }).run() : c().unsetMark("textStyle").run(); setMode(""); };
  const setLink = () => { const h = href.trim(); h ? c().extendMarkRange("link").setLink({ href: /^[a-z][a-z\d+.-]*:|^[/#]|^assets\//i.test(h) ? h : `https://${h}` }).run() : c().extendMarkRange("link").unsetLink().run(); setMode(""); };
  return (
    <BubbleMenu editor={editor} options={{ placement: "top", offset: 8, flip: true, shift: { padding: 8 } }} shouldShow={({ editor: e, state }) => e.isEditable && !state.selection.empty && !(state.selection as any).node && !e.isActive("codeBlock") && !(state.selection as any).$anchorCell} className="toolbar">
      {mode === "link" ? (
        <form onSubmit={(e) => { e.preventDefault(); setLink(); }}><input autoFocus value={href} placeholder="Paste or type a link" aria-label="Link address" onChange={(e) => setHref(e.target.value)} /><button type="submit">Save</button></form>
      ) : mode === "color" ? (
        <div className="swatches">
          <B label="No colour" run={() => style(null)}><i className="none" /></B>
          {COLORS.map((n) => <B key={n} label={`Text colour ${n}`} run={() => style(`color: var(--b3-font-color${n})`)}><i style={{ color: `var(--b3-font-color${n})` }}>A</i></B>)}
          <B label="No background" run={() => style(null)}><i className="none" /></B>
          {COLORS.map((n) => <B key={n} label={`Background ${n}`} run={() => style(`background-color: var(--b3-font-background${n})`)}><i style={{ background: `var(--b3-font-background${n})` }} /></B>)}
        </div>
      ) : <>
        <B label="Bold" on={m("bold")} run={() => c().toggleBold().run()}><Bold {...i} /></B>
        <B label="Italic" on={m("italic")} run={() => c().toggleItalic().run()}><Italic {...i} /></B>
        <B label="Underline" on={m("underline")} run={() => c().toggleUnderline().run()}><Underline {...i} /></B>
        <B label="Strikethrough" on={m("strike")} run={() => c().toggleStrike().run()}><Strikethrough {...i} /></B>
        <B label="Highlight (hidden on flashcards)" on={m("highlight")} run={() => c().toggleHighlight().run()}><Highlighter {...i} /></B>
        <B label="Code" on={m("code")} run={() => c().toggleCode().run()}><Code2 {...i} /></B>
        <B label="Turn into a formula" run={() => { const { from, to } = editor.state.selection; c().insertContentAt({ from, to }, { type: "mathInline", attrs: { latex: editor.state.doc.textBetween(from, to) } }).run(); }}><Sigma {...i} /></B>
        <B label="Colour" on={m("textStyle")} run={() => setMode("color")}><Palette {...i} /></B>
        <B label="Link" on={m("link")} run={() => { setHref(editor.getAttributes("link").href ?? ""); setMode("link"); }}><Link2 {...i} /></B>
        <B label="Move into a new note" run={() => bus.emit("extract", editor)}><FilePlus2 {...i} /></B>
      </>}
    </BubbleMenu>
  );
}

/* ---------- table toolbar ---------- */

export function TableBar({ editor }: { editor: Editor }) {
  const run = (f: (c: ReturnType<Editor["chain"]>) => ReturnType<Editor["chain"]>) => (e: React.MouseEvent) => { e.preventDefault(); f(editor.chain().focus()).run(); };
  return (
    <BubbleMenu pluginKey="tableBar" editor={editor} options={{ placement: "top-start", offset: 8, flip: false, shift: { padding: 8 } }} className="toolbar is-text"
      getReferencedVirtualElement={() => { const { $from } = editor.state.selection; for (let d = $from.depth; d > 0; d--) if ($from.node(d).type.name === "table") { const dom = editor.view.nodeDOM($from.before(d)) as HTMLElement; return dom ? { getBoundingClientRect: () => dom.getBoundingClientRect() } : null; } return null; }}
      shouldShow={({ editor: e, state }) => e.isEditable && e.isActive("table") && (state.selection.empty || !!(state.selection as any).$anchorCell)}>
      <button type="button" onMouseDown={run((c) => c.addRowAfter())}>+ Row</button><button type="button" onMouseDown={run((c) => c.addColumnAfter())}>+ Column</button>
      <button type="button" onMouseDown={run((c) => c.deleteRow())}>− Row</button><button type="button" onMouseDown={run((c) => c.deleteColumn())}>− Column</button>
      <button type="button" onMouseDown={run((c) => c.mergeOrSplit())}>Merge / split</button><button type="button" onMouseDown={run((c) => c.toggleHeaderRow())}>Header</button>
      <button type="button" onMouseDown={run((c) => c.deleteTable())} aria-label="Delete table" title="Delete table"><Trash2 size={15} /></button>
    </BubbleMenu>
  );
}

/* ---------- block menu ---------- */

export function BlockMenu({ editor, pos, rect, isCard, onCard, onClose }: { editor: Editor; pos: number; rect: DOMRect; isCard: boolean; onCard: (id: string, on: boolean) => void; onClose: () => void }) {
  const node = editor.state.doc.nodeAt(pos);
  if (!node) return null;
  const i = { size: 16, strokeWidth: 1.8 }, id = node.attrs.id as string;
  const at = () => editor.chain().focus().setTextSelection(pos + (node.isTextblock ? 1 : 2));
  const act = (fn: () => void) => () => { fn(); onClose(); };
  const style = (key: string, v: string | null) => {
    const old = String(node.attrs.ial?.style ?? "").split(";").map((s) => s.trim()).filter((s) => s && !s.startsWith(key + ":"));
    const ial = { ...node.attrs.ial, style: [...old, ...(v ? [`${key}: ${v}`] : [])].join("; ") };
    if (!ial.style) delete ial.style;
    editor.view.dispatch(editor.state.tr.setNodeMarkup(pos, undefined, { ...node.attrs, ial: Object.keys(ial).length ? ial : null }));
  };
  const textual = ["paragraph", "heading", "listItem", "taskItem", "bulletList", "orderedList", "taskList", "blockquote"].includes(node.type.name);
  return (
    <Popup rect={rect} onClose={onClose} side="right" className="menu block-menu">
      {textual && <div className="turn" role="group" aria-label="Turn into">
        <button type="button" title="Text" onClick={act(() => at().clearNodes().run())}><Text {...i} /></button>
        <button type="button" title="Heading 1" onClick={act(() => at().clearNodes().setHeading({ level: 1 }).run())}><Heading1 {...i} /></button>
        <button type="button" title="Heading 2" onClick={act(() => at().clearNodes().setHeading({ level: 2 }).run())}><Heading2 {...i} /></button>
        <button type="button" title="Heading 3" onClick={act(() => at().clearNodes().setHeading({ level: 3 }).run())}><Heading3 {...i} /></button>
        <button type="button" title="Bullet list" onClick={act(() => at().toggleBulletList().run())}><List {...i} /></button>
        <button type="button" title="Numbered list" onClick={act(() => at().toggleOrderedList().run())}><ListOrdered {...i} /></button>
        <button type="button" title="To-do list" onClick={act(() => at().toggleTaskList().run())}><ListChecks {...i} /></button>
        <button type="button" title="Quote" onClick={act(() => at().toggleBlockquote().run())}><Quote {...i} /></button>
      </div>}
      {node.type.name === "superBlock" && <button type="button" onClick={act(() => editor.view.dispatch(editor.state.tr.setNodeMarkup(pos, undefined, { ...node.attrs, layout: node.attrs.layout === "col" ? "row" : "col" })))}>{node.attrs.layout === "col" ? <Rows2 {...i} /> : <Columns2 {...i} />}<span className="menu-label">{node.attrs.layout === "col" ? "Stack vertically" : "Side by side"}</span></button>}
      <button type="button" onClick={act(() => onCard(id, !isCard))}><Layers {...i} /><span className="menu-label">{isCard ? "Remove flashcard" : "Make a flashcard"}</span></button>
      <button type="button" onClick={act(() => { void navigator.clipboard.writeText(`((${id} '${node.textContent.slice(0, 40)}'))`); toast("Link copied. Paste it into any note."); })}><Copy {...i} /><span className="menu-label">Copy link to block</span></button>
      <button type="button" onClick={act(() => editor.view.dispatch(editor.state.tr.insert(pos + node.nodeSize, node)))}><CopyPlus {...i} /><span className="menu-label">Duplicate</span></button>
      <div className="turn" role="group" aria-label="Alignment">
        <button type="button" title="Left" onClick={act(() => style("text-align", null))}><AlignLeft {...i} /></button>
        <button type="button" title="Centre" onClick={act(() => style("text-align", "center"))}><AlignCenter {...i} /></button>
        <button type="button" title="Right" onClick={act(() => style("text-align", "right"))}><AlignRight {...i} /></button>
        {[1, 3, 5, 7, 9].map((n) => <button key={n} type="button" title={`Background ${n}`} onClick={act(() => style("background-color", `var(--b3-font-background${n})`))}><i className="dot" style={{ background: `var(--b3-font-background${n})` }} /></button>)}
        <button type="button" title="No background" onClick={act(() => style("background-color", null))}><i className="dot none" /></button>
      </div>
      <button type="button" className="danger" onClick={act(() => { const tr = editor.state.tr.delete(pos, pos + node.nodeSize); if (!tr.doc.childCount) tr.insert(0, editor.schema.nodes.paragraph!.create()); editor.view.dispatch(tr); editor.commands.focus(); })}><Trash2 {...i} /><span className="menu-label">Delete</span></button>
    </Popup>
  );
}
