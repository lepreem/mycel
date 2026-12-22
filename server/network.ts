// The app talks to the outside world for one thing: exporting to your Google Drive. This file is
// what makes that true. The server's fetch refuses every other address, and the content security
// policy stops the page (and anything pasted or imported into a note) from loading remote content.
const GOOGLE = new Set(["oauth2.googleapis.com", "www.googleapis.com"]);

const realFetch = globalThis.fetch;
// Tests point this at a local stand-in for Google.
const standIn = process.env.MYCEL_TEST_GOOGLE;

export function lockNetwork() {
  const locked = async (input: string | URL | Request) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    throw new Error(`Blocked: Mycel doesn't connect to ${url.host}`);
  };
  globalThis.fetch = Object.assign(locked, { preconnect() {} }) as unknown as typeof fetch;
}

/** The only way out. Used by drive.ts and nothing else. */
export async function googleFetch(url: string, init?: RequestInit): Promise<Response> {
  const u = new URL(url);
  if (u.protocol !== "https:" || !GOOGLE.has(u.hostname)) throw new Error(`Blocked: ${u.host} isn't Google Drive`);
  const target = standIn ? standIn + "/" + u.hostname + u.pathname + u.search : url;
  // Never follow a redirect to some other host. Drive uses 308 to mean "keep uploading".
  const r = await realFetch(target, { ...init, redirect: "manual" });
  if (r.status >= 300 && r.status < 400 && r.status !== 308) throw new Error("Blocked: unexpected redirect from Google");
  return r;
}

export const CSP = [
  "default-src 'none'", "script-src 'self' 'wasm-unsafe-eval'", "style-src 'self' 'unsafe-inline'", "img-src 'self' data: blob:",
  "media-src 'self' blob:", "font-src 'self' data:", "connect-src 'self'", "frame-src 'self' about:", "manifest-src 'self'",
  "base-uri 'none'", "form-action 'none'", "frame-ancestors 'self'",
].join("; ");
