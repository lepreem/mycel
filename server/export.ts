// Everything out again: readable Markdown, every file, and the database itself for a full restore.
import { createWriteStream, existsSync, readdirSync, rmSync, statSync } from "node:fs";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pipeline } from "node:stream/promises";
import yazl from "yazl";
import { toMarkdown, type PMNode } from "../shared/pm";
import { ASSET_DIR, DATA_DIR, db } from "./db";
import { getPreamble } from "./preamble";

const safe = (s: string) => s.replace(/[\\/:*?"<>|\u0000-\u001f]/g, "-").replace(/^\.+/, "").trim().slice(0, 100) || "Untitled";

export function docMarkdown(id: string, assetPrefix = ""): string {
  const d = db.query<{ title: string; content: string; ial: string; created: string; updated: string }, [string]>("SELECT title, content, ial, created, updated FROM docs WHERE id = ?").get(id)!;
  const ial = JSON.parse(d.ial);
  const target = db.query<{ title: string; root_id: string }, [string]>("SELECT d.title, d.id AS root_id FROM blk b JOIN docs d ON d.id = b.root_id WHERE b.id = ? LIMIT 1");
  const body = toMarkdown(JSON.parse(d.content) as PMNode, {
    ref: (ref, label) => {
      const t = target.get(ref);
      if (!t) return label;
      const name = t.title.replace(/[[\]|#]/g, " ");
      return label === t.title || !label ? `[[${name}]]` : `[[${name}|${label.replace(/[[\]|\n]/g, " ")}]]`;
    },
    asset: (src) => (/^(assets|emojis)\//.test(src) ? assetPrefix + src : src),
  });
  const front = ["---", `title: ${JSON.stringify(d.title)}`, ...(ial.tags ? [`tags: [${ial.tags}]`] : []), `created: ${d.created}`, `updated: ${d.updated}`, "---", ""].join("\n");
  return `${front}\n${body}\n`;
}

function* files(dir: string, prefix = ""): Generator<string> {
  if (!existsSync(dir)) return;
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    if (e.isDirectory()) yield* files(join(dir, e.name), `${prefix}${e.name}/`);
    else if (e.isFile()) yield prefix + e.name;
  }
}

const README = `This is a full export from Mycel.

notes/     every note as Markdown, in the same folders as in the app. Opens in any editor.
assets/    every image and file your notes use.
preamble.tex   your own LaTeX commands, if you have any. Formulas in notes/ may use them.
mycel.db   the complete database: note history, flashcard progress, trash, everything.

To restore: quit Mycel, rename the Mycel folder in your home folder (to keep it as a spare), make a
new empty one, put mycel.db and assets/ in it, and start Mycel.
`;

/** Writes the export to a temporary zip. The caller deletes it with \`cleanup\`. */
export async function buildExport(onProgress: (done: number, total: number) => void = () => {}) {
  const dir = await mkdtemp(join(tmpdir(), "mycel-export-"));
  const cleanup = () => rmSync(dir, { recursive: true, force: true });
  try {
    const copy = join(dir, "mycel.db");
    db.query("VACUUM INTO ?").run(copy);
    const zip = new yazl.ZipFile();
    const name = `Mycel ${new Date().toISOString().slice(0, 16).replace("T", " ").replace(":", ".")}.zip`;
    const out = join(dir, "export.zip");
    const writing = pipeline(zip.outputStream, createWriteStream(out));

    type Row = { id: string; parent_id: string | null; notebook_id: string; title: string };
    const docs = db.query<Row, []>("SELECT id, parent_id, notebook_id, title FROM docs WHERE deleted_at IS NULL ORDER BY sort").all();
    const kids = new Map<string, Row[]>();
    for (const d of docs) { const k = d.parent_id ?? "book:" + d.notebook_id; // SiYuan can give a notebook and a note the same id
      kids.set(k, [...(kids.get(k) ?? []), d]); }
    const assets = [...files(ASSET_DIR)];
    const total = docs.length + assets.length;
    let done = 0, notes = 0;
    const unique = (used: Set<string>, title: string) => {
      const b = safe(title);
      let n = b;
      for (let i = 2; used.has(n.toLowerCase()); i++) n = `${b} (${i})`;
      used.add(n.toLowerCase());
      return n;
    };
    const go = async (key: string, path: string, depth: number) => {
      const used = new Set<string>();
      for (const d of kids.get(key) ?? []) {
        const n = unique(used, d.title);
        zip.addBuffer(Buffer.from(docMarkdown(d.id, "../".repeat(depth))), `${path}${n}.md`);
        notes++;
        if (++done % 25 === 0) { onProgress(done, total); await Bun.sleep(0); }
        await go(d.id, `${path}${n}/`, depth + 1);
      }
    };
    const usedBooks = new Set<string>();
    for (const nb of db.query<{ id: string; name: string }, []>("SELECT id, name FROM notebooks ORDER BY sort").all()) await go("book:" + nb.id, `notes/${unique(usedBooks, nb.name)}/`, 2);
    // Images and videos are already compressed.
    for (const f of assets) { zip.addFile(join(ASSET_DIR, f), `assets/${f}`, { compress: false }); done++; }
    // Databases as they were in SiYuan, kept by the importer.
    const originals = join(DATA_DIR, "siyuan-originals");
    for (const f of files(originals)) zip.addFile(join(originals, f), `siyuan-originals/${f}`);
    if (getPreamble().trim()) zip.addBuffer(Buffer.from(getPreamble()), "preamble.tex");
    zip.addFile(copy, "mycel.db");
    zip.addBuffer(Buffer.from(README), "README.txt");
    zip.end();
    await writing;
    onProgress(total, total);
    return { path: out, name, size: statSync(out).size, notes, assets: assets.length, cleanup };
  } catch (e) {
    cleanup();
    throw e;
  }
}
