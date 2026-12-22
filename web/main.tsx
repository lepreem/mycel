import "katex/dist/katex.min.css";
import "@fontsource-variable/hanken-grotesk/index.css";
import "@fontsource-variable/bricolage-grotesque/index.css";
import "@fontsource-variable/jetbrains-mono/index.css";
import "./styles.css";
import { PanelLeftOpen, PanelRightOpen, X } from "lucide-react";
import { Component, useEffect, useRef, useState, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import type { PMNode } from "../shared/pm";
import { bus } from "./bus";
import "./editor/embeds";
import { FloatingEditors, Popup } from "./editor/menus";
import { NoteView, Preview } from "./editor/NoteEditor";
import { LANGUAGES } from "./editor/schema";
import { GraphView } from "./Graph";
import { Palette } from "./Palette";
import { loadPreamble, PreambleView } from "./preamble";
import { SidePanel } from "./SidePanel";
import { Sidebar } from "./Sidebar";
import { api, applyTheme, connect, desktop, go, loadTree, newDoc, openDaily, route, setPref, settings, toasts, tree } from "./store";
import { DocIcon } from "./ui";
import { Cards, Export, Home, Import, SettingsView, Trash } from "./views";

class Safe extends Component<{ children: ReactNode; resetKey: string }, { error: Error | null; key: string }> {
  state = { error: null as Error | null, key: this.props.resetKey };
  static getDerivedStateFromError(error: Error) { return { error }; }
  static getDerivedStateFromProps(p: { resetKey: string }, s: { key: string }) { return p.resetKey !== s.key ? { error: null, key: p.resetKey } : null; }
  render() {
    return this.state.error ? <div className="empty"><h1>This page broke</h1><p>Your notes are safe on disk. {this.state.error.message}</p><button type="button" className="btn" onClick={() => location.reload()}>Reload</button></div> : this.props.children;
  }
}

/** Hold the pointer over a link to peek at what it leads to. */
function Peek() {
  const [p, setP] = useState<{ rect: DOMRect; title: string; icon: string; content: PMNode } | null>(null);
  useEffect(() => {
    let t = 0, over: Element | null = null;
    const move = (e: PointerEvent) => {
      const el = e.target as Element, ref = el.closest?.(".ref:not(.is-missing)");
      if (el.closest?.(".peek")) { clearTimeout(t); return; }
      if (ref === over) return;
      over = ref ?? null;
      clearTimeout(t);
      if (!ref) { t = window.setTimeout(() => setP(null), 180); return; }
      t = window.setTimeout(async () => {
        const b = await api<any>(`/blocks/${ref.getAttribute("data-ref")}`).catch(() => null);
        if (b && over === ref && ref.isConnected) setP({ rect: ref.getBoundingClientRect(), title: b.title, icon: b.icon, content: b.content });
      }, 380);
    };
    const hide = () => { clearTimeout(t); over = null; setP(null); };
    document.addEventListener("pointermove", move); addEventListener("hashchange", hide); addEventListener("keydown", hide);
    return () => { document.removeEventListener("pointermove", move); removeEventListener("hashchange", hide); removeEventListener("keydown", hide); };
  }, []);
  return p && <Popup rect={p.rect} onClose={() => setP(null)} className="peek"><div className="link-title"><DocIcon icon={p.icon} size={14} />{p.title}</div><Preview content={p.content} /></Popup>;
}

function App() {
  const r = route.use(), s = settings.use(), t = tree.use();
  const [ready, setReady] = useState(false), [error, setError] = useState(""), [bumped, bump] = useState(0);
  const main = useRef<HTMLElement>(null);
  useEffect(() => { applyTheme(); connect(); Promise.all([loadTree(), loadPreamble()]).then(() => setReady(true), (e) => setError(e.message)); return bus.on("reload-note", () => bump((n) => n + 1)); }, []);
  useEffect(() => {
    const k = (e: KeyboardEvent) => {
      if (!(e.metaKey || e.ctrlKey)) return;
      if (e.key === "\\") { e.preventDefault(); setPref({ sidebar: !settings.get().sidebar }); }
      if (e.key.toLowerCase() === "s") e.preventDefault(); // saving is automatic
    };
    addEventListener("keydown", k);
    return () => removeEventListener("keydown", k);
  }, []);
  // Menu items of the desktop app.
  useEffect(() => {
    const run = (e: Event) => { const c = (e as CustomEvent<string>).detail; if (c === "new") void newDoc(); else if (c === "today") void openDaily(); else if (c === "search") bus.emit("palette", ""); else go(c); };
    addEventListener("mycel-menu", run);
    return () => removeEventListener("mycel-menu", run);
  }, []);
  // On a phone the side panels cover the page, so choosing something closes them.
  useEffect(() => { if (innerWidth < 760) setPref({ sidebar: false, panel: null }); main.current?.scrollTo(0, 0); if (r.view !== "d") document.title = "Mycel"; }, [r.view, r.id]);
  if (error) return <div className="empty"><h1>Can't reach your notes</h1><p>{error}</p><button type="button" className="btn" onClick={() => location.reload()}>Try again</button></div>;
  if (!ready) return null;
  const views: Record<string, ReactNode> = { home: <Home />, graph: <GraphView />, cards: <Cards />, import: <Import />, export: <Export />, trash: <Trash />, settings: <SettingsView />, preamble: <PreambleView /> };
  const isNote = r.view === "d" && !!r.id, split = s.split && s.split !== r.id && t.byId.has(s.split) ? s.split : null;
  return (
    <div className={`app ${s.sidebar ? "has-side" : ""}`}>
      <div className="titlebar" />
      {s.sidebar && <><Sidebar /><button type="button" className="scrim" aria-label="Close sidebar" onClick={() => setPref({ sidebar: false })} /></>}
      {!s.sidebar && <button type="button" className="icon-btn show-side" aria-label="Show sidebar" onClick={() => setPref({ sidebar: true })}><PanelLeftOpen size={18} /></button>}
      <main ref={main} className={r.view === "graph" ? "is-graph" : ""}><Safe resetKey={`${r.view}/${r.id}`}>{isNote ? <NoteView key={r.id! + bumped} id={r.id!} block={r.params.get("b") ?? undefined} isNew={r.params.has("new")} pane="main" /> : views[r.view] ?? <div className="empty"><p>There's nothing here.</p><button type="button" className="btn" onClick={() => go("home")}>Go home</button></div>}</Safe></main>
      {split && <section className="split" aria-label="Side note"><Safe resetKey={split}><NoteView key={split} id={split} pane="split" /></Safe></section>}
      {isNote && (s.panel ? <SidePanel id={r.id!} /> : <button type="button" className="icon-btn show-panel" aria-label="Show links and outline" onClick={() => setPref({ panel: "links" })}><PanelRightOpen size={18} /></button>)}
      <Palette /><FloatingLayer /><Toasts />
      <datalist id="languages">{LANGUAGES.map((l) => <option key={l} value={l} />)}</datalist>
    </div>
  );
}

const FloatingLayer = () => <><FloatingEditors /><Peek /></>;

function Toasts() {
  const list = toasts.use();
  return <div className="toasts" role="status">{list.map((t) => <div key={t.id} className={t.bad ? "is-bad" : ""}><span>{t.text}</span>{t.action && <button type="button" onClick={() => { toasts.set(toasts.get().filter((x) => x !== t)); t.action!.run(); }}>{t.action.label}</button>}<button type="button" aria-label="Dismiss" onClick={() => toasts.set(toasts.get().filter((x) => x !== t))}><X size={14} /></button></div>)}</div>;
}

if (desktop && navigator.platform.startsWith("Mac")) document.documentElement.classList.add("is-mac-app");
createRoot(document.getElementById("root")!).render(<Safe resetKey=""><App /></Safe>);
