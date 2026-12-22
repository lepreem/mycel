import { History, Link2, ListTree, Orbit, PanelRightClose } from "lucide-react";
import { useEffect, useState } from "react";
import type { PMNode } from "../shared/pm";
import { bus } from "./bus";
import { Preview } from "./editor/NoteEditor";
import { LocalGraph } from "./Graph";
import { api, attempt, fmtDate, openDoc, plural, setPref, settings, toast, useApi, type Hit } from "./store";
import { Dialog, DocIcon } from "./ui";

type Outline = { id: string; heads: { id: string; text: string; level: number }[]; words: number };
type Links = { back: (Hit & { blockId: string })[]; mentions: Hit[]; related: { id: string; title: string; icon: string; hpath: string; why: string[] }[] };

export function SidePanel({ id }: { id: string }) {
  const { panel } = settings.use();
  const [outline, setOutline] = useState<Outline | null>(null);
  useEffect(() => bus.on("outline", setOutline), []);
  const tabs = [["links", "Links", Link2], ["outline", "Outline", ListTree], ["graph", "Nearby graph", Orbit], ["history", "History", History]] as const;
  return (
    <aside className="panel">
      <div className="panel-tabs" role="tablist">
        {tabs.map(([k, label, Icon]) => <button key={k} type="button" role="tab" aria-selected={panel === k} aria-label={label} title={label} onClick={() => setPref({ panel: k })}><Icon size={17} strokeWidth={1.8} /></button>)}
        <button type="button" className="icon-btn" aria-label="Hide panel" title="Hide panel" onClick={() => setPref({ panel: null })}><PanelRightClose size={17} /></button>
      </div>
      <div className="panel-body">
        {panel === "links" && <LinksTab id={id} />}
        {panel === "outline" && (outline?.id === id ? <>
          <p className="panel-meta">{plural(outline.words, "word")}, about {Math.max(1, Math.round(outline.words / 230))} min to read</p>
          {outline.heads.length ? <ul className="outline">{outline.heads.map((h) => <li key={h.id} style={{ paddingLeft: (h.level - Math.min(...outline.heads.map((x) => x.level))) * 13 }}><button type="button" onClick={() => bus.emit("reveal", h.id)}>{h.text || "Untitled"}</button></li>)}</ul> : <p className="panel-none">Headings show up here.</p>}
        </> : null)}
        {panel === "graph" && <LocalGraph id={id} />}
        {panel === "history" && <HistoryTab id={id} />}
      </div>
    </aside>
  );
}

function LinksTab({ id }: { id: string }) {
  const { data, reload, stale } = useApi<Links>(`/docs/${id}/links`);
  useEffect(() => { let t = 0; const off = bus.on("server:doc", () => { clearTimeout(t); t = window.setTimeout(reload, 800); }); return () => { clearTimeout(t); off(); }; }, [reload]);
  if (!data || stale) return null;
  const byDoc = new Map<string, Links["back"]>();
  for (const b of data.back) byDoc.set(b.docId, [...(byDoc.get(b.docId) ?? []), b]);
  return <>
    <h3>Linked from <span>{byDoc.size || ""}</span></h3>
    {!byDoc.size && <p className="panel-none">Nothing links here yet.</p>}
    {[...byDoc].map(([docId, items]) => (
      <article key={docId} className="link-card">
        <button type="button" className="link-title" onClick={() => openDoc(docId)}><DocIcon icon={items[0]!.icon} size={14} />{items[0]!.title}</button>
        {items.slice(0, 4).map((b) => <button key={b.blockId} type="button" className="link-text" onClick={() => openDoc(docId, b.blockId)}>{b.content}</button>)}
      </article>
    ))}
    {data.mentions.length > 0 && <>
      <h3>Mentioned, not linked <span>{data.mentions.length}</span></h3>
      {data.mentions.map((m) => <article key={m.id} className="link-card"><button type="button" className="link-title" onClick={() => openDoc(m.docId, m.id)}><DocIcon icon={m.icon} size={14} />{m.title}</button><button type="button" className="link-text" onClick={() => openDoc(m.docId, m.id)}>{m.content}</button></article>)}
    </>}
    {data.related.length > 0 && <>
      <h3>Similar notes</h3>
      {data.related.map((r) => <article key={r.id} className="link-card"><button type="button" className="link-title" onClick={() => openDoc(r.id)}><DocIcon icon={r.icon} size={14} />{r.title}</button><p className="why">{r.why.join(", ")}</p></article>)}
    </>}
  </>;
}

type Version = { id: number; title: string; created: string; reason: string; size: number };
function HistoryTab({ id }: { id: string }) {
  const { data, reload } = useApi<Version[]>(`/docs/${id}/history`);
  const [at, setAt] = useState<number | null>(null);
  useEffect(() => bus.on("server:doc", (e) => e.id === id && reload()), [id]);
  if (!data) return null;
  return <>
    {!data.length && <p className="panel-none">Older versions appear here once you've edited this note.</p>}
    <ul className="versions">{data.map((v, i) => <li key={v.id}><button type="button" onClick={() => setAt(i)}><b>{fmtDate(v.created)}</b><span>{v.reason}</span></button></li>)}</ul>
    {at !== null && <TimeTravel versions={data} at={at} setAt={setAt} />}
  </>;
}

/** Slide through a note's past. */
function TimeTravel({ versions, at, setAt }: { versions: Version[]; at: number; setAt: (n: number | null) => void }) {
  const v = versions[at]!;
  const { data } = useApi<{ title: string; content: PMNode }>(`/history/${v.id}`);
  return (
    <Dialog title={`${v.title}, ${fmtDate(v.created)}`} onClose={() => setAt(null)} wide>
      {versions.length > 1 && <input type="range" min={0} max={versions.length - 1} value={versions.length - 1 - at} aria-label="Version" onChange={(e) => setAt(versions.length - 1 - +e.target.value)} style={{ "--at": `${((versions.length - 1 - at) / (versions.length - 1)) * 100}%` } as React.CSSProperties} />}
      <div className="travel">{data && <Preview content={data.content} />}</div>
      <footer><button type="button" className="btn is-main" onClick={async () => { if ((await attempt(api(`/history/${v.id}/restore`, "POST"))) !== undefined) { toast("Restored. The version you had is in the history too."); setAt(null); } }}>Restore this version</button><button type="button" className="btn" onClick={() => setAt(null)}>Close</button></footer>
    </Dialog>
  );
}
