// Notes: reading, saving, moving, indexing. Every write goes through here so the index can't drift.
import { idStamp, newId, stamp } from "../shared/ids";
import { emptyDoc, ensureIds, plainText, toMarkdown, walk, type PMNode } from "../shared/pm";
import { db } from "./db";
import { publish } from "./events";

export class HttpError extends Error {
  constructor(public status: number, message: string, public body?: unknown) { super(message); }
}

type DocRow = {
  id: string; notebook_id: string; parent_id: string | null; title: string; icon: string; sort: number; created: string; updated: string;
  content: string; ial: string; words: number; path: string; hpath: string; rev: number; imported_rev: number | null; imported_updated: string | null;
  deleted_at: string | null; deleted_with: string | null;
};
export const getRow = (id: string) => db.query<DocRow, [string]>("SELECT * FROM docs WHERE id = ?").get(id);
const mustRow = (id: string) => {
  const r = getRow(id);
  if (!r) throw new HttpError(404, "Note not found");
  return r;
};

/* ---------- index ---------- */

const TYPE: Record<string, [string, string]> = {
  paragraph: ["p", ""], heading: ["h", ""], bulletList: ["l", "u"], orderedList: ["l", "o"], taskList: ["l", "t"], listItem: ["i", "u"],
  taskItem: ["i", "t"], blockquote: ["b", ""], callout: ["callout", ""], superBlock: ["s", ""], toggle: ["s", ""], codeBlock: ["c", ""],
  mathBlock: ["m", ""], table: ["t", ""], htmlBlock: ["html", ""], horizontalRule: ["tb", ""], queryEmbed: ["query_embed", ""], media: ["video", ""],
};
const SEARCHED = new Set(["paragraph", "heading", "codeBlock", "mathBlock", "table", "htmlBlock"]);

const delFts = db.query("DELETE FROM fts WHERE rowid IN (SELECT rowid FROM blk WHERE root_id = ?)");
const delBlk = db.query("DELETE FROM blk WHERE root_id = ?");
const insBlk = db.query<{ rowid: number }, any[]>(
  "INSERT INTO blk (id, parent_id, root_id, type, subtype, name, alias, memo, tag, content, markdown, ial, sort, created, updated) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?) RETURNING rowid");
const insFts = db.query("INSERT INTO fts (rowid, content) VALUES (?, ?)");
const insLink = db.query("INSERT INTO links (block_id, root_id, def_block_id, content) VALUES (?,?,?,?)");
const insTag = db.query("INSERT INTO doc_tags (root_id, tag) VALUES (?,?)");
const insAttr = db.query("INSERT INTO attributes (id, name, value, type, block_id, root_id, box, path) VALUES (?,?,?,'b',?,?,?,?)");

const countWords = (s: string) => (s.match(/[\u3400-\u9fff\uf900-\ufaff\u3040-\u30ff\uac00-\ud7af]|[\p{L}\p{N}]+/gu) ?? []).length;
const ialString = (id: string, ial: Record<string, any>) =>
  `{: id="${id}"${Object.entries(ial).map(([k, v]) => ` ${k}="${String(v).replace(/"/g, "&quot;")}"`).join("")}}`;

function unindex(id: string) {
  delFts.run(id);
  delBlk.run(id);
  db.query("DELETE FROM links WHERE root_id = ?").run(id);
  db.query("DELETE FROM doc_tags WHERE root_id = ?").run(id);
  db.query("DELETE FROM attributes WHERE root_id = ?").run(id);
}

function index(d: DocRow, content: PMNode, fresh: boolean) {
  const before = new Map(db.query<{ id: string; markdown: string; updated: string }, [string]>("SELECT id, markdown, updated FROM blk WHERE root_id = ?").all(d.id).map((b) => [b.id, b]));
  unindex(d.id);
  const docIal = JSON.parse(d.ial) as Record<string, string>;
  const now = stamp();
  const tags = new Set((docIal.tags ?? "").split(",").map((t) => t.trim()).filter(Boolean));
  const docTags = [...tags].map((t) => `#${t}#`).join(" ");

  const attrs = (id: string, ial: Record<string, any>) => {
    for (const [k, v] of Object.entries(ial)) if (k !== "updated" && k !== "style") insAttr.run(`${id}-${k}`, k, String(v), id, d.id, d.notebook_id, d.path);
  };
  const root = insBlk.get(d.id, "", d.id, "d", "", docIal.name ?? "", docIal.alias ?? "", docIal.memo ?? "", docTags, d.title, d.title, ialString(d.id, docIal), 0, d.created, d.updated)!;
  insFts.run(root.rowid, [d.title, docIal.alias, docIal.memo].filter(Boolean).join("\n"));
  attrs(d.id, docIal);

  let sort = 1;
  (function go(n: PMNode, parent: string) {
    const t = TYPE[n.type];
    const id: string | undefined = n.attrs?.id;
    let self = parent;
    if (t && id) {
      self = id;
      const ial = (n.attrs?.ial ?? {}) as Record<string, string>;
      const content = plainText(n);
      const markdown = toMarkdown(n);
      const inlineTags: string[] = [];
      walk(n, (c) => { if (c.type === "tag") inlineTags.push(`#${c.attrs?.name}#`); });
      const prev = before.get(id);
      const updated = prev ? (prev.markdown === markdown ? prev.updated : now) : fresh ? ial.updated ?? d.updated : now;
      const subtype = n.type === "heading" ? `h${n.attrs?.level}` : t[1];
      const type = n.type === "media" ? n.attrs?.kind ?? "video" : t[0];
      const row = insBlk.get(id, parent, d.id, type, subtype, ial.name ?? "", ial.alias ?? "", ial.memo ?? "", inlineTags.join(" "), content, markdown, ialString(id, ial), sort++, idStamp(id), updated)!;
      if (SEARCHED.has(n.type) && content.trim()) insFts.run(row.rowid, [content, ial.name, ial.alias, ial.memo].filter(Boolean).join("\n"));
      attrs(id, ial);
    }
    if (n.type === "blockRef" && n.attrs?.id) insLink.run(self, d.id, n.attrs.id, n.attrs.label ?? "");
    if (n.type === "tag" && n.attrs?.name) tags.add(n.attrs.name);
    n.content?.forEach((c) => go(c, self));
  })(content, d.id);
  for (const t of tags) insTag.run(d.id, t);
}

export function reindexAll() {
  db.transaction(() => {
    for (const d of db.query<DocRow, []>("SELECT * FROM docs").all()) index(d, JSON.parse(d.content), true);
  })();
}

/** Recomputes the id path and title path for a note and everything under it. */
export function refreshPaths(id: string) {
  const d = getRow(id);
  if (!d) return;
  const parent = d.parent_id ? getRow(d.parent_id) : null;
  const path = `${parent ? parent.path.replace(/\.sy$/, "") : ""}/${d.id}.sy`;
  const hpath = `${parent ? parent.hpath : ""}/${d.title}`;
  db.query("UPDATE docs SET path = ?, hpath = ? WHERE id = ?").run(path, hpath, id);
  for (const c of db.query<{ id: string }, [string]>("SELECT id FROM docs WHERE parent_id = ?").all(id)) refreshPaths(c.id);
}

/* ---------- history ---------- */

const HISTORY_GAP = 10 * 60; // seconds between automatic snapshots
export function snapshot(d: DocRow, reason: string, force = false) {
  const last = db.query<{ created: string; content: string }, [string]>("SELECT created, content FROM history WHERE doc_id = ? ORDER BY id DESC LIMIT 1").get(d.id);
  if (last?.content === d.content) return;
  if (!force && last && last.created > stamp(new Date(Date.now() - HISTORY_GAP * 1000))) return;
  db.query("INSERT INTO history (doc_id, title, content, created, reason) VALUES (?,?,?,?,?)").run(d.id, d.title, d.content, stamp(), reason);
}

function touchActivity() {
  db.query("INSERT INTO activity (day, saves) VALUES (?, 1) ON CONFLICT (day) DO UPDATE SET saves = saves + 1").run(stamp().slice(0, 8));
}

/* ---------- reading ---------- */

export function tree() {
  return {
    notebooks: db.query("SELECT id, name, icon FROM notebooks ORDER BY sort, name").all(),
    docs: db.query("SELECT id, notebook_id AS notebookId, parent_id AS parentId, title, icon, sort, created, updated, words FROM docs WHERE deleted_at IS NULL ORDER BY sort, title").all(),
  };
}

/** Fills in the current text of references that follow their target. */
function freshLabels(content: PMNode): PMNode {
  const q = db.query<{ content: string; type: string }, [string]>("SELECT content, type FROM blocks WHERE id = ? LIMIT 1");
  walk(content, (n) => {
    if (n.type !== "blockRef" || !n.attrs) return;
    const t = q.get(n.attrs.id);
    n.attrs.missing = !t;
    if (t && n.attrs.dynamic) n.attrs.label = t.content.split("\n")[0]!.slice(0, 120) || n.attrs.label;
  });
  return content;
}

export function getDoc(id: string) {
  const d = mustRow(id);
  return {
    id: d.id, notebookId: d.notebook_id, parentId: d.parent_id, title: d.title, icon: d.icon, created: d.created, updated: d.updated,
    ial: JSON.parse(d.ial), rev: d.rev, words: d.words, deleted: !!d.deleted_at, content: freshLabels(JSON.parse(d.content)),
    cards: db.query<{ block_id: string }, [string]>("SELECT c.block_id FROM cards c JOIN blk b ON b.id = c.block_id WHERE b.root_id = ?").all(id).map((c) => c.block_id),
  };
}

/** A block with enough around it to be useful on its own: a heading brings its section, a note brings its opening. */
export function getBlock(id: string) {
  const row = db.query<{ root_id: string; type: string }, [string]>("SELECT root_id, type FROM blocks WHERE id = ? LIMIT 1").get(id);
  if (!row) return null;
  const d = mustRow(row.root_id);
  const doc: PMNode = JSON.parse(d.content);
  let nodes: PMNode[] = [];
  if (row.type === "d") nodes = (doc.content ?? []).slice(0, 12);
  else walk(doc, (n, parent) => {
    if (nodes.length || n.attrs?.id !== id || n.type === "blockRef") return;
    if (n.type === "heading" && parent) {
      const sibs = parent.content!, i = sibs.indexOf(n);
      let j = i + 1;
      while (j < sibs.length && !(sibs[j]!.type === "heading" && sibs[j]!.attrs!.level <= n.attrs!.level)) j++;
      nodes = sibs.slice(i, j);
    } else if (n.type === "listItem" || n.type === "taskItem") nodes = [{ type: n.type === "taskItem" ? "taskList" : "bulletList", attrs: {}, content: [n] }];
    else nodes = [n];
  });
  return { id, type: row.type, docId: d.id, title: d.title, icon: d.icon, hpath: d.hpath, content: freshLabels({ type: "doc", content: nodes.length ? nodes : emptyDoc().content }) };
}

/* ---------- writing ---------- */

const nextSort = (nb: string, parent: string | null) =>
  (db.query<{ m: number | null }, any[]>("SELECT max(sort) AS m FROM docs WHERE notebook_id = ? AND parent_id IS ? AND deleted_at IS NULL").get(nb, parent)?.m ?? 0) + 1;

export type NewDoc = {
  id?: string; notebookId?: string; parentId?: string | null; title?: string; icon?: string; content?: PMNode; ial?: Record<string, string>;
  created?: string; updated?: string; sort?: number; imported?: boolean;
};
export function createDoc(input: NewDoc, quiet = false) {
  const parent = input.parentId ? mustRow(input.parentId) : null;
  const nb = parent?.notebook_id ?? input.notebookId;
  if (!nb || !db.query("SELECT 1 FROM notebooks WHERE id = ?").get(nb)) throw new HttpError(400, "Pick a notebook for this note");
  const id = input.id ?? newId();
  const content = ensureIds(input.content ?? emptyDoc());
  const now = stamp();
  db.transaction(() => {
    db.query("INSERT INTO docs (id, notebook_id, parent_id, title, icon, sort, created, updated, content, ial, words, imported_rev, imported_updated) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)").run(
      id, nb, parent?.id ?? null, input.title?.trim() || "Untitled", input.icon ?? "", input.sort ?? nextSort(nb, parent?.id ?? null),
      input.created ?? now, input.updated || now, JSON.stringify(content), JSON.stringify(input.ial ?? {}), countWords(plainText(content)),
      input.imported ? 1 : null, input.imported ? input.updated || now : null);
    refreshPaths(id);
    index(getRow(id)!, content, true);
    if (!quiet) touchActivity();
  })();
  if (!quiet) publish({ type: "tree" });
  return id;
}

export function saveContent(id: string, content: PMNode, rev: number | null, client?: string) {
  if (content?.type !== "doc" || !Array.isArray(content.content) || !content.content.length) throw new HttpError(400, "That isn't a note");
  const d = mustRow(id);
  if (rev !== null && rev !== d.rev) throw new HttpError(409, "This note changed somewhere else", { rev: d.rev });
  walk(content, (n) => { if (n.type === "blockRef" && n.attrs) delete n.attrs.missing; });
  ensureIds(content);
  const now = stamp();
  db.transaction(() => {
    snapshot(d, "Edited");
    db.query("UPDATE docs SET content = ?, updated = ?, words = ?, rev = rev + 1 WHERE id = ?").run(JSON.stringify(content), now, countWords(plainText(content)), id);
    index(getRow(id)!, content, false);
    touchActivity();
  })();
  publish({ type: "doc", id, rev: d.rev + 1, client });
  return { rev: d.rev + 1, updated: now };
}

/** Replaces an imported note that hasn't been edited here since. */
export function replaceImported(id: string, input: NewDoc) {
  const d = mustRow(id);
  const content = ensureIds(input.content!);
  db.transaction(() => {
    snapshot(d, "Before re-import", true);
    db.query("UPDATE docs SET title = ?, icon = ?, content = ?, ial = ?, updated = ?, words = ?, rev = rev + 1, imported_rev = rev + 1, imported_updated = ? WHERE id = ?").run(
      input.title ?? d.title, input.icon ?? d.icon, JSON.stringify(content), JSON.stringify(input.ial ?? {}), input.updated || d.updated, countWords(plainText(content)), input.updated || d.updated, id);
    refreshPaths(id);
    index(getRow(id)!, content, true);
  })();
}

export function patchDoc(id: string, p: { title?: string; icon?: string; ial?: Record<string, string | null> }) {
  const d = mustRow(id);
  const ial = { ...JSON.parse(d.ial) };
  for (const [k, v] of Object.entries(p.ial ?? {})) if (v === null || v === "") delete ial[k]; else ial[k] = String(v);
  db.transaction(() => {
    db.query("UPDATE docs SET title = ?, icon = ?, ial = ?, updated = ?, imported_rev = NULL WHERE id = ?").run(p.title?.trim() || (p.title === undefined ? d.title : "Untitled"), p.icon ?? d.icon, JSON.stringify(ial), stamp(), id);
    if (p.title !== undefined) refreshPaths(id);
    index(getRow(id)!, JSON.parse(d.content), false);
  })();
  publish({ type: "tree" });
}

const subtree = (id: string) =>
  db.query<{ id: string }, [string]>("WITH RECURSIVE t(id) AS (SELECT ? UNION SELECT d.id FROM docs d JOIN t ON d.parent_id = t.id) SELECT id FROM t").all(id).map((r) => r.id);

export function moveDoc(id: string, to: { notebookId?: string; parentId?: string | null; beforeId?: string | null }) {
  const d = mustRow(id);
  const parent = to.parentId ? mustRow(to.parentId) : null;
  const family = subtree(id);
  if (parent && family.includes(parent.id)) throw new HttpError(400, "A note can't go inside itself");
  const nb = parent?.notebook_id ?? to.notebookId ?? d.notebook_id;
  db.transaction(() => {
    const sibs = db.query<{ id: string }, any[]>("SELECT id FROM docs WHERE notebook_id = ? AND parent_id IS ? AND deleted_at IS NULL AND id <> ? ORDER BY sort, title").all(nb, parent?.id ?? null, id).map((r) => r.id);
    const at = to.beforeId ? sibs.indexOf(to.beforeId) : -1;
    sibs.splice(at < 0 ? sibs.length : at, 0, id);
    db.query("UPDATE docs SET parent_id = ? WHERE id = ?").run(parent?.id ?? null, id);
    for (const f of family) db.query("UPDATE docs SET notebook_id = ? WHERE id = ?").run(nb, f);
    sibs.forEach((s, i) => db.query("UPDATE docs SET sort = ? WHERE id = ?").run(i + 1, s));
    refreshPaths(id);
  })();
  publish({ type: "tree" });
}

/* ---------- trash ---------- */

export function trashDoc(id: string) {
  mustRow(id);
  const ids = subtree(id);
  db.transaction(() => { for (const x of ids) db.query("UPDATE docs SET deleted_at = ?, deleted_with = ? WHERE id = ? AND deleted_at IS NULL").run(stamp(), id, x); })();
  publish({ type: "tree" });
  return ids.length;
}
export function restoreDoc(id: string) {
  const d = mustRow(id);
  const parent = d.parent_id ? getRow(d.parent_id) : null;
  db.transaction(() => {
    if (d.parent_id && (!parent || parent.deleted_at)) db.query("UPDATE docs SET parent_id = NULL WHERE id = ?").run(id);
    if (!db.query("SELECT 1 FROM notebooks WHERE id = ?").get(d.notebook_id)) {
      const nb = db.query<{ id: string }, []>("SELECT id FROM notebooks ORDER BY sort LIMIT 1").get()?.id ?? createNotebook("Restored");
      for (const x of subtree(id)) db.query("UPDATE docs SET notebook_id = ? WHERE id = ?").run(nb, x);
    }
    db.query("UPDATE docs SET deleted_at = NULL, deleted_with = NULL WHERE id = ? OR deleted_with = ?").run(id, id);
    refreshPaths(id);
  })();
  publish({ type: "tree" });
}
export const listTrash = () =>
  db.query("SELECT d.id, d.title, d.icon, d.deleted_at AS deletedAt, (SELECT count(*) - 1 FROM docs c WHERE c.deleted_with = d.id) AS children FROM docs d WHERE d.deleted_at IS NOT NULL AND d.deleted_with = d.id ORDER BY d.deleted_at DESC").all();
export function purgeDoc(id: string) {
  const d = mustRow(id);
  if (!d.deleted_at) throw new HttpError(400, "Move the note to the trash first");
  db.transaction(() => {
    for (const { id: x } of db.query<{ id: string }, [string]>("SELECT id FROM docs WHERE deleted_with = ?").all(id)) {
      unindex(x);
      db.query("DELETE FROM history WHERE doc_id = ?").run(x);
      db.query("DELETE FROM docs WHERE id = ?").run(x);
    }
  })();
  publish({ type: "tree" });
}

/* ---------- notebooks ---------- */

export function createNotebook(name: string, id = newId(), icon = "", sort?: number) {
  const s = sort ?? (db.query<{ m: number | null }, []>("SELECT max(sort) AS m FROM notebooks").get()?.m ?? 0) + 1;
  db.query("INSERT INTO notebooks (id, name, icon, sort) VALUES (?,?,?,?)").run(id, name.trim() || "Notebook", icon, s);
  publish({ type: "tree" });
  return id;
}
export function deleteNotebook(id: string) {
  db.transaction(() => {
    for (const d of db.query<{ id: string }, [string]>("SELECT id FROM docs WHERE notebook_id = ? AND parent_id IS NULL AND deleted_at IS NULL").all(id)) trashDoc(d.id);
    db.query("DELETE FROM notebooks WHERE id = ?").run(id);
  })();
  publish({ type: "tree" });
}

/* ---------- daily note ---------- */

export function dailyNote(day: string) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) throw new HttpError(400, "Bad date");
  const key = day.replace(/-/g, "");
  // SiYuan marks its daily notes the same way, so imported ones are picked up too.
  const found = db.query<{ root_id: string }, [string]>("SELECT a.root_id FROM attributes a JOIN docs d ON d.id = a.root_id WHERE a.name = ? AND d.deleted_at IS NULL LIMIT 1").get(`custom-dailynote-${key}`);
  if (found) return found.root_id;
  const nb = db.query<{ id: string }, []>("SELECT id FROM notebooks WHERE name = 'Journal' ORDER BY sort LIMIT 1").get()?.id ?? createNotebook("Journal", newId(), "🌱", -1);
  const month = day.slice(0, 7);
  const folder = db.query<{ id: string }, [string, string]>("SELECT id FROM docs WHERE notebook_id = ? AND parent_id IS NULL AND title = ? AND deleted_at IS NULL").get(nb, month)?.id
    ?? createDoc({ notebookId: nb, title: month, sort: -Number(month.replace("-", "")) });
  return createDoc({ parentId: folder, title: day, sort: -Number(key), ial: { [`custom-dailynote-${key}`]: key } });
}
