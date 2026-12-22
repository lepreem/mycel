import { CalendarDays, ChevronRight, CloudUpload, Download, House, Layers, MoreHorizontal, Orbit, PanelLeftClose, Plus, Search, Settings2, Trash2 } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { bus } from "./bus";
import { Popup } from "./editor/menus";
import { api, attempt, book, deleteDoc, go, loadTree, mod, newDoc, openDaily, openDoc, route, setPref, settings, toast, tree, type DocMeta, type Notebook } from "./store";
import { DocIcon } from "./ui";

type Drop = { id: string; where: "before" | "after" | "into" } | null;

export function Sidebar() {
  const t = tree.use(), r = route.use(), { open } = settings.use();
  const openSet = new Set(open);
  const [menu, setMenu] = useState<{ rect: DOMRect; doc?: DocMeta; book?: Notebook } | null>(null);
  const [rename, setRename] = useState<string | null>(null);
  const [drop, setDrop] = useState<Drop>(null);
  const drag = useRef<string | null>(null);
  const setOpen = (id: string, on: boolean) => { const n = new Set(settings.get().open); on ? n.add(id) : n.delete(id); setPref({ open: [...n] }); };

  // Unfold the way to the current note.
  useEffect(() => {
    if (r.view !== "d" || !r.id) return;
    const n = new Set(settings.get().open), size = n.size;
    const d = t.byId.get(r.id);
    if (!d) return;
    n.add(book(d.notebookId));
    for (let p = d.parentId; p; p = t.byId.get(p)?.parentId ?? null) n.add(p);
    if (n.size !== size) setPref({ open: [...n] });
    setTimeout(() => document.querySelector(".tree [aria-current]")?.scrollIntoView({ block: "nearest" }), 30);
  }, [r.id, t.docs.length]);

  const finishDrop = async (target: DocMeta) => {
    const id = drag.current, d = drop;
    drag.current = null; setDrop(null);
    if (!id || !d || id === target.id) return;
    let to: object;
    if (d.where === "into") { to = { parentId: target.id }; setOpen(target.id, true); }
    else {
      const sibs = (t.kids.get(target.parentId ?? book(target.notebookId)) ?? []).filter((x) => x.id !== id), i = sibs.findIndex((x) => x.id === target.id);
      to = { parentId: target.parentId, notebookId: target.notebookId, beforeId: d.where === "before" ? target.id : sibs[i + 1]?.id ?? null };
    }
    await attempt(api(`/docs/${id}/move`, "POST", to));
    await loadTree();
  };

  const row = (d: DocMeta, depth: number) => {
    const kids = t.kids.get(d.id) ?? [], isOpen = openSet.has(d.id);
    const here = drop?.id === d.id ? drop.where : "";
    return (
      <li key={d.id} role="treeitem" aria-expanded={kids.length ? isOpen : undefined}>
        <div className={`row ${here && "drop-" + here}`} style={{ paddingLeft: 6 + depth * 14 }} draggable={rename !== d.id}
          onDragStart={(e) => { drag.current = d.id; e.dataTransfer.effectAllowed = "move"; e.dataTransfer.setData("text/plain", d.title); }} onDragEnd={() => setDrop(null)}
          onDragOver={(e) => { if (!drag.current) return; e.preventDefault(); const b = e.currentTarget.getBoundingClientRect(), y = (e.clientY - b.top) / b.height, where = y < 0.28 ? "before" : y > 0.72 ? "after" : "into"; if (drop?.id !== d.id || drop.where !== where) setDrop({ id: d.id, where }); }}
          onDrop={(e) => { e.preventDefault(); void finishDrop(d); }} onContextMenu={(e) => { e.preventDefault(); setMenu({ rect: new DOMRect(e.clientX, e.clientY, 0, 0), doc: d }); }}>
          <button type="button" className={`twist ${kids.length ? "" : "is-leaf"} ${isOpen ? "is-open" : ""}`} aria-label={isOpen ? "Collapse" : "Expand"} tabIndex={kids.length ? 0 : -1} onClick={() => kids.length && setOpen(d.id, !isOpen)}><ChevronRight size={14} /></button>
          {rename === d.id ? <input className="rename" autoFocus defaultValue={d.title} aria-label="New name" onFocus={(e) => e.target.select()} onKeyDown={(e) => { if (e.key === "Enter") e.currentTarget.blur(); if (e.key === "Escape") { e.currentTarget.value = d.title; e.currentTarget.blur(); } }}
            onBlur={async (e) => { setRename(null); if (e.target.value.trim() && e.target.value !== d.title) { await attempt(api(`/docs/${d.id}`, "PATCH", { title: e.target.value })); await loadTree(); if (route.get().id === d.id) bus.emit("reload-note"); } }} />
            : <button type="button" className="name" aria-current={r.view === "d" && r.id === d.id ? "page" : undefined} onClick={(e) => (e.altKey ? setPref({ split: d.id }) : openDoc(d.id))}><DocIcon icon={d.icon} size={15} /><span>{d.title}</span></button>}
          <span className="row-tools">
            <button type="button" aria-label={`More for ${d.title}`} onClick={(e) => setMenu({ rect: e.currentTarget.getBoundingClientRect(), doc: d })}><MoreHorizontal size={15} /></button>
            <button type="button" aria-label={`New note inside ${d.title}`} onClick={() => { setOpen(d.id, true); void newDoc({ parentId: d.id }); }}><Plus size={15} /></button>
          </span>
        </div>
        {isOpen && kids.length > 0 && <ul role="group">{kids.map((k) => row(k, depth + 1))}</ul>}
      </li>
    );
  };

  const nav = (view: string, label: string, icon: React.ReactNode, run = () => go(view)) => <button type="button" className="nav" aria-current={r.view === view ? "page" : undefined} onClick={run}>{icon}{label}</button>;
  const I = { size: 17, strokeWidth: 1.8 };
  return (
    <aside className="sidebar">
      <div className="brand"><button type="button" className="logo" onClick={() => go("home")}><Logo />Mycel</button><button type="button" className="icon-btn" aria-label="Hide sidebar" title={`Hide sidebar (${mod}\\)`} onClick={() => setPref({ sidebar: false })}><PanelLeftClose size={17} /></button></div>
      <button type="button" className="search-btn" onClick={() => bus.emit("palette", "")}><Search size={15} /><span>Search or jump to</span><kbd>{mod}K</kbd></button>
      {nav("home", "Home", <House {...I} />)}
      {nav("today", "Today", <CalendarDays {...I} />, () => void openDaily())}
      {nav("graph", "Graph", <Orbit {...I} />)}
      {nav("cards", "Flashcards", <Layers {...I} />)}
      <div className="tree">
        {t.notebooks.map((n) => {
          const kids = t.kids.get(book(n.id)) ?? [], isOpen = openSet.has(book(n.id));
          return (
            <section key={n.id}>
              <div className={`row book ${drop?.id === book(n.id) ? "drop-into" : ""}`} onContextMenu={(e) => { e.preventDefault(); setMenu({ rect: new DOMRect(e.clientX, e.clientY, 0, 0), book: n }); }}
                onDragOver={(e) => { if (drag.current) { e.preventDefault(); if (drop?.id !== book(n.id)) setDrop({ id: book(n.id), where: "into" }); } }}
                onDrop={async (e) => { e.preventDefault(); const id = drag.current; drag.current = null; setDrop(null); if (id) { await attempt(api(`/docs/${id}/move`, "POST", { notebookId: n.id, parentId: null })); await loadTree(); setOpen(book(n.id), true); } }}>
                <button type="button" className={`twist ${isOpen ? "is-open" : ""}`} aria-label={isOpen ? "Collapse" : "Expand"} onClick={() => setOpen(book(n.id), !isOpen)}><ChevronRight size={14} /></button>
                {rename === book(n.id) ? <input className="rename" autoFocus defaultValue={n.name} aria-label="New name" onFocus={(e) => e.target.select()} onKeyDown={(e) => e.key === "Enter" && e.currentTarget.blur()} onBlur={async (e) => { setRename(null); await attempt(api(`/notebooks/${n.id}`, "PATCH", { name: e.target.value })); await loadTree(); }} />
                  : <button type="button" className="name" onClick={() => setOpen(book(n.id), !isOpen)}>{n.icon && <DocIcon icon={n.icon} size={15} />}<span>{n.name}</span></button>}
                <span className="row-tools">
                  <button type="button" aria-label={`More for ${n.name}`} onClick={(e) => setMenu({ rect: e.currentTarget.getBoundingClientRect(), book: n })}><MoreHorizontal size={15} /></button>
                  <button type="button" aria-label={`New note in ${n.name}`} onClick={() => { setOpen(book(n.id), true); void newDoc({ notebookId: n.id }); }}><Plus size={15} /></button>
                </span>
              </div>
              {isOpen && <ul role="tree" aria-label={n.name}>{kids.map((d) => row(d, 1))}{!kids.length && <li className="none">No notes yet</li>}</ul>}
            </section>
          );
        })}
        <button type="button" className="nav is-quiet" onClick={async () => { const x = await attempt(api<{ id: string }>("/notebooks", "POST", { name: "New notebook" })); if (x) { await loadTree(); setOpen(book(x.id), true); setRename(book(x.id)); } }}><Plus {...I} />New notebook</button>
      </div>
      <div className="side-foot">
        {nav("import", "Import", <Download {...I} />)}
        {nav("export", "Export to Google Drive", <CloudUpload {...I} />, () => { go("export?go"); })}
        <div className="foot-row">{nav("trash", "Trash", <Trash2 {...I} />)}{nav("settings", "Settings", <Settings2 {...I} />)}</div>
      </div>
      {menu && <Popup rect={menu.rect} onClose={() => setMenu(null)} className="menu" side="right">
        {menu.doc ? <>
          <button type="button" onClick={() => { setPref({ split: menu.doc!.id }); setMenu(null); }}><span className="menu-label">Open beside</span><span className="menu-hint">Alt click</span></button>
          <button type="button" onClick={() => { setRename(menu.doc!.id); setMenu(null); }}><span className="menu-label">Rename</span></button>
          <button type="button" onClick={() => { void newDoc({ parentId: menu.doc!.id }); setMenu(null); }}><span className="menu-label">New note inside</span></button>
          <a href={`/api/docs/${menu.doc.id}/markdown`} download onClick={() => setMenu(null)}><span className="menu-label">Download as Markdown</span></a>
          <button type="button" className="danger" onClick={() => { void deleteDoc(menu.doc!.id); setMenu(null); }}><span className="menu-label">Move to trash</span></button>
        </> : <>
          <button type="button" onClick={() => { setRename(book(menu.book!.id)); setMenu(null); }}><span className="menu-label">Rename</span></button>
          <button type="button" className="danger" disabled={t.notebooks.length < 2} onClick={async () => { const b = menu.book!; setMenu(null); await attempt(api(`/notebooks/${b.id}`, "DELETE")); await loadTree(); toast(`Removed “${b.name}”. Its notes are in the trash.`); if (!tree.get().byId.has(route.get().id ?? "")) go("home"); }}><span className="menu-label">Remove, and trash its notes</span></button>
        </>}
      </Popup>}
    </aside>
  );
}

export const Logo = () => (
  <svg viewBox="0 0 24 24" width="21" height="21" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" aria-hidden="true">
    <path d="M12 12 5.5 6M12 12l7-4.5M12 12l-3.5 7M12 12l5.5 5.5" /><circle cx="12" cy="12" r="2.6" fill="currentColor" stroke="none" />
    <circle cx="4.8" cy="5.4" r="1.7" fill="currentColor" stroke="none" /><circle cx="19.6" cy="7" r="1.9" fill="currentColor" stroke="none" /><circle cx="8.1" cy="19.8" r="1.5" fill="currentColor" stroke="none" /><circle cx="18.2" cy="18.2" r="1.3" fill="currentColor" stroke="none" />
  </svg>
);
