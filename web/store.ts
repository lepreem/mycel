import { useEffect, useMemo, useState, useSyncExternalStore } from "react";
import { bus } from "./bus";

export type DocMeta = { id: string; notebookId: string; parentId: string | null; title: string; icon: string; sort: number; created: string; updated: string; words: number };
export type Notebook = { id: string; name: string; icon: string };
export type Hit = { id: string; type: string; subtype: string; content: string; docId: string; title: string; icon: string; hpath: string };

export class ApiError extends Error { constructor(public status: number, message: string, public data: any) { super(message); } }
export async function api<T = any>(path: string, method = "GET", body?: unknown): Promise<T> {
  let r: Response;
  try {
    r = await fetch("/api" + path, { method, ...(body === undefined ? {} : body instanceof Blob ? { body } : { headers: { "content-type": "application/json" }, body: JSON.stringify(body) }) });
  } catch { throw new ApiError(0, "Mycel's server isn't running. Start it again in your terminal.", null); }
  const data = await r.json().catch(() => null);
  if (!r.ok) throw new ApiError(r.status, data?.error ?? `Request failed (${r.status})`, data);
  return data as T;
}

/** This tab. Lets it ignore news of its own saves. */
export const CLIENT = Math.random().toString(36).slice(2);

/* ---------- a tiny store ---------- */

function store<T>(value: T) {
  const subs = new Set<() => void>();
  return {
    get: () => value,
    set(next: T) { value = next; subs.forEach((s) => s()); },
    use: () => useSyncExternalStore((s) => { subs.add(s); return () => subs.delete(s); }, () => value),
  };
}

export type Tree = { notebooks: Notebook[]; docs: DocMeta[]; byId: Map<string, DocMeta>; kids: Map<string, DocMeta[]> };
/** Key for a notebook in `kids` and in the open/closed list. SiYuan can give a notebook and a note in it the same id. */
export const book = (id: string) => "book:" + id;
export const tree = store<Tree>({ notebooks: [], docs: [], byId: new Map(), kids: new Map() });
export async function loadTree() {
  const t = await api<{ notebooks: Notebook[]; docs: DocMeta[] }>("/tree");
  const kids = new Map<string, DocMeta[]>();
  for (const d of t.docs) { const k = d.parentId ?? book(d.notebookId); const l = kids.get(k); if (l) l.push(d); else kids.set(k, [d]); }
  tree.set({ ...t, byId: new Map(t.docs.map((d) => [d.id, d])), kids });
}

export type Toast = { id: number; text: string; bad?: boolean; action?: { label: string; run: () => void } };
export const toasts = store<Toast[]>([]);
export function toast(text: string, opts: Partial<Toast> = {}) {
  const t = { id: Math.random(), text, ...opts };
  toasts.set([...toasts.get().slice(-3), t]);
  setTimeout(() => toasts.set(toasts.get().filter((x) => x !== t)), opts.action || opts.bad ? 8000 : 3500);
}
/** Runs something and says so if it fails. */
export const attempt = async <T,>(p: Promise<T>): Promise<T | undefined> => { try { return await p; } catch (e) { toast(e instanceof Error ? e.message : String(e), { bad: true }); } };

/* ---------- live updates ---------- */

export function connect() {
  const es = new EventSource("/api/events");
  let timer = 0;
  es.onmessage = (m) => {
    const e = JSON.parse(m.data);
    if (e.type === "tree") { clearTimeout(timer); timer = window.setTimeout(() => void loadTree().catch(() => {}), 60); }
    bus.emit("server:" + e.type, e);
  };
  let lost = false;
  es.onerror = () => { lost = true; };
  es.onopen = () => { if (lost) { lost = false; void loadTree(); } };
}

/* ---------- where we are ---------- */

export type Route = { view: string; id?: string; params: URLSearchParams };
const parse = (): Route => {
  const [path = "", q = ""] = location.hash.replace(/^#\/?/, "").split("?");
  const [view, id] = path.split("/");
  return { view: view || "home", id, params: new URLSearchParams(q) };
};
export const route = store<Route>(parse());
addEventListener("hashchange", () => route.set(parse()));
export const go = (to: string) => { location.hash = "#/" + to; };
export const openDoc = (id: string, block?: string) => go(`d/${id}${block && block !== id ? `?b=${block}` : ""}`);
/** Opens whatever an id points at: a note, or a block inside one. */
export async function openId(id: string, side = false) {
  const docId = tree.get().byId.has(id) ? id : (await attempt(api<{ docId: string }>(`/blocks/${id}`)))?.docId;
  if (!docId) return;
  if (side) settings.set({ ...settings.get(), split: docId }); else openDoc(docId, id);
}

/* ---------- preferences (this browser only) ---------- */

export type Settings = { theme: "system" | "light" | "dark"; font: "sans" | "serif"; wide: boolean; sidebar: boolean; panel: string | null; split: string | null; open: string[] };
const defaults: Settings = { theme: "system", font: "sans", wide: false, sidebar: true, panel: "links", split: null, open: [] };
const read = (): Settings => { try { return { ...defaults, ...JSON.parse(localStorage.getItem("mycel") ?? "{}"), split: null }; } catch { return defaults; } };
export const settings = store<Settings>(read());
export const setPref = (p: Partial<Settings>) => {
  settings.set({ ...settings.get(), ...p });
  try { localStorage.setItem("mycel", JSON.stringify(settings.get())); } catch {}
  applyTheme();
};
const darkMq = matchMedia("(prefers-color-scheme: dark)");
export const isDark = () => { const t = settings.get().theme; return t === "dark" || (t === "system" && darkMq.matches); };
export function applyTheme() {
  document.documentElement.dataset.theme = isDark() ? "dark" : "light";
  document.documentElement.dataset.font = settings.get().font;
  bus.emit("theme");
}
darkMq.addEventListener("change", applyTheme);

/* ---------- hooks ---------- */

export function useApi<T>(path: string | null, deps: unknown[] = []) {
  const [s, set] = useState<{ data?: T; error?: string; path?: string | null }>({});
  const [n, bump] = useState(0);
  useEffect(() => {
    if (!path) return;
    let live = true;
    api<T>(path).then((data) => live && set({ data, path }), (e) => live && set({ error: e.message, path }));
    return () => { live = false; };
  }, [path, n, ...deps]);
  const reload = useMemo(() => () => bump((x) => x + 1), []);
  return { data: s.data, error: s.error, reload, stale: s.path !== path };
}

export async function newDoc(where: { parentId?: string | null; notebookId?: string; title?: string; content?: unknown } = {}, open = true) {
  const t = tree.get(), here = route.get().view === "d" ? t.byId.get(route.get().id!) : undefined;
  const target = where.parentId || where.notebookId ? where : { ...where, notebookId: here?.notebookId ?? t.notebooks.find((n) => n.name !== "Journal")?.id ?? t.notebooks[0]?.id, parentId: here?.parentId ?? null };
  const r = await attempt(api<{ id: string }>("/docs", "POST", target));
  if (!r) return null;
  await loadTree();
  if (open) { bus.emit("focus-title", r.id); go(`d/${r.id}?new`); }
  return r.id;
}
export async function deleteDoc(id: string) {
  const d = tree.get().byId.get(id);
  const r = await attempt(api<{ count: number }>(`/docs/${id}`, "DELETE"));
  if (!r) return;
  if (route.get().id === id) go(d?.parentId ? `d/${d.parentId}` : "home");
  toast(r.count > 1 ? `Moved “${d?.title}” and ${r.count - 1} inside it to the trash` : `Moved “${d?.title}” to the trash`, { action: { label: "Undo", run: async () => { await attempt(api(`/docs/${id}/restore`, "POST")); openDoc(id); } } });
}
export async function openDaily(d = new Date()) {
  const day = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
  const r = await attempt(api<{ id: string }>("/daily", "POST", { day }));
  if (r) { await loadTree(); openDoc(r.id); }
}

/** Running as the desktop app instead of in a browser. */
export const desktop = /Electron\//.test(navigator.userAgent);
export const mod = /Mac|iPhone|iPad/.test(navigator.platform) ? "⌘" : "Ctrl ";
export const fmtDate = (s: string) => {
  const d = new Date(+s.slice(0, 4), +s.slice(4, 6) - 1, +s.slice(6, 8), +s.slice(8, 10), +s.slice(10, 12)), mins = (Date.now() - +d) / 60000;
  if (mins < 1) return "just now";
  if (mins < 60) return `${Math.floor(mins)} min ago`;
  if (mins < 60 * 24 && d.getDate() === new Date().getDate()) return d.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
  return d.toLocaleDateString([], { day: "numeric", month: "short", ...(d.getFullYear() === new Date().getFullYear() ? {} : { year: "numeric" }) });
};
export const plural = (n: number, one: string, many = one + "s") => `${n.toLocaleString()} ${n === 1 ? one : many}`;
export const fmtSize = (b: number) => (b < 1e6 ? `${Math.max(1, Math.round(b / 1e3))} KB` : b < 1e9 ? `${(b / 1e6).toFixed(1)} MB` : `${(b / 1e9).toFixed(2)} GB`);
