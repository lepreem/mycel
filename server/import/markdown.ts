// Imports a folder or zip of Markdown (Obsidian vault, SiYuan's Markdown export, our own export).
import { mkdirSync } from "node:fs";
import { basename, extname, join, posix } from "node:path";
import { newId } from "../../shared/ids";
import { mdToDoc } from "../../shared/md";
import { walk } from "../../shared/pm";
import { ASSET_DIR } from "../db";
import { createDoc, createNotebook } from "../docs";
import { publish } from "../events";
import type { Source } from "./source";

export async function importMarkdown(src: Source) {
  const md = src.files.filter((f) => /\.(md|markdown)$/i.test(f) && !/(^|\/)(\.|__MACOSX)/.test(f)).sort((a, b) => a.split("/").length - b.split("/").length || a.localeCompare(b));
  if (!md.length) throw new Error("No notes in there. Give me a SiYuan .sy.zip or data export, or a zip of Markdown files.");
  const strip = (f: string) => f.replace(/\.(md|markdown)$/i, "");

  // Drop folders that wrap everything.
  let base = "";
  for (;;) {
    const seg = md[0]!.slice(base.length).split("/");
    if (seg.length < 2 || !md.every((f) => f.startsWith(base + seg[0] + "/"))) break;
    base += seg[0] + "/";
  }
  const name = (base.split("/").filter(Boolean).pop() ?? src.name).replace(/\.zip$/i, "");
  const nb = createNotebook(name);

  const ids = new Map<string, string>();
  for (const f of md) ids.set(strip(f), newId());
  const byName = new Map<string, string>();
  for (const [p, id] of ids) if (!byName.has(basename(p).toLowerCase())) byName.set(basename(p).toLowerCase(), id);
  const files = new Map(src.files.map((f) => [f.toLowerCase(), f]));
  const fileByName = new Map(src.files.map((f) => [basename(f).toLowerCase(), f]));

  const folderDoc = (dir: string): string | null => {
    if (!dir || dir + "/" === base || base.startsWith(dir + "/")) return null;
    const own = ids.get(dir);
    if (own && made.has(own)) return own;
    if (folders.has(dir)) return folders.get(dir)!;
    const id = createDoc({ notebookId: nb, parentId: folderDoc(posix.dirname(dir) === "." ? "" : posix.dirname(dir)), title: basename(dir) }, true);
    folders.set(dir, id);
    return id;
  };
  const made = new Set<string>(), folders = new Map<string, string>(), copied = new Map<string, string>(), missing = new Set<string>();
  mkdirSync(ASSET_DIR, { recursive: true });

  let done = 0;
  for (const f of md) {
    if (done++ % 20 === 0) { publish({ type: "import", stage: name, done, total: md.length }); await Bun.sleep(0); }
    const dir = posix.dirname(f) === "." ? "" : posix.dirname(f);
    let raw = new TextDecoder().decode(await src.read(f));
    let title = basename(strip(f));
    const ial: Record<string, string> = {};
    const fm = raw.match(/^---\n([\s\S]*?)\n---\n?/);
    if (fm) {
      raw = raw.slice(fm[0].length);
      const tags = fm[1]!.match(/^tags:\s*(?:\[(.*)\]|((?:\n\s*- .*)+)|(.+))/m);
      const list = (tags?.[1] ?? tags?.[3])?.split(/[,\s]+/) ?? tags?.[2]?.split("\n").map((l) => l.replace(/^\s*- /, ""));
      if (list) ial.tags = list.map((t) => t.replace(/["'#]/g, "").trim()).filter(Boolean).join(",");
      title = fm[1]!.match(/^title:\s*["']?(.+?)["']?\s*$/m)?.[1] ?? title;
    }
    // A first heading that only repeats the title would show it twice.
    raw = raw.replace(/^\s*# (.+)\n/, (m, h) => (h.trim() === title ? "" : m));
    const doc = mdToDoc(raw, (target) => {
      const t = strip(target.split("#")[0]!);
      return ids.get(posix.normalize(posix.join(dir, t))) ?? ids.get(base + t) ?? (/\//.test(target) ? undefined : byName.get(t.toLowerCase())) ?? null;
    });
    const wants: { attrs: Record<string, any>; key: string }[] = [];
    walk(doc, (n) => {
      if (n.type === "image") wants.push({ attrs: n.attrs!, key: "src" });
      for (const m of n.marks ?? []) if (m.type === "link") wants.push({ attrs: m.attrs!, key: "href" });
    });
    for (const w of wants) {
      const url = String(w.attrs[w.key] ?? "");
      if (/^([a-z][a-z\d+.-]*:|#|\/\/)/i.test(url)) continue;
      let p = url.split(/[?#]/)[0]!;
      try { p = decodeURIComponent(p); } catch {}
      const from = files.get(posix.normalize(posix.join(dir, p)).toLowerCase()) ?? files.get((base + p.replace(/^\//, "")).toLowerCase()) ?? fileByName.get(basename(p).toLowerCase());
      if (!from || /\.(md|markdown)$/i.test(from)) { if (w.key === "src") missing.add(url); continue; }
      if (!copied.has(from)) {
        const ext = extname(from);
        const to = `${basename(from, ext).replace(/[^\p{L}\p{N}._-]+/gu, "-").slice(0, 80)}-${newId()}${ext}`;
        await src.copyTo(from, join(ASSET_DIR, to));
        copied.set(from, `assets/${to}`);
      }
      w.attrs[w.key] = copied.get(from);
    }
    const id = ids.get(strip(f))!;
    createDoc({ id, notebookId: nb, parentId: folderDoc(dir), title, content: doc, ial }, true);
    made.add(id);
  }
  publish({ type: "tree" });
  return { notebook: name, created: md.length, folders: folders.size, assets: { copied: copied.size, missing: [...missing] } };
}
