// Fills in live queries and diagrams. Both are plain DOM owned by the editor's node views.
import { bus } from "../bus";
import { api, isDark, openId, type Hit } from "../store";
import { el } from "./schema";

type Query = { sql: string; list: HTMLElement; foot: HTMLElement; editable: boolean; edit: () => void };
async function query({ sql, list, foot, editable, edit }: Query) {
  foot.textContent = "";
  const b = (label: string, run: () => void) => { const x = el("button", "chip-btn", label) as HTMLButtonElement; x.type = "button"; x.addEventListener("click", run); return x; };
  const count = el("span");
  foot.append(count);
  if (editable) foot.append(b("Edit query", edit));
  foot.append(b("Refresh", () => void query({ sql, list, foot, editable, edit })));
  try {
    const r = await api<{ hits: Hit[] } | { columns: string[]; rows: unknown[][] }>("/query", "POST", { sql });
    list.textContent = "";
    if ("columns" in r) {
      const t = el("table"), head = el("tr");
      for (const c of r.columns) head.append(el("th", "", c));
      t.append(head);
      for (const row of r.rows) { const tr = el("tr"); for (const v of row) tr.append(el("td", "", v === null ? "" : String(v).slice(0, 200))); t.append(tr); }
      list.append(t);
      count.textContent = `${r.rows.length} ${r.rows.length === 1 ? "row" : "rows"}`;
      return;
    }
    for (const h of r.hits) {
      const a = el("button", "query-hit") as HTMLButtonElement;
      a.type = "button";
      a.append(el("span", "query-text", h.content.slice(0, 280) || "Empty block"), el("span", "query-from", h.title));
      a.addEventListener("click", (e) => void openId(h.id, e.altKey));
      list.append(a);
    }
    count.textContent = r.hits.length ? `${r.hits.length} ${r.hits.length === 1 ? "result" : "results"}` : "Nothing matches yet";
  } catch (e) {
    list.textContent = "";
    list.append(el("p", "query-error", e instanceof Error ? e.message : String(e)));
  }
}
bus.on("query", (q) => void query(q));

let mermaid: Promise<any> | null = null;
const loadMermaid = () => (mermaid ??= new Promise((ok, no) => {
  const s = document.createElement("script");
  s.src = "/mermaid.js";
  s.onload = () => ok((window as any).mermaid);
  s.onerror = () => { mermaid = null; no(new Error("Couldn't load the diagram renderer")); };
  document.head.append(s);
}));
let n = 0;
bus.on("mermaid", async ({ code, out }: { code: string; out: HTMLElement }) => {
  if (!code.trim()) { out.textContent = ""; return; }
  const id = `mermaid-${++n}`;
  try {
    const m = await loadMermaid();
    m.initialize({ startOnLoad: false, securityLevel: "strict", theme: isDark() ? "dark" : "neutral", fontFamily: "Hanken Grotesk Variable, system-ui" });
    const { svg } = await m.render(id, code);
    out.innerHTML = svg; // Mermaid's strict mode strips scripts, and the page's policy blocks them anyway.
    out.classList.remove("is-error");
  } catch (e) {
    document.getElementById("d" + id)?.remove();
    out.textContent = `Diagram error: ${(e instanceof Error ? e.message : String(e)).split("\n")[0]}`;
    out.classList.add("is-error");
  }
});
