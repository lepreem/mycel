import { CalendarDays, CloudUpload, Download, FilePlus2, Heading, Layers, Moon, Orbit, Search, Shuffle, Sigma, Text } from "lucide-react";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { bus } from "./bus";
import { api, go, isDark, newDoc, openDaily, openDoc, setPref, tree, type Hit } from "./store";
import { DocIcon } from "./ui";

type Entry = { key: string; icon: ReactNode; label: string; hint?: string; run: (side: boolean) => void };

function Mark({ text, q }: { text: string; q: string }) {
  const words = q.split(/\s+/).filter((w) => w && !w.startsWith("#")).map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
  if (!words.length) return <>{text}</>;
  return <>{text.split(new RegExp(`(${words.join("|")})`, "gi")).map((s, i) => (i % 2 ? <mark key={i}>{s}</mark> : s))}</>;
}

export function Palette() {
  const [open, setOpen] = useState(false), [q, setQ] = useState(""), [hits, setHits] = useState<Hit[]>([]), [at, setAt] = useState(0);
  const ref = useRef<HTMLDialogElement>(null), list = useRef<HTMLDivElement>(null);
  const t = tree.use();
  useEffect(() => {
    const off = bus.on("palette", (text: string) => { setQ(text ?? ""); setOpen(true); });
    const key = (e: KeyboardEvent) => { if ((e.metaKey || e.ctrlKey) && !e.shiftKey && !e.altKey && /^[kp]$/i.test(e.key)) { e.preventDefault(); setQ(""); setOpen((o) => !o); } };
    addEventListener("keydown", key);
    return () => { off(); removeEventListener("keydown", key); };
  }, []);
  useEffect(() => { if (open) ref.current?.showModal(); else ref.current?.close(); }, [open]);
  useEffect(() => {
    if (!open || !q.trim()) return setHits([]);
    let live = true;
    const timer = setTimeout(() => api<Hit[]>(`/search?q=${encodeURIComponent(q)}`).then((h) => live && setHits(h), () => {}), 90);
    return () => { live = false; clearTimeout(timer); };
  }, [q, open]);
  useEffect(() => setAt(0), [q, hits]);

  const I = { size: 17, strokeWidth: 1.8 };
  const commands: Entry[] = [
    { key: "c-new", icon: <FilePlus2 {...I} />, label: "New note", run: () => void newDoc() },
    { key: "c-today", icon: <CalendarDays {...I} />, label: "Today's note", run: () => void openDaily() },
    { key: "c-graph", icon: <Orbit {...I} />, label: "Open graph", run: () => go("graph") },
    { key: "c-cards", icon: <Layers {...I} />, label: "Review flashcards", run: () => go("cards") },
    { key: "c-random", icon: <Shuffle {...I} />, label: "Open a random note", run: () => { const d = t.docs[Math.floor(Math.random() * t.docs.length)]; if (d) openDoc(d.id); } },
    { key: "c-theme", icon: <Moon {...I} />, label: "Switch between light and dark", run: () => setPref({ theme: isDark() ? "light" : "dark" }) },
    { key: "c-preamble", icon: <Sigma {...I} />, label: "LaTeX preamble", run: () => go("preamble") },
    { key: "c-import", icon: <Download {...I} />, label: "Import notes", run: () => go("import") },
    { key: "c-drive", icon: <CloudUpload {...I} />, label: "Export to Google Drive", run: () => go("export?go") },
  ];
  const s = q.trim().toLowerCase();
  const entries: Entry[] = !s
    ? [...[...t.docs].sort((a, b) => b.updated.localeCompare(a.updated)).slice(0, 6).map((d): Entry => ({ key: d.id, icon: <DocIcon icon={d.icon} />, label: d.title, hint: "recent", run: (side) => (side ? setPref({ split: d.id }) : openDoc(d.id)) })), ...commands]
    : [
        ...hits.map((h): Entry => ({ key: h.id, icon: h.type === "d" ? <DocIcon icon={h.icon} /> : h.type === "h" ? <Heading {...I} /> : <Text {...I} />, label: h.type === "d" ? h.title : h.content, hint: h.type === "d" ? h.hpath.split("/").slice(1, -1).join(" / ") : h.title, run: (side) => (side ? setPref({ split: h.docId }) : openDoc(h.docId, h.id)) })),
        ...commands.filter((c) => c.label.toLowerCase().includes(s)),
        ...(s.startsWith("#") ? [] : [{ key: "new", icon: <FilePlus2 {...I} />, label: `Create “${q.trim()}”`, run: () => void newDoc({ title: q.trim() }) }]),
      ];
  const run = (e: Entry | undefined, side = false) => { if (e) { setOpen(false); e.run(side); } };
  useEffect(() => { list.current?.children[at]?.scrollIntoView({ block: "nearest" }); }, [at]);
  return (
    <dialog ref={ref} className="palette" aria-label="Search" onClose={() => setOpen(false)} onPointerDown={(e) => e.target === ref.current && setOpen(false)}>
      {open && <div className="palette-body">
        <div className="palette-in"><Search size={18} /><input autoFocus value={q} placeholder="Search notes, #tags, or type a command" aria-label="Search" spellCheck={false} onChange={(e) => setQ(e.target.value)}
          onKeyDown={(e) => { if (e.nativeEvent.isComposing) return; if (e.key === "ArrowDown") { e.preventDefault(); setAt((a) => Math.min(entries.length - 1, a + 1)); } else if (e.key === "ArrowUp") { e.preventDefault(); setAt((a) => Math.max(0, a - 1)); } else if (e.key === "Enter") { e.preventDefault(); run(entries[at], e.altKey); } }} /></div>
        <div className="palette-list menu" role="listbox" ref={list}>
          {entries.map((e, i) => <button key={e.key} type="button" role="option" aria-selected={i === at} className={i === at ? "is-on" : ""} onPointerMove={() => i !== at && setAt(i)} onClick={(ev) => run(e, ev.altKey)}>{e.icon}<span className="menu-label"><Mark text={e.label} q={q} /></span>{e.hint && <span className="menu-hint">{e.hint}</span>}</button>)}
        </div>
        <footer><span><kbd>↵</kbd> open</span><span><kbd>Alt ↵</kbd> open beside</span><span><kbd>Esc</kbd> close</span></footer>
      </div>}
    </dialog>
  );
}
