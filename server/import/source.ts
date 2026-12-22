// One way to read an import, whether it's a zip or a folder. Zips are read entry by entry, never
// unpacked, so a multi-gigabyte export doesn't need memory or disk to match.
import { createWriteStream } from "node:fs";
import { copyFile, readdir, readFile, stat } from "node:fs/promises";
import { join, relative, sep } from "node:path";
import { pipeline } from "node:stream/promises";
import yauzl from "yauzl";

export type Source = {
  name: string;
  /** Every file, with forward slashes, relative to the root. */
  files: string[];
  has(path: string): boolean;
  read(path: string): Promise<Uint8Array>;
  copyTo(path: string, dest: string): Promise<void>;
  close(): void;
};

export async function openSource(path: string, name = path.split(/[\\/]/).pop() ?? "import"): Promise<Source> {
  return (await stat(path)).isDirectory() ? folder(path, name) : zip(path, name);
}

async function folder(root: string, name: string): Promise<Source> {
  const files: string[] = [];
  const skip = new Set(["node_modules", ".git", "history", "temp", "repo"]);
  async function go(dir: string) {
    for (const e of await readdir(dir, { withFileTypes: true })) {
      const p = join(dir, e.name);
      if (e.isDirectory()) { if (!skip.has(e.name)) await go(p); } else if (e.isFile()) files.push(relative(root, p).split(sep).join("/"));
    }
  }
  await go(root);
  const set = new Set(files);
  const full = (p: string) => { if (!set.has(p)) throw new Error(`Not in this folder: ${p}`); return join(root, p); };
  return { name, files, has: (p) => set.has(p), read: async (p) => new Uint8Array(await readFile(full(p))), copyTo: (p, d) => copyFile(full(p), d), close() {} };
}

async function zip(path: string, name: string): Promise<Source> {
  const z = await new Promise<yauzl.ZipFile>((ok, no) =>
    yauzl.open(path, { lazyEntries: true, autoClose: false }, (e, f) => (e || !f ? no(new Error("That file isn't a readable zip")) : ok(f))));
  const entries = new Map<string, yauzl.Entry>();
  // yauzl rejects names that are absolute or climb out with "..".
  await new Promise<void>((ok, no) => {
    z.on("entry", (e: yauzl.Entry) => { if (!e.fileName.endsWith("/")) entries.set(e.fileName, e); z.readEntry(); });
    z.once("end", ok);
    z.once("error", no);
    z.readEntry();
  });
  const stream = (p: string) => new Promise<NodeJS.ReadableStream>((ok, no) => {
    const e = entries.get(p);
    if (!e) return no(new Error(`Not in this zip: ${p}`));
    z.openReadStream(e, (err, s) => (err || !s ? no(err) : ok(s)));
  });
  return {
    name, files: [...entries.keys()], has: (p) => entries.has(p),
    async read(p) {
      const parts: Buffer[] = [];
      for await (const c of await stream(p)) parts.push(c as Buffer);
      return new Uint8Array(Buffer.concat(parts));
    },
    copyTo: async (p, d) => pipeline(await stream(p), createWriteStream(d)),
    close: () => z.close(),
  };
}
