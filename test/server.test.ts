// Runs the real server on an empty folder, with a stand-in for Google that misbehaves the way the
// real one can: dropped connections, partial uploads, expired and revoked sign-ins.
import { encode } from "@msgpack/msgpack";
import { Database } from "bun:sqlite";
import { afterAll, beforeAll, expect, test } from "bun:test";
import { createHash, randomBytes } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { openSource } from "../server/import/source";

const dir = mkdtempSync(join(tmpdir(), "mycel-test-")), data = join(dir, "data");
let app: Bun.Subprocess, base = "";

/* ---------- pretend Google ---------- */

const g = {
  calls: [] as string[], refresh: "refresh-1", access: "", revoked: false, folders: [] as string[], uploads: [] as Uint8Array[],
  got: new Uint8Array(), total: 0, drops: 0, expireOnce: false, badSum: false, verifierHash: "",
};
const google = Bun.serve({
  port: 0, maxRequestBodySize: 1e9,
  async fetch(req) {
    const u = new URL(req.url), path = u.pathname;
    g.calls.push(`${req.method} ${path}`);
    if (path === "/oauth2.googleapis.com/token") {
      const f = new URLSearchParams(await req.text());
      if (f.get("client_id") !== "cid" || f.get("client_secret") !== "secret") return Response.json({ error: "invalid_client" }, { status: 401 });
      if (f.get("grant_type") === "authorization_code") {
        if (f.get("code") !== "good" || createHash("sha256").update(f.get("code_verifier")!).digest("base64url") !== g.verifierHash) return Response.json({ error: "invalid_grant" }, { status: 400 });
        g.access = "a" + Math.random();
        return Response.json({ access_token: g.access, refresh_token: g.refresh, expires_in: 3599, scope: "https://www.googleapis.com/auth/drive.file" });
      }
      if (g.revoked || f.get("refresh_token") !== g.refresh) return Response.json({ error: "invalid_grant" }, { status: 400 });
      g.access = "a" + Math.random();
      return Response.json({ access_token: g.access, expires_in: 3599 });
    }
    if (g.expireOnce) { g.expireOnce = false; g.access = "gone"; }
    if (req.headers.get("authorization") !== `Bearer ${g.access}`) return Response.json({ error: { message: "Invalid Credentials" } }, { status: 401 });
    if (path === "/www.googleapis.com/drive/v3/files" && req.method === "GET") return Response.json({ files: g.folders.map((id) => ({ id })) });
    if (path === "/www.googleapis.com/drive/v3/files" && req.method === "POST") { g.folders.push("folder1"); return Response.json({ id: "folder1" }); }
    if (path === "/www.googleapis.com/drive/v3/files/folder1") return Response.json({ id: "folder1", trashed: false });
    if (path === "/www.googleapis.com/upload/drive/v3/files" && req.method === "POST") {
      const meta = (await req.json()) as any;
      if (meta.parents[0] !== "folder1") return Response.json({ error: { message: "bad parent" } }, { status: 400 });
      g.got = new Uint8Array(); g.total = Number(req.headers.get("x-upload-content-length"));
      return new Response(null, { headers: { location: "https://www.googleapis.com/upload/drive/v3/files?upload_id=u1" } });
    }
    if (path === "/www.googleapis.com/upload/drive/v3/files" && req.method === "PUT") {
      const range = req.headers.get("content-range")!, chunk = new Uint8Array(await req.arrayBuffer());
      const more = () => new Response(null, { status: 308, headers: g.got.length ? { range: `bytes=0-${g.got.length - 1}` } : {} });
      const take = (part: Uint8Array) => { const n = new Uint8Array(g.got.length + part.length); n.set(g.got); n.set(part, g.got.length); g.got = n; };
      if (!range.startsWith("bytes */")) {
        if (Number(range.match(/bytes (\d+)-/)![1]) !== g.got.length) return new Response("wrong offset", { status: 400 });
        if (g.drops-- > 0) { take(chunk.slice(0, 256 * 1024)); return new Response("oops", { status: 503 }); } // kept part of it, then failed
        take(chunk);
      }
      if (g.got.length < g.total) return more();
      g.uploads.push(g.got);
      return Response.json({ id: "file1", md5Checksum: g.badSum ? "nope" : createHash("md5").update(g.got).digest("hex"), webViewLink: "https://drive.google.com/file/d/file1/view" });
    }
    return new Response("?", { status: 404 });
  },
});

const call = async (path: string, method = "GET", body?: unknown) => {
  const r = await fetch(base + "/api" + path, { method, body: body === undefined ? undefined : body instanceof Uint8Array ? (body as Uint8Array<ArrayBuffer>) : JSON.stringify(body), redirect: "manual" });
  return r.headers.get("content-type")?.includes("json") ? ((await r.json()) as any) : r;
};
async function exported() {
  for (let i = 0; i < 400; i++) { const { job } = await call("/drive"); if (job.stage === "done" || job.stage === "error") return job; await Bun.sleep(50); }
  throw new Error("export never finished");
}

/** A folder shaped like a SiYuan workspace's data folder. */
function siyuan() {
  const root = join(dir, "SiYuan"), put = (p: string, x: unknown) => { const f = join(root, "data", p); mkdirSync(dirname(f), { recursive: true }); writeFileSync(f, x instanceof Uint8Array ? x : typeof x === "string" ? x : JSON.stringify(x)); };
  const para = (id: string, text: string, props = {}) => ({ ID: id, Type: "NodeParagraph", Properties: { id, ...props }, Children: [{ Type: "NodeText", Data: text }] });
  const doc = (id: string, title: string, ...c: unknown[]) => ({ ID: id, Spec: "1", Type: "NodeDocument", Properties: { id, title, updated: "20240501120000" }, Children: c });
  const nb = "20240101000000-aaaaaaa";
  put(`${nb}/.siyuan/conf.json`, { name: "Physics", icon: "1f4d4", sort: 1 });
  // This note has the same id as its notebook, which SiYuan's own guide does too.
  put(`${nb}/${nb}.sy`, doc(nb, "Overview", para("20240101000001-aaaaaaa", "Start here")));
  put(`${nb}/${nb}/20240102000000-bbbbbbb.sy`, doc("20240102000000-bbbbbbb", "Waves", para("20240102000001-bbbbbbb", "Light is a wave", { "custom-riff-decks": "20230218211946-2kw8jgx" }), { ID: "20240102000002-bbbbbbb", Type: "NodeParagraph", Children: [{ Type: "NodeImage", Children: [{ Type: "NodeLinkDest", Data: "assets/pic-20240102000000-ccccccc.png" }] }, { Type: "NodeTextMark", TextMarkType: "block-ref", TextMarkBlockRefID: nb, TextMarkBlockRefSubtype: "d", TextMarkTextContent: "Overview" }] }));
  put("assets/pic-20240102000000-ccccccc.png", new Uint8Array([1, 2, 3]));
  put("20240109000000-ddddddd/.siyuan/conf.json", { name: "Secret", encrypted: true });
  put("20240109000000-ddddddd/20240109000001-ddddddd.sy", "garbage");
  put("storage/riff/20230218211946-2kw8jgx.cards", encode({ c1: { CID: "c1", BID: "20240102000001-bbbbbbb", NDues: null, C: { Due: new Date("2031-02-03T04:05:06Z"), Stability: 42.5, Difficulty: 5.1, ElapsedDays: 3, ScheduledDays: 40, Reps: 7, Lapses: 1, State: 2, LastReview: new Date("2024-05-01T00:00:00Z") } } }));
  mkdirSync(join(root, "conf"));
  writeFileSync(join(root, "conf/conf.json"), JSON.stringify({ editor: { katexMacros: '{"\\\\RR":"\\\\mathbb{R}","\\\\abs":"|#1|"}' } }));
  return root;
}

beforeAll(async () => {
  app = Bun.spawn([process.execPath, join(import.meta.dir, "../server/index.ts")], { env: { ...process.env, PORT: "0", MYCEL_DATA: data, MYCEL_TEST_GOOGLE: google.url.origin }, stdout: "pipe", stderr: "inherit" });
  let out = "";
  for await (const c of app.stdout as ReadableStream<Uint8Array>) { out += new TextDecoder().decode(c); if (/localhost:(\d+)/.test(out)) break; }
  base = "http://localhost:" + out.match(/localhost:(\d+)/)![1];
}, 60_000);
afterAll(() => { app?.kill(); google.stop(true); rmSync(dir, { recursive: true, force: true }); });

test("a SiYuan workspace comes across, with flashcard progress", async () => {
  const { report } = await call("/import/path", "POST", { path: siyuan() });
  expect(report).toMatchObject({ created: 2, cards: { withProgress: 1, fresh: 0 }, macros: 2, assets: { copied: 1, missing: [] }, audit: { checked: 2, differing: [] } });
  expect(report.links.broken).toBe(0);
  expect(report.failed).toEqual([{ file: "Secret", error: "Encrypted notebook. Decrypt it in SiYuan, then export again." }]);
  const waves = await call("/docs/20240102000000-bbbbbbb");
  expect(waves).toMatchObject({ title: "Waves", parentId: "20240101000000-aaaaaaa", cards: ["20240102000001-bbbbbbb"] });
  const card = new Database(join(data, "mycel.db"), { readonly: true }).query<{ due: string; state: string }, []>("SELECT due, state FROM cards").get()!;
  expect(card.due).toBe("2031-02-03T04:05:06.000Z");
  expect(JSON.parse(card.state)).toMatchObject({ stability: 42.5, reps: 7, state: 2 });
});

test("LaTeX commands from SiYuan join your own, without replacing any", async () => {
  await call("/preamble", "PUT", { text: "\\newcommand{\\RR}{mine}" });
  const { report } = await call("/import/path", "POST", { path: join(dir, "SiYuan") });
  expect(report.macros).toBe(1);
  expect((await call("/preamble")).text).toBe("\\newcommand{\\RR}{mine}\n\n% From SiYuan\n\\newcommand{\\abs}[1]{|#1|}\n");
  expect((await call("/import/path", "POST", { path: join(dir, "SiYuan") })).report.macros).toBe(0);
});

test("importing again leaves notes you've edited alone", async () => {
  const d = await call("/docs/20240102000000-bbbbbbb");
  d.content.content[0].content[0].text = "Light is both";
  await call(`/docs/${d.id}`, "PUT", { content: d.content, rev: d.rev });
  const { report } = await call("/import/path", "POST", { path: join(dir, "SiYuan") });
  expect(report).toMatchObject({ created: 0, updated: 0, unchanged: 1, kept: ["Waves"] });
  expect((await call(`/docs/${d.id}`)).content.content[0].content[0].text).toBe("Light is both");
});

test("saving over someone else's newer version is refused", async () => {
  const d = await call("/docs/20240102000000-bbbbbbb");
  const r = await fetch(`${base}/api/docs/${d.id}`, { method: "PUT", body: JSON.stringify({ content: d.content, rev: d.rev - 1 }) });
  expect(r.status).toBe(409);
});

test("other websites can't reach the server", async () => {
  expect((await fetch(base + "/api/tree", { headers: { origin: "https://evil.example" } })).status).toBe(403);
  expect((await fetch(base + "/api/tree", { headers: { host: "evil.example" } })).status).toBe(403);
  expect((await fetch(base + "/api/docs", { method: "POST", body: "{}", headers: { "sec-fetch-site": "cross-site" } })).status).toBe(403);
  expect((await fetch(base + "/assets/..%2Fmycel.db")).status).toBe(404);
});

test("the desktop app's server only answers its own window, and goes away with it", async () => {
  const p = Bun.spawn([process.execPath, join(import.meta.dir, "../server/index.ts")], { env: { ...process.env, PORT: new URL(base).port, MYCEL_DATA: join(dir, "app"), MYCEL_KEY: "k", MYCEL_WEB: join(import.meta.dir, "../web") }, stdin: "pipe", stdout: "pipe", stderr: "inherit" });
  let out = "";
  for await (const c of p.stdout as ReadableStream<Uint8Array>) { out += new TextDecoder().decode(c); if (/localhost:(\d+)/.test(out)) break; }
  const url = "http://localhost:" + out.match(/localhost:(\d+)/)![1];
  expect(url).not.toBe(base); // that port was taken, so it found another
  expect((await fetch(url + "/api/tree")).status).toBe(403);
  expect((await fetch(url + "/api/tree", { headers: { "x-mycel-key": "k" } })).status).toBe(200);
  expect(await (await fetch(url + "/api/drive/callback?state=made-up")).text()).toContain("expired");
  p.stdin.end();
  expect(await p.exited).toBe(0);
}, 30_000);

test("the page can't load anything from outside", async () => {
  const csp = (await fetch(base)).headers.get("content-security-policy")!;
  expect(csp).toContain("default-src 'none'");
  expect(csp).not.toMatch(/https?:|\*/);
});

test("queries can read but not write", async () => {
  const found = await call("/query", "POST", { sql: "SELECT * FROM blocks WHERE content = 'Waves' AND type = 'd'" });
  expect(found.hits.map((h: any) => h.id)).toEqual(["20240102000000-bbbbbbb"]);
  for (const sql of ["DELETE FROM docs", "WITH a AS (SELECT 1) DELETE FROM docs"]) expect((await call("/query", "POST", { sql })).error).toBeString();
  expect((await call("/docs/20240102000000-bbbbbbb")).title).toBe("Waves");
});

test("export asks for setup, then sign-in, then does the rest", async () => {
  expect(await call("/drive/export", "POST")).toEqual({ needs: "setup" });
  expect((await call("/drive/client", "POST", { web: { client_id: "x", client_secret: "y" } })).error).toContain("Desktop app");
  await call("/drive/client", "POST", { installed: { client_id: "cid", client_secret: "secret" } });
  const { needs, url } = await call("/drive/export", "POST");
  expect(needs).toBe("google");
  const q = new URL(url).searchParams;
  expect(url).toStartWith("https://accounts.google.com/");
  expect(q.get("scope")).toBe("https://www.googleapis.com/auth/drive.file");
  expect(q.get("redirect_uri")).toBe(base + "/api/drive/callback");
  g.verifierHash = q.get("code_challenge")!;

  // Big enough to need more than one piece, and the connection drops twice on the way.
  await call(`/assets?name=big.zip`, "POST", new Uint8Array(randomBytes(20 * 1024 * 1024)));
  g.drops = 2;
  const back = (await call(`/drive/callback?code=good&state=${q.get("state")}`)) as Response;
  expect(back.headers.get("location")).toBe("/#/export");
  const job = await exported();
  expect(job.error).toBeUndefined();
  expect(job.result).toMatchObject({ notes: 3, assets: 2, link: "https://drive.google.com/file/d/file1/view" });
  expect(statSync(join(data, "google-token.json")).mode & 0o077).toBe(0);
}, 60_000);

test("what lands in Drive is everything, and none of the sign-in details", async () => {
  const zip = join(dir, "out.zip");
  writeFileSync(zip, g.uploads.at(-1)!);
  const src = await openSource(zip, "out.zip");
  expect(src.files).toContain("notes/Physics/Overview.md");
  expect(src.files).toContain("notes/Physics/Overview/Waves.md");
  expect(src.files).toContain("assets/pic-20240102000000-ccccccc.png");
  expect(src.files.some((f) => f.includes("google"))).toBe(false);
  const md = new TextDecoder().decode(await src.read("notes/Physics/Overview/Waves.md"));
  expect(md).toContain("Light is both");
  expect(md).toContain("../../../assets/pic-20240102000000-ccccccc.png");
  expect(md).toContain("[[Overview]]");
  expect(new TextDecoder().decode(await src.read("preamble.tex"))).toContain("From SiYuan");
  const copy = join(dir, "copy.db");
  writeFileSync(copy, await src.read("mycel.db"));
  expect(new Database(copy, { readonly: true }).query<{ n: number }, []>("SELECT count(*) AS n FROM docs").get()!.n).toBe(3);
  src.close();
});

test("the second export is one click, and survives an expired sign-in", async () => {
  g.calls.length = 0; g.expireOnce = true;
  expect((await call("/drive/export", "POST")).job.stage).toBe("packing");
  expect((await exported()).stage).toBe("done");
  expect(g.folders).toEqual(["folder1"]);
}, 60_000);

test("a copy that doesn't match is reported, not called done", async () => {
  g.badSum = true;
  await call("/drive/export", "POST");
  const job = await exported();
  g.badSum = false;
  expect(job.error).toContain("doesn't match");
}, 60_000);

test("a revoked permission leads back to Google's screen", async () => {
  g.revoked = true;
  await call("/drive/export", "POST");
  expect(await exported()).toMatchObject({ stage: "error", reconnect: true });
  expect((await call("/drive/export", "POST")).needs).toBe("google");
});

test("saying no on Google's screen exports nothing", async () => {
  const { url } = await call("/drive/export", "POST"), n = g.uploads.length;
  const back = (await call(`/drive/callback?error=access_denied&state=${new URL(url).searchParams.get("state")}`)) as Response;
  expect(decodeURIComponent(back.headers.get("location")!)).toContain("You said no");
  const forged = (await call("/drive/callback?code=good&state=made-up")) as Response;
  expect(decodeURIComponent(forged.headers.get("location")!)).toContain("expired");
  expect(g.uploads.length).toBe(n);
});

test("exported Markdown can be imported again", async () => {
  const before = (await call("/tree")).docs.length;
  const r = await call("/import/upload?name=out.zip", "POST", new Uint8Array(readFileSync(join(dir, "out.zip"))));
  expect(r.kind).toBe("markdown");
  const after = (await call("/tree")).docs;
  expect(after.length).toBe(before + 3 + 2); // three notes, and the notebooks they were in as folders
  expect(existsSync(join(data, "assets"))).toBe(true);
}, 60_000);
