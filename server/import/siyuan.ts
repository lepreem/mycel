// Imports SiYuan data: a notebook or note exported as .sy.zip, a full data export, or the live
// workspace folder. Ids are kept, so links work and running it again updates instead of duplicating.
import { decodeMulti } from "@msgpack/msgpack";
import { existsSync, mkdirSync } from "node:fs";
import { stat, writeFile } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import { createEmptyCard, type Card } from "ts-fsrs";
import { ID_RE, idStamp, newId, stampToDate } from "../../shared/ids";
import { walk } from "../../shared/pm";
import { ASSET_DIR, DATA_DIR, db } from "../db";
import { createDoc, createNotebook, getRow, replaceImported } from "../docs";
import { publish } from "../events";
import { convertDoc, convertedText, iconOf, sourceText, type SyNode } from "./siyuan-convert";
import { addSiyuanMacros } from "../preamble";
import type { Source } from "./source";

export type Report = {
  notebooks: string[];
  created: number;
  updated: number;
  unchanged: number;
  /** Notes edited here since the last import. They were left alone. */
  kept: string[];
  /** Notes sitting in the trash here. They were left there. */
  trashed: string[];
  failed: { file: string; error: string }[];
  assets: { copied: number; present: number; missing: string[] };
  cards: { withProgress: number; fresh: number };
  /** LaTeX commands set up in SiYuan, added to the preamble. */
  macros: number;
  changes: { kind: string; count: number; examples: string[] }[];
  /** Each note's text compared with the original file, character by character. */
  audit: { checked: number; differing: string[] };
  links: { total: number; broken: number };
};

const json = async (s: Source, p: string) => { try { return JSON.parse(new TextDecoder().decode(await s.read(p))); } catch { return null; } };
const parentDir = (p: string) => (p.includes("/") ? p.slice(0, p.lastIndexOf("/")) : "");
const idOf = (p: string) => basename(p).replace(/\.sy$/, "");

export async function importSiyuan(src: Source): Promise<Report> {
  const sy = src.files.filter((f) => f.endsWith(".sy"));
  if (!sy.length) throw new Error("No SiYuan notes (.sy files) in there. In SiYuan, use the notebook menu → Export → SiYuan .sy.zip.");
  const report: Report = {
    notebooks: [], created: 0, updated: 0, unchanged: 0, kept: [], trashed: [], failed: [], assets: { copied: 0, present: 0, missing: [] },
    cards: { withProgress: 0, fresh: 0 }, macros: 0, changes: [], audit: { checked: 0, differing: [] }, links: { total: 0, broken: 0 },
  };
  const progress = (stage: string, done: number, total: number) => publish({ type: "import", stage, done, total });

  // A note's children live in a folder named after its id, next to its file. Climb those folders to
  // find where the notebook itself starts.
  const parentFile = (f: string) => { const d = parentDir(f); return d && src.has(`${d}.sy`) ? `${d}.sy` : null; };
  const rootDir = (f: string) => { let p = f; for (let up = parentFile(p); up; up = parentFile(p)) p = up; return parentDir(p); };
  const books = new Map<string, string[]>();
  for (const f of sy) { const r = rootDir(f); books.set(r, [...(books.get(r) ?? []), f]); }

  /* databases */
  const avFiles = new Map(src.files.filter((f) => /(^|\/)storage\/av\/[^/]+\.json$/.test(f)).map((f) => [basename(f, ".json"), f]));
  const avs = new Map<string, any>();
  for (const [id, f] of avFiles) {
    const av = await json(src, f);
    if (av) avs.set(id, av);
    // Kept as they were, since a plain table can't hold everything a database did.
    const raw = join(DATA_DIR, "siyuan-originals", "databases");
    mkdirSync(raw, { recursive: true });
    if (ID_RE.test(id)) await writeFile(join(raw, `${id}.json`), await src.read(f));
  }

  const changes = new Map<string, { count: number; examples: Set<string> }>();
  const cardBlocks = new Set<string>();
  const wanted = new Set<string>();
  let done = 0;

  for (const [dir, files] of books) {
    const conf = await json(src, `${dir ? dir + "/" : ""}.siyuan/conf.json`);
    const order: Record<string, number> = (await json(src, `${dir ? dir + "/" : ""}.siyuan/sort.json`)) ?? {};
    const dirName = basename(dir);
    if (conf?.encrypted) { report.failed.push({ file: conf.name || dirName, error: "Encrypted notebook. Decrypt it in SiYuan, then export again." }); continue; }
    let nbId = ID_RE.test(dirName) ? dirName : null;
    const name = conf?.name || (nbId ? "SiYuan" : dirName || src.name.replace(/(\.sy)?\.zip$/i, "")) || "SiYuan";
    // A .sy.zip doesn't carry the notebook id. If its notes are already here, they show which one it was.
    if (!nbId || !db.query("SELECT 1 FROM notebooks WHERE id = ?").get(nbId)) {
      for (const f of files) { const r = getRow(idOf(f)); if (r) { nbId = r.notebook_id; break; } }
    }
    const nb = nbId ?? newId();
    if (!db.query("SELECT 1 FROM notebooks WHERE id = ?").get(nb)) createNotebook(name, nb, iconOf(conf?.icon), conf?.sort);
    report.notebooks.push(name);

    // Parents first, so each note's parent exists when it's written.
    files.sort((a, b) => a.split("/").length - b.split("/").length || (order[idOf(a)] ?? 0) - (order[idOf(b)] ?? 0));
    for (const f of files) {
      if (done++ % 20 === 0) { progress(name, done, sy.length); await Bun.sleep(0); }
      try {
        const root = JSON.parse(new TextDecoder().decode(await src.read(f))) as SyNode;
        const id = ID_RE.test(root.ID ?? "") ? root.ID! : idOf(f);
        const c = convertDoc({ ...root, ID: id }, { av: (x) => avs.get(x) ?? null });

        const avBlocks = new Set<string>();
        (function find(n: SyNode) { if (n.Type === "NodeAttributeView" && n.ID) avBlocks.add(n.ID); n.Children?.forEach(find); })(root);
        report.audit.checked++;
        if (sourceText(root) !== convertedText(c.content, avBlocks)) report.audit.differing.push(c.title);
        for (const n of c.notes) {
          const e = changes.get(n.kind) ?? { count: 0, examples: new Set<string>() };
          e.count++;
          if (e.examples.size < 5) e.examples.add(n.detail ? `${c.title}: ${n.detail}` : c.title);
          changes.set(n.kind, e);
        }
        walk(c.content, (n) => {
          for (const u of [n.attrs?.src, ...(n.marks ?? []).map((m) => m.attrs?.href)]) if (typeof u === "string" && u.startsWith("assets/")) wanted.add(decodeURI_(u.split("?")[0]!));
          if (n.attrs?.ial?.["custom-riff-decks"]) cardBlocks.add(n.attrs.id);
        });
        if (c.ial["custom-riff-decks"]) cardBlocks.add(id);
        const cover = c.ial["title-img"]?.match(/url\(["']?(assets\/[^"')]+)/)?.[1];
        if (cover) wanted.add(decodeURI_(cover));
        if (c.icon.startsWith("emojis/")) wanted.add(c.icon);

        const up = parentFile(f);
        const doc = { id, notebookId: nb, title: c.title, icon: c.icon, content: c.content, ial: c.ial, created: idStamp(id), updated: c.updated || idStamp(id), imported: true };
        const have = getRow(id);
        if (!have) { createDoc({ ...doc, parentId: up && getRow(idOf(up)) ? idOf(up) : null, sort: order[id] ?? 1000 }, true); report.created++; }
        else if (have.deleted_at) report.trashed.push(c.title);
        else if (have.rev !== have.imported_rev) report.kept.push(have.title);
        else if (have.imported_updated === doc.updated && have.title === doc.title) report.unchanged++;
        else { replaceImported(id, doc); report.updated++; }
      } catch (e) {
        report.failed.push({ file: f, error: e instanceof Error ? e.message : String(e) });
      }
    }
  }

  /* files */
  const byAsset = new Map<string, string>();
  for (const f of src.files) { const m = f.match(/(?:^|\/)((?:assets|emojis)\/.+)$/); if (m && !byAsset.has(m[1]!)) byAsset.set(m[1]!, f); }
  // Everything in assets/ comes across, not only what a note mentions: nothing should go missing.
  const all = new Set([...[...byAsset.keys()].filter((k) => k.startsWith("assets/")), ...wanted]);
  let n = 0;
  for (const a of all) {
    if (n++ % 20 === 0) progress("Images and files", n, all.size);
    const from = byAsset.get(a);
    const to = a.startsWith("emojis/") ? join(ASSET_DIR, a) : join(ASSET_DIR, a.slice("assets/".length));
    if (!to.startsWith(ASSET_DIR + "/") && !to.startsWith(ASSET_DIR + "\\")) continue;
    if (!from) { if (existsSync(to)) report.assets.present++; else report.assets.missing.push(a); continue; }
    if (existsSync(to) && (await stat(to)).size > 0) { report.assets.present++; continue; }
    mkdirSync(dirname(to), { recursive: true });
    await src.copyTo(from, to);
    report.assets.copied++;
  }

  /* LaTeX macros. Only a workspace folder has them; SiYuan leaves its settings out of exports. */
  const conf = src.files.find((f) => /(^|\/)conf\/conf\.json$/.test(f)), macros = conf && (await json(src, conf))?.editor?.katexMacros;
  if (typeof macros === "string" && macros.trim()) {
    try { report.macros = addSiyuanMacros(macros); } catch { report.failed.push({ file: "SiYuan's KaTeX macros", error: "Couldn't read them. Copy them into the LaTeX preamble by hand." }); }
  }

  /* flashcards */
  const progressById = new Map<string, Card>();
  for (const f of src.files.filter((x) => /(^|\/)storage\/riff\/[^/]+\.cards$/.test(x))) {
    try { for (const top of decodeMulti(await src.read(f))) collectCards(top, progressById); } catch { report.failed.push({ file: f, error: "Couldn't read flashcard progress; those cards start fresh" }); }
  }
  const add = db.query("INSERT INTO cards (block_id, state, due, created) VALUES (?,?,?,?) ON CONFLICT (block_id) DO NOTHING RETURNING block_id");
  for (const id of new Set([...cardBlocks, ...progressById.keys()])) {
    if (!db.query("SELECT 1 FROM blk WHERE id = ?").get(id)) continue;
    const card = progressById.get(id) ?? createEmptyCard<Card>(stampToDate(idStamp(id)));
    if (add.get(id, JSON.stringify(card), card.due.toISOString(), new Date().toISOString())) progressById.has(id) ? report.cards.withProgress++ : report.cards.fresh++;
  }

  report.changes = [...changes].map(([kind, v]) => ({ kind, count: v.count, examples: [...v.examples] })).sort((a, b) => b.count - a.count);
  report.links = db.query<{ total: number; broken: number }, []>(
    "SELECT count(*) AS total, coalesce(sum(NOT EXISTS (SELECT 1 FROM blk t WHERE t.id = l.def_block_id)), 0) AS broken FROM links l").get()!;
  publish({ type: "tree" });
  return report;
}

const decodeURI_ = (u: string) => { try { return decodeURIComponent(u); } catch { return u; } };

/** SiYuan stores review progress as msgpack with Go field names. Take any object shaped like a card. */
function collectCards(x: any, out: Map<string, Card>) {
  if (!x || typeof x !== "object" || x instanceof Date) return;
  const bid = x.BID ?? x.BaseCard?.BID, c = x.C;
  if (typeof bid === "string" && c && typeof c === "object" && c.Due) {
    const date = (d: any) => (d instanceof Date && d.getFullYear() > 1970 ? d : undefined);
    out.set(bid, {
      due: date(c.Due) ?? new Date(), stability: Number(c.Stability) || 0, difficulty: Number(c.Difficulty) || 0, elapsed_days: Number(c.ElapsedDays) || 0,
      scheduled_days: Number(c.ScheduledDays) || 0, reps: Number(c.Reps) || 0, lapses: Number(c.Lapses) || 0, state: Number(c.State) || 0, learning_steps: 0,
      ...(date(c.LastReview) ? { last_review: date(c.LastReview) } : {}),
    } as Card);
    return;
  }
  for (const v of Object.values(x)) collectCards(v, out);
}
