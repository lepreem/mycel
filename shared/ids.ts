// Block and document ids use SiYuan's format (yyyyMMddHHmmss-xxxxxxx), so ids survive an import and
// every reference to them keeps working.
const ALPHABET = "0123456789abcdefghijklmnopqrstuvwxyz";
export const ID_RE = /^\d{14}-[0-9a-z]{7}$/;

export function stamp(d = new Date()): string {
  const p = (n: number, w = 2) => String(n).padStart(w, "0");
  return p(d.getFullYear(), 4) + p(d.getMonth() + 1) + p(d.getDate()) + p(d.getHours()) + p(d.getMinutes()) + p(d.getSeconds());
}

export function newId(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(7));
  let tail = "";
  for (const b of bytes) tail += ALPHABET[b % 36];
  return `${stamp()}-${tail}`;
}

export function stampToDate(s: string): Date {
  const n = (a: number, b: number) => Number(s.slice(a, b) || 0);
  return new Date(n(0, 4), Math.max(0, n(4, 6) - 1), n(6, 8) || 1, n(8, 10), n(10, 12), n(12, 14));
}

export const idStamp = (id: string) => (ID_RE.test(id) ? id.slice(0, 14) : stamp());
