import { Check, FolderOpen, Shuffle, Sparkles, Undo2 } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import type { PMNode } from "../shared/pm";
import type { DriveJob } from "../server/drive";
import type { Report } from "../server/import/siyuan";
import { bus } from "./bus";
import { Preview } from "./editor/NoteEditor";
import { api, ApiError, attempt, desktop, fmtDate, fmtSize, go, loadTree, newDoc, openDaily, openDoc, plural, route, setPref, settings, toast, useApi } from "./store";
import { DocIcon } from "./ui";

/* ---------- home ---------- */

type Card = { id: string; title: string; icon: string; hpath: string; created: string; updated: string; words: number; preview?: string };
type HomeData = { recent: Card[]; onThisDay: Card[]; collision: Card[]; due: number; stats: { notes: number; words: number; links: number }; activity: { day: string; saves: number }[] };

export function Home() {
  const { data, reload } = useApi<HomeData>("/home");
  if (!data) return <div className="page" />;
  const h = new Date().getHours();
  const [a, b] = data.collision;
  return (
    <div className="page home">
      <h1>{h < 5 ? "Still up" : h < 12 ? "Good morning" : h < 18 ? "Good afternoon" : "Good evening"}</h1>
      <p className="lede">{plural(data.stats.notes, "note")}, {plural(data.stats.words, "word")}, {plural(data.stats.links, "link")} between them.</p>
      <div className="actions">
        <button type="button" className="btn is-main" onClick={() => void openDaily()}>Write today's note</button>
        <button type="button" className="btn" onClick={() => void newDoc()}>New note</button>
        {data.due > 0 && <button type="button" className="btn" onClick={() => go("cards")}>Review {plural(data.due, "card")}</button>}
        {data.stats.notes < 3 && <button type="button" className="btn" onClick={() => go("import")}>Import from SiYuan</button>}
      </div>
      <section><h2>Recent</h2><ul className="doc-list">{data.recent.map((d) => <Row key={d.id} d={d} meta={fmtDate(d.updated)} />)}</ul></section>
      {data.onThisDay.length > 0 && <section><h2>On this day</h2><ul className="doc-list">{data.onThisDay.map((d) => <Row key={d.id} d={d} meta={d.created.slice(0, 4)} />)}</ul></section>}
      {a && b && <section className="collide">
        <h2>Collision</h2>
        <p>Two notes with nothing in common, so far. What connects them?</p>
        <div className="pair">{[a, b].map((c) => <button key={c.id} type="button" onClick={() => openDoc(c.id)}><b><DocIcon icon={c.icon} /> {c.title}</b><span>{c.preview?.slice(0, 220)}</span></button>)}</div>
        <div className="actions">
          <button type="button" className="btn" onClick={() => void newDoc({ title: `${a.title} × ${b.title}`.slice(0, 120), content: { type: "doc", content: [{ type: "paragraph", content: [ref(a), { type: "text", text: " and " }, ref(b), { type: "text", text: " have this in common: " }] }] } })}><Sparkles size={15} /> Write the link</button>
          <button type="button" className="btn" onClick={reload}><Shuffle size={15} /> Another pair</button>
        </div>
      </section>}
      <Activity days={data.activity} />
    </div>
  );
}
const ref = (c: Card) => ({ type: "blockRef", attrs: { id: c.id, label: c.title, dynamic: true } });
const Row = ({ d, meta }: { d: Card; meta: string }) => <li><button type="button" onClick={() => openDoc(d.id)}><DocIcon icon={d.icon} /><span>{d.title}</span><small>{d.hpath.split("/").slice(1, -1).join(" / ")}</small><time>{meta}</time></button></li>;

function Activity({ days }: { days: { day: string; saves: number }[] }) {
  const by = new Map(days.map((d) => [d.day, d.saves]));
  if (days.length < 2) return null;
  const cells: { key: string; label: string; n: number }[] = [], start = new Date();
  start.setDate(start.getDate() - 26 * 7 - start.getDay());
  for (const d = start; d <= new Date(); d.setDate(d.getDate() + 1)) {
    const key = `${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, "0")}${String(d.getDate()).padStart(2, "0")}`, n = by.get(key) ?? 0;
    cells.push({ key, n, label: `${d.toLocaleDateString([], { day: "numeric", month: "long" })}: ${n ? plural(n, "save") : "nothing written"}` });
  }
  const top = Math.max(...cells.map((c) => c.n), 1);
  return <section><h2>Writing days</h2><div className="heat" role="img" aria-label={`You wrote on ${days.length} days`}>{cells.map((c) => <i key={c.key} title={c.label} data-l={c.n ? Math.min(4, 1 + Math.floor((Math.sqrt(c.n) / Math.sqrt(top)) * 3.99)) : 0} />)}</div></section>;
}

/* ---------- flashcards ---------- */

type Next = { card: { id: string; docId: string; title: string; icon: string; type: string; content: PMNode; intervals: number[] } | null; left: number; total: number; next: string | null };
const inTime = (ms: number) => { const m = ms / 60000; return m < 60 ? `${Math.max(1, Math.round(m))} min` : m < 60 * 24 ? `${Math.round(m / 60)} h` : m < 60 * 24 * 60 ? plural(Math.round(m / 1440), "day") : `${Math.round(m / 43800)} mo`; };

export function Cards() {
  const { data, reload, error } = useApi<Next>("/cards/next");
  const [shown, setShown] = useState(false), [done, setDone] = useState(0);
  const busy = useRef(false);
  const card = data?.card;
  useEffect(() => setShown(false), [data]);
  const rate = useCallback(async (r: number) => { if (!card || busy.current) return; busy.current = true; await attempt(api(`/cards/${card.id}/review`, "POST", { rating: r })); setDone((d) => d + 1); reload(); busy.current = false; }, [card]);
  useEffect(() => {
    const k = (e: KeyboardEvent) => { if (document.querySelector("dialog[open]") || !card) return; if (!shown && (e.key === " " || e.key === "Enter")) { e.preventDefault(); setShown(true); } else if (shown && /^[1-4]$/.test(e.key)) void rate(+e.key); else if (shown && e.key === " ") { e.preventDefault(); void rate(3); } };
    addEventListener("keydown", k);
    return () => removeEventListener("keydown", k);
  }, [card, shown, rate]);
  if (error) return <div className="empty"><p>{error}</p></div>;
  if (!data) return <div className="page" />;
  if (!card) return (
    <div className="empty">
      <h1>{data.total ? "All caught up" : "No flashcards yet"}</h1>
      <p>{data.total ? `${done ? `You reviewed ${plural(done, "card")}. ` : ""}${data.next ? `The next one is due in ${inTime(+new Date(data.next) - Date.now())}.` : ""}` : "Click the dots beside any block and choose “Make a flashcard”. Highlight words to hide them. A heading or a list item hides everything under it."}</p>
    </div>
  );
  const cloze = JSON.stringify(card.content).includes('"type":"highlight"');
  return (
    <div className="page cards">
      <p className="lede">{plural(data.left, "card")} left</p>
      <div className={`flash-card ${shown ? "is-shown" : ""} ${cloze ? "is-cloze" : "is-front-back"}`}>
        <button type="button" className="link-title" onClick={() => openDoc(card.docId, card.id)}><DocIcon icon={card.icon} size={14} />{card.title}</button>
        <Preview content={card.content} />
      </div>
      {shown ? <div className="rates">{["Again", "Hard", "Good", "Easy"].map((l, i) => <button key={l} type="button" className="btn" onClick={() => void rate(i + 1)}><b>{l}</b><span>{inTime(card.intervals[i]!)}</span><kbd>{i + 1}</kbd></button>)}</div>
        : <button type="button" className="btn is-main" onClick={() => setShown(true)}>Show answer <kbd>Space</kbd></button>}
    </div>
  );
}

/* ---------- import ---------- */

type Result = { kind: "siyuan"; report: Report } | { kind: "markdown"; report: { notebook: string; created: number; folders: number; assets: { copied: number; missing: string[] } } };

export function Import() {
  const found = useApi<{ workspaces: string[] }>("/import/found");
  const [busy, setBusy] = useState<{ stage: string; done: number; total: number } | null>(null);
  const [result, setResult] = useState<Result | null>(null);
  const [error, setError] = useState(""), [over, setOver] = useState(false), [path, setPath] = useState("");
  useEffect(() => bus.on("server:import", (e) => setBusy((b) => (b ? e : b))), []);
  const run = async (label: string, p: () => Promise<Result>) => {
    setBusy({ stage: label, done: 0, total: 0 }); setError(""); setResult(null);
    try { setResult(await p()); await loadTree(); } catch (e) { setError(e instanceof Error ? e.message : String(e)); } finally { setBusy(null); }
  };
  const files = async (list: FileList | File[]) => { for (const f of [...list]) { if (!/\.zip$/i.test(f.name)) { setError(`${f.name} isn't a zip. Drop the .zip SiYuan gave you.`); continue; } await run(`Reading ${f.name}`, () => api<Result>(`/import/upload?name=${encodeURIComponent(f.name)}`, "POST", f)); } };
  const fromPath = (p: string) => run(`Reading ${p}`, () => api<Result>("/import/path", "POST", { path: p }));

  return (
    <div className="page">
      <h1>Import</h1>
      <p className="lede">Bring your SiYuan notes over. SiYuan's own files are only read, never changed.</p>
      {busy ? <div className="progress" role="status"><p>{busy.stage}</p><progress {...(busy.total ? { value: busy.done, max: busy.total } : {})} />{busy.total > 0 && <span>{busy.done.toLocaleString()} of {busy.total.toLocaleString()}</span>}</div> : <>
        {(found.data?.workspaces ?? []).map((w) => <div key={w} className="found"><FolderOpen size={20} /><div><b>Found SiYuan on this computer</b><span>{w}</span></div><button type="button" className="btn is-main" onClick={() => void fromPath(w)}>Import everything</button></div>)}
        <label className={`dropzone ${over ? "is-over" : ""}`} onDragOver={(e) => { e.preventDefault(); setOver(true); }} onDragLeave={() => setOver(false)} onDrop={(e) => { e.preventDefault(); setOver(false); void files(e.dataTransfer.files); }}>
          <input type="file" accept=".zip" multiple onChange={(e) => { if (e.target.files?.length) void files(e.target.files); e.target.value = ""; }} />
          <b>Drop your SiYuan export here, or click to choose it</b>
          <span>In SiYuan: Settings → Export → Export Data. Or a notebook's menu → Export → SiYuan .sy.zip. Zips of Markdown files work too.</span>
        </label>
        <form className="path" onSubmit={(e) => { e.preventDefault(); if (path.trim()) void fromPath(path); }}><input value={path} onChange={(e) => setPath(e.target.value)} placeholder="Or a folder on this computer, like ~/SiYuan" aria-label="Folder path" spellCheck={false} /><button type="submit" className="btn" disabled={!path.trim()}>Import folder</button></form>
      </>}
      {error && <p className="error" role="alert">{error}</p>}
      {result?.kind === "markdown" && <div className="report"><h2><Check size={20} /> Imported {plural(result.report.created, "note")} into “{result.report.notebook}”</h2><p>{plural(result.report.assets.copied, "file")} copied.{result.report.assets.missing.length > 0 && ` ${plural(result.report.assets.missing.length, "picture")} couldn't be found in the zip.`}</p></div>}
      {result?.kind === "siyuan" && <SiyuanReport r={result.report} />}
    </div>
  );
}

function SiyuanReport({ r }: { r: Report }) {
  const exact = r.audit.checked - r.audit.differing.length;
  const List = ({ title, items }: { title: string; items: string[] }) => items.length ? <details><summary>{title} ({items.length})</summary><ul>{items.slice(0, 200).map((x, i) => <li key={i}>{x}</li>)}</ul></details> : null;
  return (
    <div className="report">
      <h2><Check size={20} /> {r.created ? `Imported ${plural(r.created, "note")}` : r.updated ? `Updated ${plural(r.updated, "note")}` : "Everything was already here"}</h2>
      <dl>
        <div><dt>Text check</dt><dd>{exact === r.audit.checked ? `All ${r.audit.checked.toLocaleString()} notes match the originals, character for character` : `${exact.toLocaleString()} of ${r.audit.checked.toLocaleString()} notes match exactly`}</dd></div>
        <div><dt>Files</dt><dd>{plural(r.assets.copied, "file")} copied{r.assets.present ? `, ${r.assets.present.toLocaleString()} already here` : ""}</dd></div>
        <div><dt>Links</dt><dd>{(r.links.total - r.links.broken).toLocaleString()} of {r.links.total.toLocaleString()} lead somewhere</dd></div>
        {r.macros > 0 && <div><dt>LaTeX</dt><dd>{plural(r.macros, "command")} from SiYuan added to your preamble</dd></div>}
        {r.cards.withProgress + r.cards.fresh > 0 && <div><dt>Flashcards</dt><dd>{r.cards.withProgress} with their review progress, {r.cards.fresh} starting fresh</dd></div>}
        {r.created > 0 && r.updated > 0 && <div><dt>Updated</dt><dd>{plural(r.updated, "note")}</dd></div>}
        {r.unchanged > 0 && <div><dt>Unchanged</dt><dd>{plural(r.unchanged, "note")}</dd></div>}
      </dl>
      {r.changes.length > 0 && <><h3>Came across in a different shape</h3><ul className="changes">{r.changes.map((c) => <li key={c.kind}><b>{c.count}×</b> {c.kind}<small>{c.examples.join(" · ")}</small></li>)}</ul></>}
      <List title="Text differs from the original" items={r.audit.differing} />
      <List title="Kept your version, because you edited these here" items={r.kept} />
      <List title="Left in the trash here" items={r.trashed} />
      <List title="Files the notes mention but the export didn't include" items={r.assets.missing} />
      <List title="Couldn't be read" items={r.failed.map((f) => `${f.file}: ${f.error}`)} />
      <button type="button" className="btn is-main" onClick={() => go("graph")}>See it in the graph</button>
    </div>
  );
}

/* ---------- export ---------- */

type Drive = { ready: boolean; connected: boolean; job: DriveJob };
export function Export() {
  const r = route.use();
  const { data, reload } = useApi<Drive>("/drive");
  const [error, setError] = useState(r.params.get("error") ?? ""), [setup, setSetup] = useState(false);
  const [waiting, setWaiting] = useState(false);
  const started = useRef(false);
  useEffect(() => { if (data && data.job.stage !== "idle") setWaiting(false); }, [data]);
  const job = data?.job, busy = job?.stage === "packing" || job?.stage === "uploading";
  const start = useCallback(async () => {
    setError("");
    try {
      const x = await api<{ needs?: "setup" | "google"; url?: string }>("/drive/export", "POST");
      // Google refuses to show its sign-in inside an app, so the app hands it to the browser.
      if (x.needs === "google" && desktop) { window.open(x.url!); setWaiting(true); reload(); }
      else if (x.needs === "google") location.href = x.url!;
      else if (x.needs === "setup") setSetup(true);
      else reload();
    } catch (e) { setError(e instanceof ApiError ? e.message : String(e)); }
  }, []);
  // The sidebar button opens this page and starts straight away.
  useEffect(() => { if (r.params.has("go") && !started.current) { started.current = true; history.replaceState(null, "", "#/export"); void start(); } if (!r.params.has("go")) started.current = false; }, [r]);
  useEffect(() => { if (!busy && !waiting) return; const t = setInterval(reload, 400); return () => clearInterval(t); }, [busy, waiting]);
  if (!data) return <div className="page" />;
  const res = job?.stage === "done" ? job.result : null;
  const needsSetup = setup && !data.ready;
  return (
    <div className="page">
      <h1>Export to Google Drive</h1>
      <p className="lede">One zip in a “Mycel” folder in your Drive: every note as Markdown, every file, and the full database.</p>
      {busy ? <div className="progress" role="status"><p>{job!.stage === "packing" ? "Packing your notes" : "Uploading to Google Drive"}</p><progress {...(job!.total ? { value: job!.done, max: job!.total } : {})} />{job!.stage === "uploading" && <span>{fmtSize(job!.done)} of {fmtSize(job!.total)}</span>}</div>
        : !needsSetup && <button type="button" className="btn is-main is-big" onClick={() => void start()}>{res ? "Export again" : "Export to Google Drive"}</button>}
      {waiting && !busy && <p role="status">Finish signing in to Google in your browser. The export starts by itself after that.</p>}
      {res && !busy && <div className="report"><h2><Check size={20} /> It's in your Drive</h2><p>{res.name}: {plural(res.notes, "note")}, {plural(res.assets, "file")}, {fmtSize(res.size)}. Google's copy matches what was sent.</p><a className="btn" href={res.link} target="_blank" rel="noreferrer noopener">Open in Google Drive</a></div>}
      {(error || job?.stage === "error") && !busy && <p className="error" role="alert">{error || job!.error}</p>}
      {needsSetup && <Setup onReady={() => { setSetup(false); reload(); void start(); }} />}
      {data.connected && !busy && <p className="fine">Connected to Google. Mycel can only see files it put there itself. <button type="button" className="text-btn" onClick={async () => { await attempt(api("/drive/disconnect", "POST")); reload(); }}>Disconnect</button></p>}
    </div>
  );
}

function Setup({ onReady }: { onReady: () => void }) {
  const [error, setError] = useState("");
  const take = async (f?: File) => {
    if (!f) return;
    setError("");
    let json: unknown;
    try { json = JSON.parse(await f.text()); } catch { return setError("That file isn't JSON. It should be named client_secret_….json."); }
    try { await api("/drive/client", "POST", json); onReady(); } catch (e) { setError(e instanceof Error ? e.message : String(e)); }
  };
  const L = ({ to, children }: { to: string; children: string }) => <a href={to} target="_blank" rel="noreferrer noopener">{children}</a>;
  return (
    <div className="setup">
      <h2>First time only: let Google know about Mycel</h2>
      <p>Google won't show its sign-in screen for an app it doesn't know, and only you can register one. After this, exporting is one click.</p>
      <ol>
        <li>Make a project, or pick one you have, and <L to="https://console.cloud.google.com/flows/enableapi?apiid=drive.googleapis.com">turn on the Google Drive API</L>.</li>
        <li>Fill in the <L to="https://console.cloud.google.com/auth/overview">sign-in screen details</L>: any name, your email, audience “External”. Then under <L to="https://console.cloud.google.com/auth/audience">Audience</L>, press “Publish app”. Without that, Google signs you out every 7 days.</li>
        <li><L to="https://console.cloud.google.com/auth/clients/create">Create a client</L> with the type <b>Desktop app</b>, and download its JSON.</li>
        <li>Drop that file here. It stays on this computer.</li>
      </ol>
      <label className="dropzone" onDragOver={(e) => e.preventDefault()} onDrop={(e) => { e.preventDefault(); void take(e.dataTransfer.files[0]); }}><input type="file" accept=".json,application/json" onChange={(e) => void take(e.target.files?.[0])} /><b>client_secret_….json</b><span>Drop it, or click to choose</span></label>
      {error && <p className="error" role="alert">{error}</p>}
    </div>
  );
}

/* ---------- trash and settings ---------- */

export function Trash() {
  const { data, reload } = useApi<{ id: string; title: string; icon: string; deletedAt: string; children: number }[]>("/trash");
  const [sure, setSure] = useState<string | null>(null);
  if (!data) return <div className="page" />;
  return (
    <div className="page">
      <h1>Trash</h1>
      {!data.length ? <p className="lede">Empty.</p> : <ul className="doc-list">{data.map((d) => <li key={d.id} className="trash-row"><DocIcon icon={d.icon} /><span>{d.title}{d.children > 0 && <small> and {d.children} inside it</small>}</span><time>{fmtDate(d.deletedAt)}</time>
        <button type="button" className="btn" onClick={async () => { await attempt(api(`/docs/${d.id}/restore`, "POST")); reload(); toast(`Restored “${d.title}”`, { action: { label: "Open", run: () => openDoc(d.id) } }); }}><Undo2 size={14} /> Restore</button>
        <button type="button" className="btn is-danger" onBlur={() => setSure(null)} onClick={async () => { if (sure !== d.id) return setSure(d.id); await attempt(api(`/trash/${d.id}`, "DELETE")); reload(); }}>{sure === d.id ? "Really delete forever?" : "Delete forever"}</button></li>)}</ul>}
    </div>
  );
}

export function SettingsView() {
  const s = settings.use();
  const Seg = <T extends string>({ label, value, options, onPick }: { label: string; value: T; options: [T, string][]; onPick: (v: T) => void }) => <div className="setting"><span id={label}>{label}</span><div className="seg" role="group" aria-labelledby={label}>{options.map(([v, l]) => <button key={v} type="button" aria-pressed={v === value} onClick={() => onPick(v)}>{l}</button>)}</div></div>;
  const keys: [string, string][] = [["⌘/Ctrl K", "Search or jump"], ["⌘/Ctrl \\", "Show or hide the sidebar"], ["/", "Insert anything"], ["[[ or ((", "Link to a note or block"], ["$…$", "Inline formula"], ["$$ then space", "Formula block"], ["Alt ↑ ↓", "Move a block"], ["⌘/Ctrl Shift H", "Highlight"], ["Alt click", "Open a link beside this note"], ["Shift click in graph", "Find the path between two notes"]];
  return (
    <div className="page">
      <h1>Settings</h1>
      <Seg label="Theme" value={s.theme} options={[["system", "Match system"], ["light", "Light"], ["dark", "Dark"]]} onPick={(theme) => setPref({ theme })} />
      <Seg label="Text" value={s.font} options={[["sans", "Sans"], ["serif", "Serif"]]} onPick={(font) => setPref({ font })} />
      <Seg label="Page width" value={s.wide ? "wide" : "normal"} options={[["normal", "Comfortable"], ["wide", "Wide"]]} onPick={(w) => setPref({ wide: w === "wide" })} />
      <div className="setting"><span>LaTeX commands for all formulas</span><button type="button" className="btn" onClick={() => go("preamble")}>Edit preamble</button></div>
      <h2>Keys</h2>
      <dl className="keys">{keys.map(([k, v]) => <div key={k}><dt><kbd>{k}</kbd></dt><dd>{v}</dd></div>)}</dl>
      <h2>Privacy</h2>
      <p>Your notes live in a folder called Mycel in your home folder. Nothing leaves this computer unless you export to Google Drive. Pictures and embeds hosted on other sites aren't loaded; they show as links you can open yourself.</p>
    </div>
  );
}
