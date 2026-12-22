// Finding things: search, backlinks, the graph, and notes that belong together but aren't linked.
import { db, readonly } from "./db";
import { getRow, HttpError } from "./docs";

type Hit = { id: string; type: string; subtype: string; content: string; docId: string; title: string; icon: string; hpath: string };
const HIT = "b.id, b.type, b.subtype, b.content, d.id AS docId, d.title, d.icon, d.hpath";
const like = (s: string) => `%${s.replace(/[\\%_]/g, "\\$&")}%`;

export function search(q: string, limit = 60): Hit[] {
  const tags: string[] = [];
  const words = q.replace(/(^|\s)#([^\s#]+)/g, (_, a, t) => { tags.push(t); return a; }).split(/\s+/).filter(Boolean);
  if (!words.length && !tags.length) return [];
  const long = words.filter((w) => [...w].length >= 3), short = words.filter((w) => [...w].length < 3);
  const where = ["d.deleted_at IS NULL"], args: any[] = [];
  // The trigram index needs three characters; shorter words (common in Chinese) are matched directly.
  if (long.length) { where.push("fts MATCH ?"); args.push(long.map((w) => `"${w.replace(/"/g, '""')}"`).join(" AND ")); }
  for (const w of short) { where.push("fts.content LIKE ? ESCAPE '\\'"); args.push(like(w)); }
  for (const t of tags) { where.push("EXISTS (SELECT 1 FROM doc_tags g WHERE g.root_id = d.id AND (g.tag = ? OR g.tag LIKE ? ESCAPE '\\'))"); args.push(t, like(t).slice(1)); }
  if (!words.length) where.push("b.type = 'd'");
  const phrase = words.join(" ");
  return db.query<Hit, any[]>(
    `SELECT ${HIT} FROM fts JOIN blk b ON b.rowid = fts.rowid JOIN docs d ON d.id = b.root_id WHERE ${where.join(" AND ")}
     ORDER BY (b.type = 'd' AND lower(d.title) = lower(?)) DESC, (b.type = 'd') DESC, (b.type = 'h') DESC, ${long.length ? "bm25(fts)" : "length(b.content)"} LIMIT ?`,
  ).all(...args, phrase, limit).map((h) => ({ ...h, content: excerpt(h.content, words) }));
}

function excerpt(s: string, words: string[], span = 160) {
  const lower = s.toLowerCase();
  const at = Math.min(...words.map((w) => lower.indexOf(w.toLowerCase())).filter((i) => i >= 0), Infinity);
  const from = at === Infinity || at < 50 ? 0 : at - 40;
  return (from ? "…" : "") + s.slice(from, from + span).replace(/\s+/g, " ") + (s.length > from + span ? "…" : "");
}

/** What [[ and (( offer: notes by title first, then blocks by text. */
export function suggest(q: string, exclude?: string) {
  q = q.trim();
  if (!q) return db.query<Hit, [string]>(`SELECT ${HIT} FROM blk b JOIN docs d ON d.id = b.root_id WHERE b.type = 'd' AND d.deleted_at IS NULL AND d.id <> ? ORDER BY d.updated DESC LIMIT 12`).all(exclude ?? "");
  const words = q.split(/\s+/).map(() => "(d.title LIKE ? ESCAPE '\\' OR b.alias LIKE ? ESCAPE '\\')");
  const docs = db.query<Hit, any[]>(
    `SELECT ${HIT} FROM blk b JOIN docs d ON d.id = b.root_id WHERE b.type = 'd' AND d.deleted_at IS NULL AND ${words.join(" AND ")}
     ORDER BY lower(d.title) = lower(?) DESC, d.title LIKE ? ESCAPE '\\' DESC, length(d.title), d.updated DESC LIMIT 12`,
  ).all(...q.split(/\s+/).flatMap((w) => [like(w), like(w)]), q, like(q).slice(1));
  return [...docs, ...search(q, 20).filter((h) => h.type !== "d").slice(0, 10)];
}

/* ---------- links ---------- */

export function linksOf(id: string) {
  const d = getRow(id);
  if (!d) throw new HttpError(404, "Note not found");
  const back = db.query<{ blockId: string; targetId: string } & Hit, [string, string]>(
    `SELECT DISTINCT l.block_id AS blockId, l.def_block_id AS targetId, ${HIT} FROM links l JOIN blk t ON t.id = l.def_block_id AND t.root_id = ?
     JOIN docs d ON d.id = l.root_id JOIN blk b ON b.id = l.block_id AND b.root_id = l.root_id WHERE d.deleted_at IS NULL AND d.id <> ? ORDER BY d.updated DESC LIMIT 200`,
  ).all(id, id).map((h) => ({ ...h, content: h.content.slice(0, 320) }));

  const title = d.title.trim();
  const cjk = /[\u3040-\u9fff\uac00-\ud7af]/.test(title);
  let mentions: Hit[] = [];
  if ([...title].length >= (cjk ? 3 : 4) && !/^[\d\s.-]+$/.test(title)) {
    const bounded = cjk ? null : new RegExp(`(?<![\\p{L}\\p{N}])${title.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?![\\p{L}\\p{N}])`, "iu");
    mentions = db.query<Hit, [string, string, string]>(
      `SELECT ${HIT} FROM fts JOIN blk b ON b.rowid = fts.rowid JOIN docs d ON d.id = b.root_id WHERE fts MATCH ? AND d.deleted_at IS NULL AND d.id <> ? AND b.type IN ('p', 'h')
       AND NOT EXISTS (SELECT 1 FROM links l WHERE l.block_id = b.id AND l.def_block_id = ?) LIMIT 60`,
    ).all(`"${title.replace(/"/g, '""')}"`, id, id).filter((h) => !bounded || bounded.test(h.content)).slice(0, 20).map((h) => ({ ...h, content: excerpt(h.content, [title], 240) }));
  }
  return { back, mentions, related: related(id, 6) };
}

/* ---------- similarity ---------- */

// Plain word statistics (TF-IDF), worked out here on your machine.
const STOP = new Set("the and for are but not you all any can had her was one our out has have this that with from they will would there their what about which when make like time just him know take into your some could them see other than then now look only come its over think also back after use two how work first well way even new want because these give most been were being does did more such each very may might must should here where while both same own under between through during before against once http https www com org html".split(" "));
type Model = { seen: Map<string, string>; stale: number; size: number; df: Map<string, number>; vec: Map<string, Map<string, number>>; inv: Map<string, Set<string>> };
let model: Model | null = null;

function terms(s: string): string[] {
  const out: string[] = [];
  for (const m of s.toLowerCase().matchAll(/[\u3040-\u9fff\uac00-\ud7af]+|[\p{L}][\p{L}\p{N}]{2,}/gu)) {
    const w = m[0];
    if (/^[\u3040-\u9fff\uac00-\ud7af]/.test(w)) for (let i = 0; i + 1 < w.length; i++) out.push(w.slice(i, i + 2));
    else if (!STOP.has(w)) out.push(w.length > 4 ? w.replace(/(ing|ed|es|s)$/, "") : w);
  }
  return out;
}

const DOC_TEXT = "SELECT d.id, d.title, (SELECT group_concat(b.content, ' ') FROM blk b WHERE b.root_id = d.id AND b.type IN ('p','h')) AS body FROM docs d WHERE d.deleted_at IS NULL";
type DocText = { id: string; title: string; body: string | null };

function count(r: DocText) {
  const m = new Map<string, number>();
  for (const t of terms((r.body ?? "").slice(0, 40_000))) m.set(t, (m.get(t) ?? 0) + 1);
  for (const t of terms(r.title)) m.set(t, (m.get(t) ?? 0) + 4);
  return m;
}
function place(m: Model, id: string, tf: Map<string, number>) {
  const top = [...tf].filter(([t]) => (m.df.get(t) ?? 0) > 1).map(([t, n]) => [t, (1 + Math.log(n)) * Math.log(1 + m.size / m.df.get(t)!)] as const).sort((a, b) => b[1] - a[1]).slice(0, 48);
  const norm = Math.hypot(...top.map((x) => x[1])) || 1;
  m.vec.set(id, new Map(top.map(([t, w]) => [t, w / norm])));
  for (const [t] of top) { const l = m.inv.get(t); if (l) l.add(id); else m.inv.set(t, new Set([id])); }
}
function forget(m: Model, id: string) {
  for (const t of m.vec.get(id)?.keys() ?? []) m.inv.get(t)?.delete(id);
  m.vec.delete(id);
}

function build(): Model {
  const now = new Map(db.query<{ id: string; v: string }, []>("SELECT id, rev || ' ' || title AS v FROM docs WHERE deleted_at IS NULL").all().map((d) => [d.id, d.v]));
  if (model) {
    const m = model, gone = [...m.seen.keys()].filter((id) => !now.has(id)), changed = [...now].filter(([id, v]) => m.seen.get(id) !== v).map(([id]) => id);
    if (!gone.length && !changed.length) return m;
    // In a big library, saving a note only updates that note. How common each word is stays as it
    // was until enough has changed to count everything again.
    m.stale += gone.length + changed.length;
    if (now.size > 500 && m.stale < now.size / 20) {
      for (const id of [...gone, ...changed]) forget(m, id);
      for (const id of gone) m.seen.delete(id);
      const one = db.query<DocText, [string]>(`${DOC_TEXT} AND d.id = ?`);
      for (const id of changed) { place(m, id, count(one.get(id)!)); m.seen.set(id, now.get(id)!); }
      return m;
    }
  }
  const m: Model = { seen: now, stale: 0, size: now.size, df: new Map(), vec: new Map(), inv: new Map() };
  const tf = new Map(db.query<DocText, []>(DOC_TEXT).all().map((r) => [r.id, count(r)]));
  for (const c of tf.values()) for (const t of c.keys()) m.df.set(t, (m.df.get(t) ?? 0) + 1);
  for (const [id, c] of tf) place(m, id, c);
  return (model = m);
}

function similar(m: Model, id: string) {
  const scores = new Map<string, number>();
  for (const [t, w] of m.vec.get(id) ?? []) for (const o of m.inv.get(t)!) if (o !== id) scores.set(o, (scores.get(o) ?? 0) + w * m.vec.get(o)!.get(t)!);
  return [...scores].sort((a, b) => b[1] - a[1]);
}

const linkedDocs = () => {
  const s = new Set<string>();
  for (const l of db.query<{ a: string; b: string }, []>("SELECT DISTINCT l.root_id AS a, t.root_id AS b FROM links l JOIN blk t ON t.id = l.def_block_id").all()) s.add(l.a + l.b).add(l.b + l.a);
  return s;
};

export function related(id: string, n: number) {
  const m = build(), me = m.vec.get(id);
  const linked = new Set(db.query<{ o: string }, [string, string]>(
    "SELECT t.root_id AS o FROM links l JOIN blk t ON t.id = l.def_block_id WHERE l.root_id = ? UNION SELECT l.root_id FROM blk t JOIN links l ON l.def_block_id = t.id WHERE t.root_id = ?").all(id, id).map((x) => x.o));
  return similar(m, id).filter(([o, s]) => s > 0.12 && !linked.has(o)).slice(0, n).map(([o, score]) => {
    const d = getRow(o)!, v = m.vec.get(o)!;
    const why = [...me!].filter(([t]) => v.has(t)).sort((a, b) => b[1] * v.get(b[0])! - a[1] * v.get(a[0])!).slice(0, 3).map(([t]) => t);
    return { id: o, title: d.title, icon: d.icon, hpath: d.hpath, score, why };
  });
}

export function graph() {
  const nodes = db.query<{ id: string; title: string; icon: string; nb: string; parent: string | null; created: string; words: number }, []>(
    "SELECT id, title, icon, notebook_id AS nb, parent_id AS parent, created, words FROM docs WHERE deleted_at IS NULL").all();
  const refs = db.query<{ s: string; t: string; n: number }, []>(
    "SELECT l.root_id AS s, b.root_id AS t, count(*) AS n FROM links l JOIN blk b ON b.id = l.def_block_id JOIN docs a ON a.id = l.root_id JOIN docs c ON c.id = b.root_id WHERE a.deleted_at IS NULL AND c.deleted_at IS NULL AND l.root_id <> b.root_id GROUP BY 1, 2").all();
  const tags = db.query<{ id: string; tag: string }, []>("SELECT g.root_id AS id, g.tag FROM doc_tags g JOIN docs d ON d.id = g.root_id WHERE d.deleted_at IS NULL").all();
  const m = build(), linked = linkedDocs(), seen = new Set<string>(), ghosts: { s: string; t: string; w: number }[] = [];
  const parent = new Map(nodes.map((n) => [n.id, n.parent]));
  for (const n of nodes) {
    let k = 0;
    for (const [o, w] of similar(m, n.id)) {
      if (w < 0.3 || k >= 2) break;
      if (linked.has(n.id + o) || parent.get(o) === n.id || parent.get(n.id) === o) continue;
      k++;
      const key = [n.id, o].sort().join();
      if (!seen.has(key)) { seen.add(key); ghosts.push({ s: n.id, t: o, w }); }
    }
  }
  return { nodes, refs, tags, ghosts };
}

/* ---------- embedded queries ---------- */

export function runQuery(sql: string): { hits: Hit[] } | { columns: string[]; rows: unknown[][] } {
  const q = sql.trim().replace(/;\s*$/, "");
  if (!/^(select|with)\b/i.test(q)) throw new HttpError(400, "Only SELECT queries can run here");
  try {
    const rows = readonly.query<Record<string, unknown>, []>(/\blimit\b/i.test(q) ? q : `${q} LIMIT 64`).all().slice(0, 256);
    if (rows.length && !("id" in rows[0]! && "content" in rows[0]!)) return { columns: Object.keys(rows[0]!), rows: rows.map((r) => Object.values(r)) };
    const get = db.query<Hit, [string]>(`SELECT ${HIT} FROM blk b JOIN docs d ON d.id = b.root_id WHERE b.id = ? AND d.deleted_at IS NULL LIMIT 1`);
    return { hits: rows.map((r) => get.get(String(r.id))).filter((h): h is Hit => !!h) };
  } catch (e) {
    throw new HttpError(400, e instanceof Error ? e.message : String(e));
  }
}

/* ---------- home ---------- */

export function home() {
  const DOC = "id, title, icon, hpath, created, updated, words";
  const today = new Date(), md = String(today.getMonth() + 1).padStart(2, "0") + String(today.getDate()).padStart(2, "0");
  const old = db.query<{ id: string; nb: string }, []>("SELECT id, notebook_id AS nb FROM docs WHERE deleted_at IS NULL AND words > 30 ORDER BY random() LIMIT 40").all();
  // Two notes that have nothing to do with each other yet.
  const m = build(), linked = linkedDocs();
  let pair: string[] = [];
  outer: for (const a of old) for (const b of old) if (a.id !== b.id && !linked.has(a.id + b.id) && (similar(m, a.id).find(([o]) => o === b.id)?.[1] ?? 0) < 0.05) { pair = [a.id, b.id]; break outer; }
  const card = (id: string) => db.query(`SELECT ${DOC}, (SELECT group_concat(content, ' ') FROM (SELECT content FROM blk WHERE root_id = docs.id AND type = 'p' ORDER BY sort LIMIT 4)) AS preview FROM docs WHERE id = ?`).get(id);
  return {
    recent: db.query(`SELECT ${DOC} FROM docs WHERE deleted_at IS NULL ORDER BY updated DESC LIMIT 8`).all(),
    onThisDay: db.query(`SELECT ${DOC} FROM docs WHERE deleted_at IS NULL AND substr(created, 5, 4) = ? AND substr(created, 1, 4) < ? ORDER BY created LIMIT 6`).all(md, String(today.getFullYear())),
    collision: pair.map(card),
    due: db.query<{ n: number }, [string]>("SELECT count(*) AS n FROM cards c JOIN blocks b ON b.id = c.block_id WHERE c.due <= ?").get(new Date().toISOString())!.n,
    stats: db.query("SELECT count(*) AS notes, coalesce(sum(words), 0) AS words, (SELECT count(*) FROM refs WHERE def_block_root_id IS NOT NULL) AS links FROM docs WHERE deleted_at IS NULL").get(),
    activity: db.query("SELECT day, saves FROM activity ORDER BY day DESC LIMIT 371").all(),
  };
}
