// Export to Google Drive. One click: Google's consent screen the first time, nothing after that.
//
// Uses the drive.file scope, which only lets the app see files it created itself. It can't read
// anything else in your Drive.
import { createHash, randomBytes } from "node:crypto";
import { chmodSync, createReadStream, existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { open } from "node:fs/promises";
import { join } from "node:path";
import { DATA_DIR } from "./db";
import { HttpError } from "./docs";
import { buildExport } from "./export";
import { googleFetch } from "./network";

const CLIENT_FILE = join(DATA_DIR, "google-client.json");
const TOKEN_FILE = join(DATA_DIR, "google-token.json");
const SCOPE = "https://www.googleapis.com/auth/drive.file";
const FOLDER = "application/vnd.google-apps.folder";

type Client = { id: string; secret: string };
type Token = { refresh: string; folder?: string };
export type DriveJob = {
  stage: "idle" | "packing" | "uploading" | "done" | "error";
  done: number; total: number;
  error?: string;
  /** Google said the saved permission is no longer good. */
  reconnect?: boolean;
  result?: { name: string; size: number; link: string; notes: number; assets: number; at: string };
};
let job: DriveJob = { stage: "idle", done: 0, total: 0 };

function save(file: string, data: unknown) {
  writeFileSync(file, JSON.stringify(data), { mode: 0o600 });
  chmodSync(file, 0o600);
}
const load = <T>(file: string): T | null => { try { return existsSync(file) ? (JSON.parse(readFileSync(file, "utf8")) as T) : null; } catch { return null; } };

function client(): Client | null {
  const { MYCEL_GOOGLE_CLIENT_ID: id, MYCEL_GOOGLE_CLIENT_SECRET: secret } = process.env;
  return id && secret ? { id, secret } : load<Client>(CLIENT_FILE);
}
/** Takes the JSON file Google lets you download when you create an OAuth client. */
export function saveClient(json: any) {
  const c = json?.installed ?? json?.web;
  if (!c?.client_id || !c?.client_secret) throw new HttpError(400, "That isn't the JSON file from Google. It should be named client_secret_….json.");
  if (!json.installed) throw new HttpError(400, "This client is the “Web application” kind. Create one with the type “Desktop app” instead.");
  save(CLIENT_FILE, { id: c.client_id, secret: c.client_secret } satisfies Client);
  rmSync(TOKEN_FILE, { force: true });
}

export const driveStatus = () => ({ ready: !!client(), connected: !!load(TOKEN_FILE), job });
/** Sign-in went wrong in the browser; tell the app window. */
export function failed(error: string) { job = { stage: "error", done: 0, total: 0, error }; }
export function disconnect() { rmSync(TOKEN_FILE, { force: true }); }

/* ---------- sign-in ---------- */

const pending = new Map<string, { verifier: string; redirect: string; at: number }>();

export function authUrl(origin: string): string {
  const c = client();
  if (!c) throw new HttpError(400, "Google Drive isn't set up yet");
  const state = randomBytes(24).toString("base64url"), verifier = randomBytes(48).toString("base64url");
  const redirect = `${origin}/api/drive/callback`;
  for (const [k, v] of pending) if (Date.now() - v.at > 15 * 60_000) pending.delete(k);
  if (job.stage !== "packing" && job.stage !== "uploading") job = { stage: "idle", done: 0, total: 0 };
  pending.set(state, { verifier, redirect, at: Date.now() });
  return "https://accounts.google.com/o/oauth2/v2/auth?" + new URLSearchParams({
    client_id: c.id, redirect_uri: redirect, response_type: "code", scope: SCOPE, state, access_type: "offline", prompt: "consent",
    code_challenge: createHash("sha256").update(verifier).digest("base64url"), code_challenge_method: "S256",
  });
}

export async function finishAuth(params: URLSearchParams) {
  const p = pending.get(params.get("state") ?? "");
  pending.delete(params.get("state") ?? "");
  if (!p) throw new Error("That sign-in link has expired. Try the export button again.");
  if (params.get("error")) throw new Error(params.get("error") === "access_denied" ? "You said no on Google's screen, so nothing was exported." : `Google said: ${params.get("error")}`);
  const c = client()!;
  const r = await tokenCall({ grant_type: "authorization_code", code: params.get("code") ?? "", code_verifier: p.verifier, redirect_uri: p.redirect, client_id: c.id, client_secret: c.secret });
  if (!String(r.scope ?? SCOPE).includes("drive.file")) throw new Error("The Google Drive box wasn't ticked on Google's screen. Try again and tick it.");
  if (!r.refresh_token) throw new Error("Google didn't grant lasting access. Try again.");
  save(TOKEN_FILE, { refresh: r.refresh_token } satisfies Token);
  void startExport(r.access_token);
}

class Revoked extends Error {}
async function tokenCall(body: Record<string, string>): Promise<any> {
  const r = await googleFetch("https://oauth2.googleapis.com/token", { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body: new URLSearchParams(body).toString() });
  const j = (await r.json().catch(() => ({}))) as any;
  if (j.error === "invalid_grant") throw new Revoked("Google needs you to sign in again.");
  if (!r.ok) throw new Error(`Google sign-in failed: ${j.error_description ?? j.error ?? r.status}`);
  return j;
}

/* ---------- export ---------- */

export function startExport(accessToken?: string): DriveJob {
  if (job.stage === "packing" || job.stage === "uploading") return job;
  job = { stage: "packing", done: 0, total: 0 };
  void run(accessToken).catch((e) => {
    if (e instanceof Revoked) rmSync(TOKEN_FILE, { force: true });
    job = { ...job, stage: "error", error: e instanceof Error ? e.message : String(e), reconnect: e instanceof Revoked };
  });
  return job;
}

async function run(accessToken?: string) {
  const c = client(), t = load<Token>(TOKEN_FILE);
  if (!c || !t) throw new Revoked("Sign in to Google first.");
  let access = accessToken ?? "", expires = accessToken ? Date.now() + 50 * 60_000 : 0;
  // Access tokens last an hour; a big first upload can outlive one.
  const bearer = async (force = false) => {
    if (force || Date.now() > expires) {
      const r = await tokenCall({ grant_type: "refresh_token", refresh_token: t.refresh, client_id: c.id, client_secret: c.secret });
      access = r.access_token;
      expires = Date.now() + (Number(r.expires_in ?? 3600) - 300) * 1000;
    }
    return `Bearer ${access}`;
  };
  // Find out about a revoked permission before packing everything up.
  await bearer();
  const pack = await buildExport((done, total) => { job = { ...job, done, total }; });
  try {
    job = { stage: "uploading", done: 0, total: pack.size };
    const folder = await exportFolder(t, bearer);
    const file = await upload(pack.path, pack.size, { name: pack.name, parents: [folder], mimeType: "application/zip" }, bearer);
    if (file.md5Checksum !== (await md5(pack.path))) throw new Error("The copy in Google Drive doesn't match the export. Try again.");
    job = {
      stage: "done", done: pack.size, total: pack.size,
      result: { name: pack.name, size: pack.size, link: file.webViewLink, notes: pack.notes, assets: pack.assets, at: new Date().toISOString() },
    };
  } finally {
    pack.cleanup();
  }
}

type Bearer = (force?: boolean) => Promise<string>;

async function api(url: string, bearer: Bearer, init: RequestInit = {}): Promise<Response> {
  for (let attempt = 0; ; attempt++) {
    let r: Response | null = null;
    try {
      r = await googleFetch(url, { ...init, headers: { ...(init.headers as Record<string, string>), authorization: await bearer() } });
    } catch (e) {
      if (e instanceof Revoked || attempt >= 5) throw e;
    }
    if (r && r.status === 401 && attempt === 0) { await bearer(true); continue; }
    if (r && r.status < 500 && r.status !== 429) {
      if (r.ok || r.status === 404) return r;
      const j = (await r.json().catch(() => ({}))) as any;
      const reason = j.error?.errors?.[0]?.reason ?? "";
      if (reason === "storageQuotaExceeded") throw new Error("Your Google Drive is full.");
      if (reason === "accessNotConfigured") throw new Error("The Google Drive API is switched off for your Google Cloud project. Enable it, wait a minute, and try again.");
      throw new Error(`Google Drive said no: ${j.error?.message ?? r.status}`);
    }
    if (attempt >= 5) throw new Error("Google Drive isn't responding. Try again later.");
    await Bun.sleep(Math.min(16_000, 500 * 2 ** attempt));
  }
}

async function exportFolder(t: Token, bearer: Bearer): Promise<string> {
  if (t.folder) {
    const r = await api(`https://www.googleapis.com/drive/v3/files/${t.folder}?fields=id,trashed`, bearer);
    if (r.ok && !((await r.json()) as any).trashed) return t.folder;
  }
  const q = `name = 'Mycel' and mimeType = '${FOLDER}' and trashed = false`;
  const found = (await (await api(`https://www.googleapis.com/drive/v3/files?${new URLSearchParams({ q, fields: "files(id)" })}`, bearer)).json()) as any;
  let id: string | undefined = found.files?.[0]?.id;
  if (!id) {
    const made = await api("https://www.googleapis.com/drive/v3/files?fields=id", bearer, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ name: "Mycel", mimeType: FOLDER }) });
    id = ((await made.json()) as any).id as string;
  }
  save(TOKEN_FILE, { ...t, folder: id } satisfies Token);
  return id;
}

const CHUNK = 16 * 1024 * 1024; // Google wants a multiple of 256 KiB

async function upload(path: string, size: number, meta: object, bearer: Bearer): Promise<any> {
  const start = await api("https://www.googleapis.com/upload/drive/v3/files?uploadType=resumable&fields=id,md5Checksum,webViewLink", bearer, {
    method: "POST", headers: { "content-type": "application/json; charset=UTF-8", "x-upload-content-type": "application/zip", "x-upload-content-length": String(size) }, body: JSON.stringify(meta),
  });
  const session = start.headers.get("location");
  if (!session) throw new Error("Google Drive didn't start the upload. Try again.");
  const fh = await open(path);
  try {
    let at = 0, fails = 0;
    while (true) {
      const len = Math.min(CHUNK, size - at);
      const buf = new Uint8Array(len);
      if (len) await fh.read(buf, 0, len, at);
      let r: Response | null = null;
      // After a failure, ask how much arrived instead of guessing.
      const range = fails ? `bytes */${size}` : `bytes ${at}-${at + len - 1}/${size}`;
      try { r = await googleFetch(session, { method: "PUT", headers: { authorization: await bearer(), "content-range": range }, body: fails ? undefined : buf }); } catch (e) { if (e instanceof Revoked) throw e; }
      if (r?.status === 200 || r?.status === 201) return await r.json();
      if (r?.status === 308) {
        const got = r.headers.get("range")?.match(/-(\d+)$/);
        at = got ? Number(got[1]) + 1 : 0;
        fails = 0;
        job = { ...job, done: at };
        continue;
      }
      if (r && r.status < 500 && r.status !== 429) throw new Error(`Google Drive stopped the upload (${r.status}). Try again.`);
      if (++fails > 8) throw new Error("The connection to Google Drive kept dropping. Try again later.");
      await Bun.sleep(Math.min(30_000, 1000 * 2 ** (fails - 1)));
    }
  } finally {
    await fh.close();
  }
}

async function md5(path: string) {
  const h = createHash("md5");
  for await (const c of createReadStream(path)) h.update(c as Buffer);
  return h.digest("hex");
}
