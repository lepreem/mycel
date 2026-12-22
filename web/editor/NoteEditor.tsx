import { Placeholder } from "@tiptap/extensions";
import { EditorContent, useEditor, type Editor } from "@tiptap/react";
import { ChevronRight, GripVertical, Plus, X } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import type { PMNode } from "../../shared/pm";
import { bus } from "../bus";
import { api, ApiError, attempt, fmtDate, go, loadTree, openDoc, plural, setPref, settings, toast, tree, type DocMeta } from "../store";
import { DocIcon, IconPicker } from "../ui";
import { BlockMenu, TableBar, Toolbar, TriggerMenu, triggers } from "./menus";
import { blockAt, Clipboard, Folding, Keys, revealBlock, startDrag, UniqueIds } from "./plugins";
import { extensions } from "./schema";

export type Doc = { id: string; notebookId: string; parentId: string | null; title: string; icon: string; created: string; updated: string; ial: Record<string, string>; rev: number; words: number; deleted: boolean; content: PMNode; cards: string[] };

/** Read-only rendering of some note content. */
export function Preview({ content }: { content: PMNode }) {
  const editor = useEditor({ extensions: [...extensions, Clipboard, Folding], content, editable: false, immediatelyRender: true }, [content]);
  return <EditorContent editor={editor} className="prose is-preview" />;
}

export function NoteView({ id, block, isNew, pane }: { id: string; block?: string; isNew?: boolean; pane: "main" | "split" }) {
  const [doc, setDoc] = useState<Doc | null>(null);
  const [error, setError] = useState("");
  useEffect(() => {
    let live = true;
    api<Doc>(`/docs/${id}`).then((d) => live && setDoc(d), (e) => live && setError(e.message));
    return () => { live = false; };
  }, [id]);
  if (error) return <div className="empty"><p>{error}</p><button className="btn" onClick={() => go("home")}>Go home</button></div>;
  if (!doc) return <div className="note" aria-busy="true" />;
  return <Note key={doc.id} doc={doc} block={block} isNew={isNew} pane={pane} />;
}

function useSaving(doc: Doc, editor: Editor | null) {
  const [state, setState] = useState<"saved" | "saving" | "offline">("saved");
  const s = useRef({ rev: doc.rev, me: Math.random().toString(36).slice(2), dirty: null as Editor["state"]["doc"] | null, busy: false, timer: 0, tries: 0 }).current;

  const flush = async (): Promise<void> => {
    clearTimeout(s.timer);
    if (!s.dirty || s.busy) return;
    const sending = s.dirty;
    s.dirty = null; s.busy = true;
    try {
      const r = await api<{ rev: number }>(`/docs/${doc.id}`, "PUT", { content: sending.toJSON(), rev: s.rev, client: s.me });
      s.rev = r.rev; s.tries = 0;
      if (!s.dirty) setState("saved");
    } catch (e) {
      const latest = s.dirty ?? sending;
      if (e instanceof ApiError && e.status === 409) {
        // Changed in another tab. Keep both: theirs stays, ours becomes a note next to it.
        s.dirty = null;
        const copy = await attempt(api<{ id: string }>("/docs", "POST", { notebookId: doc.notebookId, parentId: doc.parentId, title: `${tree.get().byId.get(doc.id)?.title ?? doc.title} (your edits)`, content: strip(latest.toJSON()) }));
        if (copy) toast("This note was changed in another tab. Your edits are in a copy next to it.", { bad: true, action: { label: "Open copy", run: () => openDoc(copy.id) } });
        await reload();
        setState("saved");
      } else if (e instanceof ApiError && e.status && e.status < 500) {
        toast(e.message, { bad: true });
        setState("offline");
      } else {
        s.dirty = latest; s.tries++;
        setState("offline");
        s.timer = window.setTimeout(() => void flush(), Math.min(10_000, 1000 * s.tries));
      }
    } finally {
      s.busy = false;
      if (s.dirty && !s.tries) void flush();
    }
  };
  const reload = async () => {
    const d = await api<Doc>(`/docs/${doc.id}`).catch(() => null);
    if (!d || !editor || editor.isDestroyed) return;
    s.rev = d.rev;
    editor.commands.setContent(d.content, { emitUpdate: false });
  };

  useEffect(() => {
    if (!editor) return;
    const changed = ({ transaction }: { transaction: { docChanged: boolean } }) => {
      if (!transaction.docChanged) return;
      s.dirty = editor.state.doc;
      setState((x) => (x === "offline" ? x : "saving"));
      clearTimeout(s.timer);
      s.timer = window.setTimeout(() => void flush(), 450);
    };
    editor.on("update", changed as any);
    const off = bus.on("server:doc", (e) => { if (e.id === doc.id && e.client !== s.me && !s.dirty && !s.busy && e.rev > s.rev) void reload(); });
    const leave = (e: BeforeUnloadEvent) => { if (s.dirty || s.busy) { void flush(); e.preventDefault(); } };
    const hide = () => document.visibilityState === "hidden" && void flush();
    addEventListener("beforeunload", leave); document.addEventListener("visibilitychange", hide);
    return () => { editor.off("update", changed as any); off(); removeEventListener("beforeunload", leave); document.removeEventListener("visibilitychange", hide); void flush(); };
  }, [editor]);
  return state;
}
/** A copy needs its own block ids. */
const strip = (n: PMNode): PMNode => ({ ...n, ...(n.attrs ? { attrs: n.type === "blockRef" ? n.attrs : { ...n.attrs, id: null } } : {}), ...(n.content ? { content: n.content.map(strip) } : {}) });

function Note({ doc, block, isNew, pane }: { doc: Doc; block?: string; isNew?: boolean; pane: "main" | "split" }) {
  const meta = tree.use().byId.get(doc.id);
  const { wide } = settings.use();
  const [menu, setMenu] = useState<Parameters<typeof TriggerMenu>[0]["menu"]>(null);
  const keyRef = useRef<((e: KeyboardEvent) => boolean) | null>(null);
  const [cards, setCards] = useState(() => new Set(doc.cards));
  const wrap = useRef<HTMLDivElement>(null);
  const titleRef = useRef<HTMLTextAreaElement>(null);

  const exts = useMemo(() => [
    ...extensions, UniqueIds, Folding, Clipboard, Keys, ...triggers(() => doc.id, setMenu, keyRef),
    Placeholder.configure({ placeholder: ({ node, editor }) => (node.type.name === "heading" ? `Heading ${node.attrs.level}` : editor.isEmpty ? "Write something, or type / for more" : "Type / for more"), showOnlyCurrent: true }),
  ], [doc.id]);
  const editor = useEditor({ extensions: exts, content: doc.content, editable: !doc.deleted, immediatelyRender: true, shouldRerenderOnTransaction: false, editorProps: { attributes: { "aria-label": "Note", spellcheck: "true" } } }, [exts]);
  const saving = useSaving(doc, editor);

  useEffect(() => { if (block) requestAnimationFrame(() => editor && revealBlock(editor, block)); }, [block, editor]);
  useEffect(() => { if (isNew) { titleRef.current?.focus(); titleRef.current?.select(); } }, []);

  // Tell the side panel what's in this note.
  useEffect(() => {
    if (!editor || pane !== "main") return;
    let t = 0;
    const send = () => {
      const heads: { id: string; text: string; level: number }[] = [];
      let words = 0;
      editor.state.doc.descendants((n) => { if (n.type.name === "heading") heads.push({ id: n.attrs.id, text: n.textContent, level: n.attrs.level }); if (n.isText) words += (n.text!.match(/[\u3400-\u9fff\u3040-\u30ff\uac00-\ud7af]|[\p{L}\p{N}]+/gu) ?? []).length; });
      bus.emit("outline", { id: doc.id, heads, words });
    };
    const later = () => { clearTimeout(t); t = window.setTimeout(send, 250); };
    send();
    editor.on("update", later);
    const off = bus.on("reveal", (b) => revealBlock(editor, b));
    return () => { clearTimeout(t); editor.off("update", later); off(); };
  }, [editor]);

  // Notes made from inside this one.
  useEffect(() => {
    const a = bus.on("sub-note", async (e: Editor) => {
      if (e !== editor) return;
      const r = await attempt(api<{ id: string }>("/docs", "POST", { parentId: doc.id, title: "Untitled" }));
      if (!r) return;
      e.chain().focus().insertContent({ type: "blockRef", attrs: { id: r.id, label: "Untitled", dynamic: true } }).run();
      await loadTree();
      go(`d/${r.id}?new`);
    });
    const b = bus.on("extract", async (e: Editor) => {
      if (e !== editor) return;
      const { from, to } = e.state.selection, slice = e.state.selection.content();
      const title = e.state.doc.textBetween(from, to, "\n").trim().split("\n")[0]!.slice(0, 80) || "Untitled";
      const body = e.schema.topNodeType.createAndFill(null, slice.content)?.toJSON();
      const r = await attempt(api<{ id: string }>("/docs", "POST", { parentId: doc.id, title, content: body && strip(body) }));
      if (!r) return;
      e.chain().focus().insertContentAt({ from, to }, { type: "blockRef", attrs: { id: r.id, label: title, dynamic: true } }).run();
      void loadTree();
      toast(`Moved into “${title}”`, { action: { label: "Open", run: () => openDoc(r.id) } });
    });
    return () => { a(); b(); };
  }, [editor]);

  const setCard = async (blockId: string, on: boolean) => {
    // A brand-new block has to reach the server before it can become a card.
    if (on) await new Promise((r) => setTimeout(r, 700));
    if ((await attempt(on ? api("/cards", "POST", { blockId }) : api(`/cards/${blockId}`, "DELETE"))) === undefined) return;
    setCards((c) => { const n = new Set(c); on ? n.add(blockId) : n.delete(blockId); return n; });
    toast(on ? "Flashcard made. Highlighted words are hidden when you review it." : "Flashcard removed");
  };

  if (!editor) return null;
  return (
    <div className={`note ${wide ? "is-wide" : ""}`} ref={wrap}>
      <Crumbs doc={doc} meta={meta} saving={saving} pane={pane} />
      {doc.deleted && <div className="banner">This note is in the trash. <button className="btn" onClick={async () => { await attempt(api(`/docs/${doc.id}/restore`, "POST")); await loadTree(); location.reload(); }}>Restore it</button></div>}
      <header className="note-head">
        <IconPicker value={meta?.icon ?? doc.icon} onPick={(icon) => void attempt(api(`/docs/${doc.id}`, "PATCH", { icon })).then(loadTree)} />
        <Title doc={doc} refEl={titleRef} onEnter={() => { editor.commands.focus("start"); editor.view.focus(); /* now, so the next key lands in the note */ }} readOnly={doc.deleted} />
      </header>
      <DocTags doc={doc} />
      <EditorContent editor={editor} className="prose" />
      <button type="button" className="tail" aria-label="Add a paragraph at the end" tabIndex={-1} onClick={() => {
        const last = editor.state.doc.lastChild;
        if (last?.type.name === "paragraph" && !last.content.size) editor.commands.focus("end");
        else editor.chain().insertContentAt(editor.state.doc.content.size, { type: "paragraph" }).focus("end").run();
        editor.view.focus(); // now, not next frame, so the first key isn't lost
      }} />
      <Children id={doc.id} />
      <CardDots editor={editor} cards={cards} />
      {!doc.deleted && <><Handle editor={editor} wrap={wrap} cards={cards} setCard={setCard} /><Toolbar editor={editor} /><TableBar editor={editor} /></>}
      <TriggerMenu menu={menu} keyRef={keyRef} />
    </div>
  );
}

/** Marks the blocks that are flashcards. */
function CardDots({ editor, cards }: { editor: Editor; cards: Set<string> }) {
  const css = [...cards].map((id) => `.prose [data-id="${CSS.escape(id)}"]`).join(",");
  return css ? <style>{`${css}{box-shadow:inset 2px 0 0 var(--accent);}`}</style> : null;
}

function Crumbs({ doc, meta, saving, pane }: { doc: Doc; meta?: DocMeta; saving: string; pane: string }) {
  const t = tree.use();
  const trail: DocMeta[] = [];
  for (let p = meta?.parentId; p; p = t.byId.get(p)?.parentId) { const d = t.byId.get(p); if (!d) break; trail.unshift(d); }
  const nb = t.notebooks.find((n) => n.id === (meta?.notebookId ?? doc.notebookId));
  return (
    <div className="crumbs">
      <nav aria-label="Where this note is">
        <span>{nb?.name}</span>
        {trail.map((d) => <span key={d.id}><ChevronRight size={13} /><button type="button" onClick={() => openDoc(d.id)}>{d.title}</button></span>)}
      </nav>
      <span className={`status is-${saving}`} role="status">{saving === "saving" ? "Saving" : saving === "offline" ? "Not saved, retrying" : meta ? `Edited ${fmtDate(meta.updated)}` : ""}</span>
      {pane === "split" && <button type="button" className="icon-btn" aria-label="Close side note" onClick={() => setPref({ split: null })}><X size={16} /></button>}
    </div>
  );
}

function Title({ doc, refEl, onEnter, readOnly }: { doc: Doc; refEl: React.RefObject<HTMLTextAreaElement | null>; onEnter: () => void; readOnly: boolean }) {
  const [v, setV] = useState(doc.title);
  const saved = useRef(doc.title), timer = useRef(0), now = useRef(doc.title);
  const save = () => { clearTimeout(timer.current); const t = now.current; if (t !== saved.current) { saved.current = t; void attempt(api(`/docs/${doc.id}`, "PATCH", { title: t })); } };
  const fit = () => { const e = refEl.current; if (e) { e.style.height = "auto"; e.style.height = e.scrollHeight + "px"; } };
  useEffect(fit, [v]);
  // A narrower column can push the title onto another line.
  useEffect(() => { let w = 0; const o = new ResizeObserver(([x]) => { if (x!.contentRect.width !== w) { w = x!.contentRect.width; fit(); } }); o.observe(refEl.current!); return () => o.disconnect(); }, []);
  useEffect(() => save, []);
  useEffect(() => { if (v) document.title = `${v} · Mycel`; }, [v]);
  return <textarea ref={refEl} className="title" rows={1} value={v} readOnly={readOnly} placeholder="Untitled" aria-label="Title" spellCheck={false}
    onChange={(e) => { const t = e.target.value.replace(/\n/g, " "); now.current = t; setV(t); clearTimeout(timer.current); timer.current = window.setTimeout(save, 600); }}
    onBlur={save} onKeyDown={(e) => { if ((e.key === "Enter" && !e.nativeEvent.isComposing) || e.key === "ArrowDown") { e.preventDefault(); save(); onEnter(); } }} />;
}

function DocTags({ doc }: { doc: Doc }) {
  const [tags, setTags] = useState(() => (doc.ial.tags ?? "").split(",").map((t) => t.trim()).filter(Boolean));
  const [adding, setAdding] = useState(false);
  const save = (next: string[]) => { setTags(next); void attempt(api(`/docs/${doc.id}`, "PATCH", { ial: { tags: next.join(",") } })); };
  return (
    <div className="doc-tags">
      {tags.map((t) => <span key={t} className="tag"><button type="button" onClick={() => bus.emit("palette", `#${t} `)}>#{t}</button><button type="button" aria-label={`Remove tag ${t}`} onClick={() => save(tags.filter((x) => x !== t))}><X size={12} /></button></span>)}
      {adding ? <input autoFocus aria-label="New tag" placeholder="Tag name" onBlur={(e) => { const v = e.target.value.replace(/[#,]/g, "").trim(); if (v && !tags.includes(v)) save([...tags, v]); setAdding(false); }} onKeyDown={(e) => { if (e.key === "Enter") e.currentTarget.blur(); if (e.key === "Escape") { e.currentTarget.value = ""; e.currentTarget.blur(); } }} />
        : <button type="button" className="add-tag" onClick={() => setAdding(true)}><Plus size={13} /> Tag</button>}
    </div>
  );
}

function Children({ id }: { id: string }) {
  const kids = tree.use().kids.get(id) ?? [];
  if (!kids.length) return null;
  return (
    <section className="children">
      <h2>{plural(kids.length, "note")} inside</h2>
      <ul>{kids.map((k) => <li key={k.id}><button type="button" onClick={() => openDoc(k.id)}><DocIcon icon={k.icon} /><span>{k.title}</span><time>{fmtDate(k.updated)}</time></button></li>)}</ul>
    </section>
  );
}

function Handle({ editor, wrap, cards, setCard }: { editor: Editor; wrap: React.RefObject<HTMLDivElement | null>; cards: Set<string>; setCard: (id: string, on: boolean) => void }) {
  const [at, setAt] = useState<{ pos: number; top: number; left: number } | null>(null);
  const [menu, setMenu] = useState<{ pos: number; rect: DOMRect } | null>(null);
  const btn = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    const box = wrap.current!;
    let last: HTMLElement | null = null;
    const move = (e: PointerEvent) => {
      if (e.pointerType === "touch" || (e.target as HTMLElement).closest(".handle") || e.buttons) return;
      const hit = blockAt(editor, e.clientX, e.clientY);
      if (!hit) return;
      if (hit.dom === last) return;
      last = hit.dom;
      const b = hit.dom.getBoundingClientRect(), w = box.getBoundingClientRect();
      const lh = Math.min(b.height, parseFloat(getComputedStyle(hit.dom).lineHeight) || 26);
      setAt({ pos: hit.pos, top: b.top - w.top + lh / 2 - 13, left: b.left - w.left - (hit.dom.matches("li") ? 50 : 30) });
    };
    const clear = () => { last = null; setAt(null); };
    box.addEventListener("pointermove", move); box.addEventListener("pointerleave", clear);
    editor.on("update", clear);
    return () => { box.removeEventListener("pointermove", move); box.removeEventListener("pointerleave", clear); editor.off("update", clear); };
  }, [editor]);
  return <>
    {at && <button ref={btn} type="button" draggable className="handle" style={{ top: at.top, left: Math.max(2, at.left) }} aria-label="Drag to move, click for options" title="Drag to move, click for options"
      onDragStart={(e) => startDrag(editor, at.pos, e.nativeEvent)} onClick={() => setMenu({ pos: at.pos, rect: btn.current!.getBoundingClientRect() })}><GripVertical size={16} /></button>}
    {menu && <BlockMenu editor={editor} pos={menu.pos} rect={menu.rect} isCard={cards.has(editor.state.doc.nodeAt(menu.pos)?.attrs.id)} onCard={setCard} onClose={() => setMenu(null)} />}
  </>;
}
