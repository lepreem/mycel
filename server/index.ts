import { existsSync, readFileSync, statSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { basename, extname, join, normalize, resolve, sep } from "node:path";
import { newId } from "../shared/ids";
import { emptyDoc, type PMNode } from "../shared/pm";
import { addCard, nextCard, removeCard, review } from "./cards";
import { ASSET_DIR, DATA_DIR, db } from "./db";
import { graph, home, linksOf, runQuery, search, suggest } from "./discover";
import * as docs from "./docs";
import { HttpError } from "./docs";
import * as drive from "./drive";
import { subscribe } from "./events";
import { docMarkdown } from "./export";
import { importMarkdown } from "./import/markdown";
import { importSiyuan } from "./import/siyuan";
import { openSource } from "./import/source";
import { getPreamble, savePreamble } from "./preamble";
import { CSP, lockNetwork } from "./network";

lockNetwork();

const PORT = Number(process.env.PORT ?? 4747);
const HOST = process.env.HOST ?? "127.0.0.1";
const ROOT = resolve(import.meta.dir, "..");

/* ---------- the page ---------- */

/** The desktop app ships with the page already built. */
const READY = process.env.MYCEL_WEB;
const DEV = !READY && process.env.NODE_ENV === "development";
type Built = Map<string, { body: Blob; type: string }>;
let built: Promise<Built> | null = null;
async function build(): Promise<Built> {
  const r = await Bun.build({ entrypoints: [join(ROOT, "web/index.html")], target: "browser", minify: !DEV, splitting: false, define: { "process.env.NODE_ENV": JSON.stringify(DEV ? "development" : "production") }, naming: { asset: "[name]-[hash].[ext]", chunk: "[name]-[hash].[ext]", entry: "[name].[ext]" } });
  if (!r.success) throw new Error(r.logs.map(String).join("\n"));
  return new Map(r.outputs.map((o) => ["/" + basename(o.path), { body: o, type: o.type }]));
}
async function prebuilt(dir: string): Promise<Built> {
  return new Map([...new Bun.Glob("*").scanSync({ cwd: dir })].map((f) => { const b = Bun.file(join(dir, f)); return ["/" + f, { body: b, type: b.type }]; }));
}
const page = () => (DEV ? build() : (built ??= READY ? prebuilt(READY) : build()));

/* ---------- helpers ---------- */

const json = (data: unknown, status = 200) => Response.json(data ?? { ok: true }, { status });
const body = async <T = any>(req: Request): Promise<T> => { try { return (await req.json()) as T; } catch { throw new HttpError(400, "Bad request"); } };

/** The desktop app makes up a key each time it starts, so nothing but its own window gets in. */
const KEY = process.env.MYCEL_KEY;
const CALLBACK = "/api/drive/callback"; // reached from the browser after Google's sign-in; has its own one-time code

/** Only this computer's own pages may talk to the server. Stops other websites from reaching it. */
const EXTRA_HOSTS = (process.env.MYCEL_HOSTS ?? "").split(",").filter(Boolean);
function guard(req: Request, path: string) {
  if (KEY && path !== CALLBACK && req.headers.get("x-mycel-key") !== KEY) throw new HttpError(403, "Open Mycel from the app");
  const host = req.headers.get("host") ?? "";
  const name = host.replace(/:\d+$/, "");
  if (!["localhost", "127.0.0.1", "[::1]", ...EXTRA_HOSTS].includes(name)) throw new HttpError(403, "Open Mycel at localhost");
  const origin = req.headers.get("origin");
  if (origin && origin !== `http://${host}`) throw new HttpError(403, "Requests from other sites are blocked");
  if (!origin && req.method !== "GET" && req.headers.get("sec-fetch-site") && req.headers.get("sec-fetch-site") !== "same-origin") throw new HttpError(403, "Requests from other sites are blocked");
}

function asset(path: string): Response {
  const file = normalize(join(ASSET_DIR, decodeURIComponent(path)));
  if (!file.startsWith(ASSET_DIR + sep) || !existsSync(file) || !statSync(file).isFile()) return new Response("Not found", { status: 404 });
  const f = Bun.file(file);
  // An SVG or HTML file can hold scripts. Sandboxing it means opening one can't touch your notes.
  return new Response(f, { headers: { "content-security-policy": "default-src 'none'; style-src 'unsafe-inline'; img-src data:; media-src 'self'; sandbox", "x-content-type-options": "nosniff", "cache-control": "private, max-age=86400" } });
}

const OPENABLE = /\.(png|jpe?g|gif|webp|avif|svg|bmp|ico|mp4|webm|mov|m4v|mp3|wav|ogg|m4a|flac|pdf|zip|csv|txt|md|json|docx?|xlsx?|pptx?|epub)$/i;

/* ---------- importing ---------- */

let importing = false;
async function runImport(path: string, name: string) {
  if (importing) throw new HttpError(409, "An import is already running");
  importing = true;
  try {
    let src;
    try { src = await openSource(path, name); } catch (e) { throw new HttpError(400, e instanceof Error && /zip/.test(e.message) ? e.message : "Couldn't open that. Check the path and try again."); }
    try {
      return src.files.some((f) => f.endsWith(".sy")) ? { kind: "siyuan", report: await importSiyuan(src) } : { kind: "markdown", report: await importMarkdown(src) };
    } catch (e) {
      throw e instanceof HttpError ? e : new HttpError(400, e instanceof Error ? e.message : String(e));
    } finally { src.close(); }
  } finally { importing = false; }
}

/** SiYuan workspaces on this computer. */
function findSiyuan() {
  const paths = new Set([join(homedir(), "SiYuan"), join(homedir(), "Documents", "SiYuan")]);
  try { for (const p of JSON.parse(readFileSync(join(homedir(), ".config", "siyuan", "workspace.json"), "utf8"))) paths.add(String(p)); } catch {}
  return [...paths].filter((p) => existsSync(join(p, "data")));
}

/* ---------- routes ---------- */

type Ctx = { req: Request; url: URL; p: string[] };
const routes: [string, RegExp, (c: Ctx) => unknown][] = [];
const on = (method: string, path: string, fn: (c: Ctx) => unknown) => routes.push([method, new RegExp("^/api" + path.replace(/:\w+/g, "([^/]+)") + "$"), fn]);

on("GET", "/events", ({ req }) => { server.timeout(req, 0); return subscribe(); });
on("GET", "/tree", () => docs.tree());
on("GET", "/home", () => home());
on("GET", "/graph", () => graph());
on("GET", "/preamble", () => ({ text: getPreamble() }));
on("PUT", "/preamble", async ({ req }) => {
  const b = await body(req);
  if (typeof b.text !== "string" || b.text.length > 500_000) throw new HttpError(400, "That preamble is too long");
  savePreamble(b.text, b.client);
});
on("GET", "/tags", () => db.query("SELECT g.tag, count(*) AS n FROM doc_tags g JOIN docs d ON d.id = g.root_id WHERE d.deleted_at IS NULL GROUP BY g.tag ORDER BY n DESC, g.tag").all());
on("GET", "/search", ({ url }) => search(url.searchParams.get("q") ?? ""));
on("GET", "/suggest", ({ url }) => suggest(url.searchParams.get("q") ?? "", url.searchParams.get("not") ?? undefined));
on("POST", "/query", async ({ req }) => runQuery(String((await body(req)).sql ?? "")));

on("POST", "/notebooks", async ({ req }) => ({ id: docs.createNotebook(String((await body(req)).name ?? "")) }));
on("PATCH", "/notebooks/:id", async ({ req, p }) => {
  const b = await body(req);
  db.query("UPDATE notebooks SET name = coalesce(?, name), icon = coalesce(?, icon) WHERE id = ?").run(b.name?.trim() || null, b.icon ?? null, p[0]!);
  (await import("./events")).publish({ type: "tree" });
});
on("DELETE", "/notebooks/:id", ({ p }) => docs.deleteNotebook(p[0]!));

on("POST", "/docs", async ({ req }) => {
  const b = await body(req);
  return { id: docs.createDoc({ notebookId: b.notebookId, parentId: b.parentId, title: b.title, content: b.content }) };
});
on("GET", "/docs/:id", ({ p }) => docs.getDoc(p[0]!));
on("PUT", "/docs/:id", async ({ req, p }) => { const b = await body(req); return docs.saveContent(p[0]!, b.content, Number(b.rev), b.client); });
on("PATCH", "/docs/:id", async ({ req, p }) => docs.patchDoc(p[0]!, await body(req)));
on("DELETE", "/docs/:id", ({ p }) => ({ count: docs.trashDoc(p[0]!) }));
on("POST", "/docs/:id/move", async ({ req, p }) => docs.moveDoc(p[0]!, await body(req)));
on("POST", "/docs/:id/restore", ({ p }) => docs.restoreDoc(p[0]!));
on("GET", "/docs/:id/links", ({ p }) => linksOf(p[0]!));
on("GET", "/docs/:id/markdown", ({ p }) => {
  const d = docs.getDoc(p[0]!);
  return new Response(docMarkdown(d.id), { headers: { "content-type": "text/markdown; charset=utf-8", "content-disposition": `attachment; filename*=UTF-8''${encodeURIComponent(d.title)}.md` } });
});
on("GET", "/docs/:id/history", ({ p }) => db.query("SELECT id, title, created, reason, length(content) AS size FROM history WHERE doc_id = ? ORDER BY id DESC").all(p[0]!));
on("GET", "/history/:id", ({ p }) => {
  const h = db.query<{ content: string; title: string; created: string }, [number]>("SELECT title, content, created FROM history WHERE id = ?").get(Number(p[0]));
  if (!h) throw new HttpError(404, "That version is gone");
  return { ...h, content: JSON.parse(h.content) };
});
on("POST", "/history/:id/restore", ({ p }) => {
  const h = db.query<{ doc_id: string; content: string }, [number]>("SELECT doc_id, content FROM history WHERE id = ?").get(Number(p[0]));
  if (!h) throw new HttpError(404, "That version is gone");
  docs.snapshot(docs.getRow(h.doc_id)!, "Before restoring an older version", true);
  return docs.saveContent(h.doc_id, JSON.parse(h.content) as PMNode, null);
});
on("GET", "/trash", () => docs.listTrash());
on("DELETE", "/trash/:id", ({ p }) => docs.purgeDoc(p[0]!));
on("GET", "/blocks/:id", ({ p }) => { const b = docs.getBlock(p[0]!); if (!b) throw new HttpError(404, "Not found"); return b; });
on("POST", "/daily", async ({ req }) => ({ id: docs.dailyNote(String((await body(req)).day)) }));

on("GET", "/cards/next", () => nextCard());
on("POST", "/cards", async ({ req }) => addCard(String((await body(req)).blockId)));
on("DELETE", "/cards/:id", ({ p }) => removeCard(p[0]!));
on("POST", "/cards/:id/review", async ({ req, p }) => review(p[0]!, Number((await body(req)).rating)));

on("POST", "/assets", async ({ req, url }) => {
  const name = url.searchParams.get("name") || "file";
  const ext = extname(name).toLowerCase();
  if (!OPENABLE.test(name)) throw new HttpError(400, `${ext || "That kind of"} files can't be added`);
  const file = `${basename(name, extname(name)).replace(/[^\p{L}\p{N}._-]+/gu, "-").slice(0, 60) || "file"}-${newId()}${ext}`;
  await Bun.write(join(ASSET_DIR, file), await req.blob());
  return { src: `assets/${file}` };
});

on("GET", "/import/found", () => ({ workspaces: findSiyuan() }));
on("POST", "/import/path", async ({ req }) => {
  server.timeout(req, 0);
  const p = String((await body(req)).path ?? "").trim().replace(/^~(?=\/|$)/, homedir());
  return runImport(resolve(p), basename(p));
});
on("POST", "/import/upload", async ({ req, url }) => {
  server.timeout(req, 0);
  const dir = await mkdtemp(join(tmpdir(), "mycel-import-"));
  try {
    const file = join(dir, "import.zip");
    const w = Bun.file(file).writer();
    for await (const chunk of req.body as unknown as AsyncIterable<Uint8Array>) { w.write(chunk); await w.flush(); }
    await w.end();
    return await runImport(file, url.searchParams.get("name") ?? "Import.zip");
  } finally { await rm(dir, { recursive: true, force: true }); }
});

on("GET", "/drive", () => drive.driveStatus());
on("POST", "/drive/client", async ({ req }) => drive.saveClient(await body(req)));
on("POST", "/drive/export", ({ req }) => {
  const s = drive.driveStatus();
  if (!s.ready) return { needs: "setup" };
  if (!s.connected) return { needs: "google", url: drive.authUrl(`http://${req.headers.get("host")}`) };
  return { job: drive.startExport() };
});
on("POST", "/drive/disconnect", () => drive.disconnect());
on("GET", "/drive/callback", async ({ url }) => {
  let error = "";
  try { await drive.finishAuth(url.searchParams); } catch (e) { error = e instanceof Error ? e.message : String(e); }
  if (KEY) {
    if (error) drive.failed(error);
    console.log("signed-in"); // the app comes back to the front when it reads this
    const text = error || "You're signed in. Your notes are on their way to Google Drive.";
    return new Response(`<!doctype html><meta charset="utf-8"><meta name="color-scheme" content="light dark"><title>Mycel</title><body style="font:18px/1.5 system-ui;display:grid;place-content:center;height:90vh;text-align:center"><p>${Bun.escapeHTML(text)}<br>You can close this tab and go back to Mycel.`, { headers: { "content-type": "text/html; charset=utf-8", "content-security-policy": "default-src 'none'; style-src 'unsafe-inline'", "referrer-policy": "no-referrer" } });
  }
  return new Response(null, { status: 302, headers: { location: `/#/export${error ? `?error=${encodeURIComponent(error)}` : ""}` } });
});

/* ---------- server ---------- */

async function handle(req: Request): Promise<Response> {
  const url = new URL(req.url);
  try {
    guard(req, url.pathname);
    if (url.pathname.startsWith("/api/")) {
      for (const [m, re, fn] of routes) {
        const hit = m === req.method && url.pathname.match(re);
        if (!hit) continue;
        const r = await fn({ req, url, p: hit.slice(1).map(decodeURIComponent) });
        return r instanceof Response ? r : json(r);
      }
      throw new HttpError(404, "Not found");
    }
    if (url.pathname.startsWith("/assets/")) return asset(url.pathname.slice("/assets/".length));
    if (url.pathname === "/mermaid.js") return new Response(Bun.file(READY ? join(READY, "mermaid.js") : join(ROOT, "node_modules/mermaid/dist/mermaid.min.js")), { headers: { "cache-control": "max-age=86400" } });
    const out = (await page()).get(url.pathname === "/" ? "/index.html" : url.pathname);
    if (!out) return new Response("Not found", { status: 404 });
    const html = url.pathname === "/" || url.pathname === "/index.html";
    return new Response(out.body, {
      headers: { "content-type": html ? "text/html; charset=utf-8" : out.type, "cache-control": html || DEV ? "no-store" : "max-age=31536000, immutable", ...(html ? { "content-security-policy": CSP, "referrer-policy": "no-referrer" } : {}) },
    });
  } catch (e) {
    if (e instanceof HttpError) return json({ error: e.message, ...(e.body as object) }, e.status);
    console.error(e);
    return json({ error: "Something went wrong. The terminal running Mycel has the details." }, 500);
  }
}

if (!db.query("SELECT 1 FROM notebooks LIMIT 1").get()) {
  const nb = docs.createNotebook("Notes", newId(), "🍄");
  const { welcome } = await import("./welcome");
  docs.createDoc({ notebookId: nb, title: "Welcome to Mycel", icon: "👋", content: welcome() ?? emptyDoc() }, true);
}

if (!DEV) await page();
const serve = (port: number) => Bun.serve({ port, hostname: HOST, maxRequestBodySize: 64 * 1024 ** 3, idleTimeout: 120, fetch: handle });
function start() {
  // The app doesn't care which port it gets.
  try { return serve(PORT); } catch (e) { if (KEY && (e as { code?: string }).code === "EADDRINUSE") return serve(0); throw e; }
}
const server = start();
if (KEY) {
  const quit = () => { db.close(); process.exit(0); };
  process.on("SIGTERM", quit);
  // Its end of this pipe closes when the app goes away, even if it crashed.
  void (async () => { for await (const _ of Bun.stdin.stream()); quit(); })();
}
console.log(`Mycel is running at http://localhost:${server.port}\nYour notes are in ${DATA_DIR}`);
