// Tells every open tab what changed, over server-sent events.
export type Event =
  | { type: "tree" }
  | { type: "doc"; id: string; rev: number; client?: string }
  | { type: "preamble"; client?: string }
  | { type: "import"; stage: string; done: number; total: number };

const open = new Set<ReadableStreamDefaultController<Uint8Array>>();
const enc = new TextEncoder();
const send = (s: string) => {
  for (const c of open) try { c.enqueue(enc.encode(s)); } catch { open.delete(c); }
};
export const publish = (e: Event) => send(`data: ${JSON.stringify(e)}\n\n`);
setInterval(() => send(": still here\n\n"), 25_000).unref();

export function subscribe(): Response {
  let me: ReadableStreamDefaultController<Uint8Array>;
  return new Response(
    new ReadableStream<Uint8Array>({
      start(c) { me = c; open.add(c); c.enqueue(enc.encode(": hello\n\n")); },
      cancel() { open.delete(me); },
    }),
    { headers: { "content-type": "text/event-stream", "cache-control": "no-store" } },
  );
}
