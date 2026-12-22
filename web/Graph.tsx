// The graph. One canvas engine, used full screen and as the small map beside a note.
import { forceCollide, forceLink, forceManyBody, forceSimulation, forceX, forceY, type Simulation } from "d3-force";
import { stratify, tree as d3tree } from "d3-hierarchy";
import { Pause, Play, Route as RouteIcon, X } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { stampToDate } from "../shared/ids";
import { bus } from "./bus";
import { book, openDoc, plural, tree, useApi } from "./store";

type RawNode = { id: string; title: string; icon: string; nb: string; parent: string | null; created: string; words: number };
export type GraphData = { nodes: RawNode[]; refs: { s: string; t: string; n: number }[]; tags: { id: string; tag: string }[]; ghosts: { s: string; t: string; w: number }[] };
type N = { id: string; title: string; kind: "doc" | "tag" | "book"; color: number; r: number; t: number; x: number; y: number; vx?: number; vy?: number; fx?: number | null; fy?: number | null; tx?: number; ty?: number; pop: number };
type L = { source: N; target: N; kind: "parent" | "ref" | "tag" | "ghost" };
type Options = { layout: "web" | "tree"; parents: boolean; refs: boolean; tags: boolean; ghosts: boolean; hidden: Set<string>; query: string };
const LIMITS = { labels: 60 };

function assemble(d: GraphData, books: string[], o: Options, focus?: { id: string; depth: number }): { nodes: N[]; links: L[] } {
  const slot = (nb: string) => { const i = books.indexOf(nb); return i >= 0 && i < 8 ? i + 1 : 0; };
  let docs = d.nodes.filter((n) => !o.hidden.has(n.nb));
  const map = new Map<string, N>(), links: L[] = [];
  if (focus) {
    const near = new Map<string, Set<string>>();
    const add = (a: string, b: string) => { (near.get(a) ?? near.set(a, new Set()).get(a)!).add(b); (near.get(b) ?? near.set(b, new Set()).get(b)!).add(a); };
    d.refs.forEach((r) => add(r.s, r.t));
    d.nodes.forEach((n) => n.parent && add(n.id, n.parent));
    let ring = [focus.id];
    const keep = new Set(ring);
    for (let i = 0; i < focus.depth; i++) { ring = ring.flatMap((x) => [...(near.get(x) ?? [])]).filter((x) => !keep.has(x) && keep.add(x)); if (keep.size > 150) break; }
    docs = docs.filter((n) => keep.has(n.id));
  }
  const degree = new Map<string, number>();
  for (const r of d.refs) for (const x of [r.s, r.t]) degree.set(x, (degree.get(x) ?? 0) + 1);
  for (const n of d.nodes) if (n.parent) degree.set(n.parent, (degree.get(n.parent) ?? 0) + 0.5);
  docs.forEach((n, i) => {
    const a = i * 2.39996, rad = 14 * Math.sqrt(i);
    map.set(n.id, { id: n.id, title: n.title, kind: "doc", color: slot(n.nb), r: 3.5 + Math.min(13, Math.sqrt(degree.get(n.id) ?? 0) * 2.1), t: +stampToDate(n.created), x: Math.cos(a) * rad, y: Math.sin(a) * rad, pop: 1 });
  });
  const link = (a: string, b: string, kind: L["kind"]) => { const s = map.get(a), t = map.get(b); if (s && t) links.push({ source: s, target: t, kind }); };
  if (o.layout === "tree" && !focus) {
    for (const nb of new Set(docs.map((n) => n.nb))) map.set(book(nb), { id: book(nb), title: "", kind: "book", color: slot(nb), r: 9, t: 0, x: 0, y: 0, pop: 1 });
    for (const n of docs) if (!n.parent || !map.has(n.parent)) link(book(n.nb), n.id, "parent");
  }
  if (o.parents || o.layout === "tree") for (const n of docs) if (n.parent) link(n.parent, n.id, "parent");
  if (o.refs) for (const r of d.refs) link(r.s, r.t, "ref");
  if (o.ghosts) for (const g of d.ghosts) link(g.s, g.t, "ghost");
  if (o.tags) {
    const count = new Map<string, number>();
    for (const t of d.tags) if (map.has(t.id)) count.set(t.tag, (count.get(t.tag) ?? 0) + 1);
    for (const [tag, n] of count) map.set("#" + tag, { id: "#" + tag, title: "#" + tag, kind: "tag", color: -1, r: 3 + Math.min(9, Math.sqrt(n) * 1.8), t: Math.min(...d.tags.filter((x) => x.tag === tag && map.has(x.id)).map((x) => map.get(x.id)!.t)), x: Math.random() * 200 - 100, y: Math.random() * 200 - 100, pop: 1 });
    for (const t of d.tags) link(t.id, "#" + t.tag, "tag");
  }
  return { nodes: [...map.values()], links };
}

/** Radial tree: notebooks in the middle, notes branching outwards. */
function layTree(nodes: N[], links: L[]) {
  const parent = new Map<string, string>();
  for (const l of links) if (l.kind === "parent") parent.set(l.target.id, l.source.id);
  const list = nodes.filter((n) => n.kind !== "tag");
  const root = stratify<{ id: string; p: string | null }>().id((d) => d.id).parentId((d) => d.p)([{ id: "root", p: null }, ...list.map((n) => ({ id: n.id, p: parent.get(n.id) ?? "root" }))]);
  const depth = root.height, perRing: number[] = [];
  root.each((h) => { perRing[h.depth] = (perRing[h.depth] ?? 0) + 1; });
  // Wide enough that the fullest ring has room for its notes.
  const radius = Math.max(depth * 95, ...perRing.map((n, d) => (d ? (n * 17 * depth) / (d * 2 * Math.PI) : 0)));
  const laid = d3tree<{ id: string; p: string | null }>().size([2 * Math.PI, radius]).separation((a, b) => (a.parent === b.parent ? 1 : 2) / Math.max(1, a.depth))(root);
  const by = new Map(nodes.map((n) => [n.id, n]));
  laid.each((h) => { const n = by.get(h.data.id); if (n) { n.tx = Math.cos(h.x - Math.PI / 2) * h.y; n.ty = Math.sin(h.x - Math.PI / 2) * h.y; } });
}

class Engine {
  nodes: N[] = []; links: L[] = []; near = new Map<string, Set<string>>();
  sim: Simulation<N, any> | null = null;
  view = { x: 0, y: 0, k: 1 }; goal: { x: number; y: number; k: number } | null = null;
  hover: N | null = null; drag: N | null = null; path: string[] = []; pathEnds: string[] = []; match: Set<string> | null = null; focusId?: string;
  time = Infinity; frame = 0; ctx: CanvasRenderingContext2D; colors: Record<string, string> = {}; sprites = new Map<string, HTMLCanvasElement>();
  touched = false; needs = true; still = matchMedia("(prefers-reduced-motion: reduce)").matches; mode: "web" | "tree" = "web"; dark = false; w = 0; h = 0;
  constructor(public canvas: HTMLCanvasElement, public mini: boolean) { this.ctx = canvas.getContext("2d")!; this.theme(); this.resize(); this.loop(); }

  theme() {
    const s = getComputedStyle(document.documentElement);
    for (const k of ["ink", "ink-2", "ink-3", "line", "paper", "accent", ...Array.from({ length: 9 }, (_, i) => `s${i}`)]) this.colors[k] = s.getPropertyValue(`--${k}`).trim();
    this.dark = document.documentElement.dataset.theme === "dark";
    this.sprites.clear();
    this.needs = true;
  }
  color = (n: N) => (n.kind === "tag" ? this.colors["ink-3"]! : this.colors[`s${n.color}`]!);

  set(nodes: N[], links: L[], mode: "web" | "tree", focusId?: string) {
    const old = new Map(this.nodes.map((n) => [n.id, n]));
    for (const n of nodes) { const o = old.get(n.id); if (o) { n.x = o.x; n.y = o.y; } n.tx = n.ty = undefined; }
    this.nodes = nodes; this.links = links; this.mode = mode; this.focusId = focusId;
    this.near.clear();
    for (const l of links) { if (l.kind === "ghost") continue; for (const [a, b] of [[l.source.id, l.target.id], [l.target.id, l.source.id]] as const) (this.near.get(a) ?? this.near.set(a, new Set()).get(a)!).add(b); }
    this.sim?.stop();
    if (mode === "tree") { this.sim = null; layTree(nodes, links); if (this.still) for (const n of nodes) if (n.tx !== undefined) { n.x = n.tx; n.y = n.ty!; } }
    else {
      const strength = { parent: 0.5, ref: 0.22, tag: 0.12, ghost: 0.03 }, dist = { parent: 34, ref: 70, tag: 60, ghost: 110 };
      this.sim = forceSimulation(nodes).stop()
        .force("link", forceLink<N, any>(links).strength((l) => strength[l.kind as L["kind"]]).distance((l) => dist[l.kind as L["kind"]]))
        .force("charge", forceManyBody<N>().strength((n) => -46 - n.r * 9).theta(0.95).distanceMax(700))
        .force("collide", forceCollide<N>((n) => n.r + 3)).force("x", forceX(0).strength(0.045)).force("y", forceY(0).strength(0.045));
      // Settle most of it before showing anything, within a time budget.
      const until = performance.now() + (old.size ? 0 : this.mini ? 80 : 350);
      while (this.sim.alpha() > 0.06 && performance.now() < until) this.sim.tick();
    }
    if (!this.touched || !old.size) this.fit(!old.size);
    this.needs = true;
  }

  bounds() {
    let a = Infinity, b = Infinity, c = -Infinity, d = -Infinity;
    for (const n of this.nodes) { const x = n.tx ?? n.x, y = n.ty ?? n.y; a = Math.min(a, x - n.r); b = Math.min(b, y - n.r); c = Math.max(c, x + n.r); d = Math.max(d, y + n.r); }
    return this.nodes.length ? { a, b, c, d } : { a: -50, b: -50, c: 50, d: 50 };
  }
  fit(now = false) {
    const { a, b, c, d } = this.bounds(), pad = this.mini ? 24 : 70;
    const k = Math.min(this.mini ? 1.6 : 2, Math.max(0.05, Math.min((this.w - pad * 2) / (c - a || 1), (this.h - pad * 2) / (d - b || 1))));
    this.goal = { k, x: -((a + c) / 2) * k, y: -((b + d) / 2) * k };
    if (now || this.still) { this.view = this.goal; this.goal = null; }
    this.needs = true;
  }
  center(n: N) { const k = Math.max(this.view.k, 1.2); this.goal = { k, x: -n.x * k, y: -n.y * k }; this.touched = true; this.needs = true; }
  resize() {
    const r = this.canvas.getBoundingClientRect(), dpr = Math.min(2, devicePixelRatio || 1);
    this.w = r.width; this.h = r.height;
    this.canvas.width = Math.round(r.width * dpr); this.canvas.height = Math.round(r.height * dpr);
    this.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    if (!this.touched && this.nodes.length) this.fit(true);
    this.needs = true;
  }
  world(x: number, y: number) { return { x: (x - this.w / 2 - this.view.x) / this.view.k, y: (y - this.h / 2 - this.view.y) / this.view.k }; }
  at(x: number, y: number): N | null {
    const p = this.world(x, y), slack = 7 / this.view.k;
    let best: N | null = null, bd = Infinity;
    for (const n of this.nodes) { if (n.t > this.time) continue; const d = Math.hypot(n.x - p.x, n.y - p.y) - n.r; if (d < slack && d < bd) { bd = d; best = n; } }
    return best;
  }
  zoom(f: number, x: number, y: number) {
    const k = Math.min(6, Math.max(0.04, this.view.k * f)), r = k / this.view.k, cx = x - this.w / 2, cy = y - this.h / 2;
    this.view = { k, x: cx - (cx - this.view.x) * r, y: cy - (cy - this.view.y) * r };
    this.goal = null; this.touched = true; this.needs = true;
  }
  warm(a = 0.25) { if (this.sim && this.sim.alpha() < a) this.sim.alpha(a); this.needs = true; }

  findPath(a: string, b: string): string[] {
    const from = new Map<string, string | null>([[a, null]]);
    let q = [a];
    while (q.length && !from.has(b)) { const next: string[] = []; for (const x of q) for (const y of this.near.get(x) ?? []) if (!from.has(y)) { from.set(y, x); next.push(y); } q = next; }
    if (!from.has(b)) return [];
    const out: string[] = [];
    for (let x: string | null = b; x; x = from.get(x)!) out.unshift(x);
    return out;
  }

  glow(color: string) {
    let s = this.sprites.get(color);
    if (!s) {
      s = document.createElement("canvas"); s.width = s.height = 64;
      const c = s.getContext("2d")!, g = c.createRadialGradient(32, 32, 0, 32, 32, 32);
      c.globalAlpha = 0.55; g.addColorStop(0, color); g.addColorStop(1, "transparent");
      c.fillStyle = g; c.fillRect(0, 0, 64, 64);
      this.sprites.set(color, s);
    }
    return s;
  }

  loop = () => {
    this.frame = requestAnimationFrame(this.loop);
    let moving = false;
    if (this.sim && this.sim.alpha() > 0.004) { this.sim.tick(); moving = true; if (!this.touched && !this.goal && this.sim.alpha() < 0.05) this.fit(); }
    if (this.mode === "tree") for (const n of this.nodes) if (n.tx !== undefined && Math.abs(n.tx - n.x) + Math.abs(n.ty! - n.y) > 0.3) { n.x += (n.tx - n.x) * 0.13; n.y += (n.ty! - n.y) * 0.13; moving = true; }
    if (this.goal) {
      const v = this.view, g = this.goal;
      this.view = { x: v.x + (g.x - v.x) * 0.16, y: v.y + (g.y - v.y) * 0.16, k: v.k + (g.k - v.k) * 0.16 };
      if (Math.abs(g.x - v.x) + Math.abs(g.y - v.y) < 0.5 && Math.abs(g.k - v.k) < 0.002) { this.view = g; this.goal = null; }
      moving = true;
    }
    for (const n of this.nodes) { const to = n.t <= this.time ? 1 : 0; if (n.pop !== to) { n.pop = this.still ? to : Math.abs(to - n.pop) < 0.02 ? to : n.pop + (to - n.pop) * 0.2; moving = true; } }
    // Light travels along the links of whatever you point at.
    const pulsing = !this.still && (this.hover || this.path.length > 1);
    if (moving || this.needs || pulsing) { this.needs = false; this.draw(); }
  };

  draw() {
    const { ctx: c, view: v, colors } = this;
    c.save();
    c.clearRect(0, 0, this.w, this.h);
    c.translate(this.w / 2 + v.x, this.h / 2 + v.y); c.scale(v.k, v.k);
    const lit = this.path.length ? new Set(this.path) : this.hover ? new Set([this.hover.id, ...(this.near.get(this.hover.id) ?? [])]) : this.match;
    const onPath = (l: L) => { const i = this.path.indexOf(l.source.id), j = this.path.indexOf(l.target.id); return i >= 0 && j >= 0 && Math.abs(i - j) === 1; };
    const hot: L[] = [];
    for (const kind of ["ghost", "parent", "tag", "ref"] as const) {
      c.beginPath();
      for (const l of this.links) {
        if (l.kind !== kind || l.source.pop < 0.3 || l.target.pop < 0.3) continue;
        if (this.path.length ? onPath(l) : this.hover && (l.source === this.hover || l.target === this.hover)) { hot.push(l); continue; }
        c.moveTo(l.source.x, l.source.y); c.lineTo(l.target.x, l.target.y);
      }
      c.strokeStyle = kind === "ref" ? colors["ink-3"]! : kind === "ghost" ? colors.accent! : colors["ink-3"]!;
      c.globalAlpha = (kind === "ref" ? (this.mode === "tree" ? 0.12 : 0.42) : kind === "ghost" ? 0.4 : this.mode === "tree" ? 0.55 : 0.26) * (lit ? 0.3 : 1);
      c.lineWidth = (kind === "parent" ? 1.6 : 1) / Math.max(0.6, v.k);
      c.setLineDash(kind === "ghost" ? [4, 5] : []);
      c.stroke();
    }
    c.setLineDash([]);
    if (hot.length) {
      c.globalAlpha = 0.9; c.strokeStyle = colors.accent!; c.lineWidth = 1.8 / Math.max(0.6, v.k);
      c.beginPath(); for (const l of hot) { c.moveTo(l.source.x, l.source.y); c.lineTo(l.target.x, l.target.y); } c.stroke();
      if (!this.still) {
        const p = (performance.now() / 1300) % 1;
        c.fillStyle = colors.accent!; c.beginPath();
        for (const l of hot) { const fwd = this.path.length ? this.path.indexOf(l.source.id) < this.path.indexOf(l.target.id) : l.source === this.hover; const [a, b] = fwd ? [l.source, l.target] : [l.target, l.source]; const x = a.x + (b.x - a.x) * p, y = a.y + (b.y - a.y) * p; c.moveTo(x, y); c.arc(x, y, 2.6 / Math.max(0.6, v.k), 0, 7); }
        c.fill();
      }
    }
    if (this.dark) {
      c.globalCompositeOperation = "lighter";
      for (const n of this.nodes) { if (n.pop < 0.02 || n.kind === "tag") continue; const r = n.r * 3.4 * n.pop; c.globalAlpha = lit ? (lit.has(n.id) ? 0.9 : 0.08) : 0.55; c.drawImage(this.glow(this.color(n)), n.x - r, n.y - r, r * 2, r * 2); }
      c.globalCompositeOperation = "source-over";
    }
    for (const n of this.nodes) {
      if (n.pop < 0.02) continue;
      c.globalAlpha = lit && !lit.has(n.id) ? 0.16 : 1;
      c.beginPath(); c.arc(n.x, n.y, n.r * n.pop, 0, 7);
      if (n.kind === "tag") { c.fillStyle = colors.paper!; c.fill(); c.strokeStyle = this.color(n); c.lineWidth = 1.5; c.stroke(); } else { c.fillStyle = this.color(n); c.fill(); }
      if (n.id === this.focusId || this.pathEnds.includes(n.id)) { c.strokeStyle = colors.ink!; c.lineWidth = 2 / Math.max(0.7, v.k); c.beginPath(); c.arc(n.x, n.y, n.r + 3, 0, 7); c.stroke(); }
    }
    this.labels(lit);
    c.restore();
  }

  labels(lit: Set<string> | null) {
    const { ctx: c, view: v } = this, size = (this.mini ? 11 : 12) / v.k, taken: [number, number, number, number][] = [];
    c.font = `500 ${size}px "Hanken Grotesk Variable", system-ui, sans-serif`; c.textAlign = "center"; c.textBaseline = "top"; c.lineJoin = "round";
    const books = tree.get().notebooks;
    const order = this.nodes.filter((n) => n.pop > 0.6 && (!lit || lit.has(n.id))).sort((a, b) => Number(b === this.hover) - Number(a === this.hover) || Number(b.id === this.focusId) - Number(a.id === this.focusId) || Number(b.kind === "book") - Number(a.kind === "book") || b.r - a.r);
    let shown = 0;
    for (const n of order) {
      if (shown > (this.mini ? 16 : LIMITS.labels * Math.max(1, v.k))) break;
      if (n.r * v.k < (lit ? 1.5 : 4.4) && n !== this.hover) continue;
      const full = n.kind === "book" ? books.find((b) => book(b.id) === n.id)?.name ?? "" : n.title, label = full.length > 28 && n !== this.hover ? full.slice(0, 27) + "…" : full;
      const w = c.measureText(label).width, x = n.x, y = n.y + n.r + 3 / v.k;
      const box: [number, number, number, number] = [x - w / 2, y, x + w / 2, y + size * 1.15];
      const sx = (x + 0) * v.k + this.w / 2 + v.x, sy = y * v.k + this.h / 2 + v.y;
      if (sx < -80 || sy < -20 || sx > this.w + 80 || sy > this.h + 20) continue;
      if (n !== this.hover && taken.some((t) => box[0] < t[2] && box[2] > t[0] && box[1] < t[3] && box[3] > t[1])) continue;
      taken.push(box); shown++;
      c.globalAlpha = 0.92; c.strokeStyle = this.colors.paper!; c.lineWidth = 3.5 / v.k; c.strokeText(label, x, y);
      c.globalAlpha = 1; c.fillStyle = n === this.hover || n.kind === "book" ? this.colors.ink! : this.colors["ink-2"]!; c.fillText(label, x, y);
    }
  }
  destroy() { cancelAnimationFrame(this.frame); this.sim?.stop(); }
}

/** The canvas and its pointer handling. */
function Canvas({ data, options, focus, mini, engineRef, onPick, picking, time }: { data: GraphData; options: Options; focus?: { id: string; depth: number }; mini?: boolean; engineRef?: React.RefObject<Engine | null>; onPick?: (id: string) => void; picking?: boolean; time?: number }) {
  const ref = useRef<HTMLCanvasElement>(null), eng = useRef<Engine | null>(null), pick = useRef({ onPick, picking });
  pick.current = { onPick, picking };
  const books = tree.use().notebooks;
  useEffect(() => {
    const canvas = ref.current!, e = (eng.current = new Engine(canvas, !!mini));
    if (engineRef) engineRef.current = e;
    const ro = new ResizeObserver(() => e.resize());
    ro.observe(canvas);
    const off = bus.on("theme", () => e.theme());
    const pts = new Map<number, { x: number; y: number }>();
    let from = { x: 0, y: 0 }, moved = false;
    const xy = (ev: PointerEvent | WheelEvent) => { const r = canvas.getBoundingClientRect(); return { x: ev.clientX - r.left, y: ev.clientY - r.top }; };
    const down = (ev: PointerEvent) => { canvas.setPointerCapture(ev.pointerId); const p = xy(ev); pts.set(ev.pointerId, p); from = p; moved = false; e.goal = null; if (pts.size === 1) { e.drag = e.at(p.x, p.y); } else e.drag = null; };
    const move = (ev: PointerEvent) => {
      const p = xy(ev), was = pts.get(ev.pointerId);
      if (!was) { const h = e.at(p.x, p.y); if (h !== e.hover) { e.hover = h; e.needs = true; canvas.style.cursor = h ? "pointer" : "grab"; } return; }
      if (Math.hypot(p.x - from.x, p.y - from.y) > 4) moved = true;
      if (pts.size === 2) { const o = [...pts].find(([id]) => id !== ev.pointerId)![1]; e.zoom(Math.hypot(p.x - o.x, p.y - o.y) / (Math.hypot(was.x - o.x, was.y - o.y) || 1), (p.x + o.x) / 2, (p.y + o.y) / 2); }
      else if (e.drag && moved) { const w = e.world(p.x, p.y); e.drag.x = w.x; e.drag.y = w.y; if (e.mode === "web") { e.drag.fx = w.x; e.drag.fy = w.y; e.warm(); } else { e.drag.tx = w.x; e.drag.ty = w.y; } e.touched = true; e.needs = true; }
      else if (!e.drag) { e.view = { ...e.view, x: e.view.x + p.x - was.x, y: e.view.y + p.y - was.y }; if (moved) e.touched = true; e.needs = true; }
      pts.set(ev.pointerId, p);
    };
    const up = (ev: PointerEvent) => {
      pts.delete(ev.pointerId);
      const n = e.drag;
      if (n) { n.fx = n.fy = null; e.drag = null; }
      if (!moved && n && ev.type === "pointerup") {
        if (pick.current.picking || ev.shiftKey) pick.current.onPick?.(n.id);
        else if (n.kind === "doc") openDoc(n.id); else if (n.kind === "tag") bus.emit("palette", n.id + " ");
      }
    };
    const leave = () => { if (!pts.size) { e.hover = null; e.needs = true; } };
    const wheel = (ev: WheelEvent) => { ev.preventDefault(); const p = xy(ev); e.zoom(Math.exp(-ev.deltaY * (ev.ctrlKey ? 0.01 : 0.0018)), p.x, p.y); };
    canvas.addEventListener("pointerdown", down); canvas.addEventListener("pointermove", move); canvas.addEventListener("pointerup", up); canvas.addEventListener("pointercancel", up); canvas.addEventListener("pointerleave", leave); canvas.addEventListener("wheel", wheel, { passive: false });
    return () => { ro.disconnect(); off(); e.destroy(); };
  }, []);
  const key = JSON.stringify([options.layout, options.parents, options.refs, options.tags, options.ghosts, [...options.hidden], focus]);
  useEffect(() => { const g = assemble(data, books.map((b) => b.id), options, focus); eng.current!.set(g.nodes, g.links, focus ? "web" : options.layout, focus?.id); }, [data, books, key]);
  useEffect(() => {
    const e = eng.current!, q = options.query.trim().toLowerCase();
    e.match = q ? new Set(e.nodes.filter((n) => n.title.toLowerCase().includes(q)).map((n) => n.id)) : null;
    e.needs = true;
  }, [options.query, key]);
  useEffect(() => { if (time !== undefined) { eng.current!.time = time; eng.current!.needs = true; } }, [time, key]);
  return <canvas ref={ref} className="graph-canvas" role="img" aria-label={`Graph of ${plural(data.nodes.length, "note")}. The same notes are listed in the sidebar.`} />;
}

const BASE: Options = { layout: "web", parents: true, refs: true, tags: false, ghosts: false, hidden: new Set(), query: "" };

export function LocalGraph({ id }: { id: string }) {
  const { data } = useApi<GraphData>("/graph", [id]);
  const [depth, setDepth] = useState(1);
  return (
    <div className="local-graph">
      {data && <Canvas data={data} options={BASE} focus={{ id, depth }} mini />}
      <div className="seg" role="group" aria-label="How far to look">{[1, 2, 3].map((d) => <button key={d} type="button" aria-pressed={d === depth} onClick={() => setDepth(d)}>{d} {d === 1 ? "step" : "steps"}</button>)}</div>
    </div>
  );
}

export function GraphView() {
  const { data, error } = useApi<GraphData>("/graph");
  const t = tree.use();
  const [o, setO] = useState<Options>(BASE);
  const eng = useRef<Engine | null>(null);
  const [ends, setEnds] = useState<string[]>([]);
  const [picking, setPicking] = useState(false);
  const range = useMemo(() => { const ts = (data?.nodes ?? []).map((n) => +stampToDate(n.created)).sort((a, b) => a - b); return { ts, min: ts[0] ?? 0, max: ts[ts.length - 1] ?? 1 }; }, [data]);
  // The slider moves note by note, not day by day, so quiet years don't drag.
  const [step, setStep] = useState<number | null>(null);
  const [playing, setPlaying] = useState(false);
  const total = range.ts.length, at = step ?? total;

  useEffect(() => {
    if (!playing) return;
    const every = Math.max(16, Math.min(220, 14_000 / Math.max(1, total))), by = Math.max(1, Math.round(total / (14_000 / 16)));
    const i = setInterval(() => setStep((s) => { const n = Math.min(total, (s ?? 0) + by); if (n >= total) setPlaying(false); return n; }), every);
    return () => clearInterval(i);
  }, [playing, total]);

  const pick = (id: string) => setEnds((e) => (e.length === 2 ? [id] : e.includes(id) ? e.filter((x) => x !== id) : [...e, id]));
  const [path, setPath] = useState<string[] | null>(null);
  useEffect(() => {
    const e = eng.current;
    if (!e) return;
    e.pathEnds = ends;
    e.path = ends.length === 2 ? e.findPath(ends[0]!, ends[1]!) : [];
    setPath(ends.length === 2 ? e.path : null);
    e.needs = true;
  }, [ends, o, data]);
  const name = (id: string) => (id.startsWith("#") ? id : t.byId.get(id)?.title ?? t.notebooks.find((n) => book(n.id) === id)?.name ?? "?");
  const toggle = (k: "parents" | "refs" | "tags" | "ghosts") => setO({ ...o, [k]: !o[k] });
  if (error) return <div className="empty"><p>{error}</p></div>;
  const used = t.notebooks.filter((n) => data?.nodes.some((x) => x.nb === n.id));

  return (
    <div className="graph">
      {data && <Canvas data={data} options={o} engineRef={eng} onPick={pick} picking={picking} time={at >= total ? Infinity : range.ts[Math.max(0, at - 1)] ?? 0} />}
      <div className="graph-top">
        <div className="seg" role="group" aria-label="Layout"><button type="button" aria-pressed={o.layout === "web"} onClick={() => setO({ ...o, layout: "web" })}>Web</button><button type="button" aria-pressed={o.layout === "tree"} onClick={() => setO({ ...o, layout: "tree" })}>Tree</button></div>
        <input type="search" placeholder="Find in graph" aria-label="Find in graph" value={o.query} onChange={(e) => setO({ ...o, query: e.target.value })} onKeyDown={(e) => { if (e.key === "Enter") { const q = o.query.trim().toLowerCase(), n = q && eng.current?.nodes.filter((x) => x.title.toLowerCase().includes(q)).sort((a, b) => a.title.length - b.title.length)[0]; if (n) eng.current!.center(n); } }} />
        <button type="button" className="btn" aria-pressed={picking} onClick={() => { setPicking(!picking); setEnds([]); }}><RouteIcon size={15} /> Connect two notes</button>
        <button type="button" className="btn" onClick={() => { if (eng.current) { eng.current.touched = false; eng.current.fit(); } }}>Fit</button>
      </div>
      <fieldset className="graph-key">
        <legend>Links</legend>
        <label><input type="checkbox" checked={o.parents || o.layout === "tree"} disabled={o.layout === "tree"} onChange={() => toggle("parents")} /><i className="k parent" />Parent and child</label>
        <label><input type="checkbox" checked={o.refs} onChange={() => toggle("refs")} /><i className="k ref" />Links between notes</label>
        <label><input type="checkbox" checked={o.ghosts} onChange={() => toggle("ghosts")} /><i className="k ghost" />Similar, not linked</label>
        <label><input type="checkbox" checked={o.tags} onChange={() => toggle("tags")} /><i className="k tagk" />Tags</label>
        {used.length > 0 && <div className="graph-books"><span className="legend">Notebooks</span>{used.map((n) => { const i = t.notebooks.indexOf(n); return <label key={n.id}><input type="checkbox" checked={!o.hidden.has(n.id)} onChange={() => { const h = new Set(o.hidden); h.has(n.id) ? h.delete(n.id) : h.add(n.id); setO({ ...o, hidden: h }); }} /><i className="k" style={{ background: `var(--s${i < 8 ? i + 1 : 0})` }} />{n.name}</label>; })}</div>}
      </fieldset>
      {(picking || ends.length > 0) && (
        <div className="graph-path" role="status">
          {path === null ? <span>{ends.length ? <><b>{name(ends[0]!)}</b> → pick the second note</> : "Pick two notes to see how they connect"}</span>
            : !path.length ? <span>Nothing connects <b>{name(ends[0]!)}</b> and <b>{name(ends[1]!)}</b> yet</span>
            : path.map((id, i) => <span key={id}>{i > 0 && <em>→</em>}<button type="button" onClick={() => t.byId.has(id) && openDoc(id)}>{name(id)}</button></span>)}
          <button type="button" className="icon-btn" aria-label="Stop" onClick={() => { setPicking(false); setEnds([]); }}><X size={15} /></button>
        </div>
      )}
      {total > 1 && (
        <div className="timeline">
          <button type="button" className="icon-btn" aria-label={playing ? "Pause" : "Watch it grow"} title={playing ? "Pause" : "Watch it grow"} onClick={() => { if (!playing && at >= total) setStep(0); setPlaying(!playing); }}>{playing ? <Pause size={17} /> : <Play size={17} />}</button>
          <input type="range" min={1} max={total} value={Math.max(1, at)} aria-label="Point in time" style={{ "--at": `${(at / total) * 100}%` } as React.CSSProperties} onChange={(e) => { setPlaying(false); setStep(+e.target.value); }} />
          <span><b>{new Date(range.ts[Math.max(0, Math.min(total, at) - 1)] ?? 0).toLocaleDateString([], { month: "short", year: "numeric" })}</b> {plural(Math.min(total, at), "note")}</span>
        </div>
      )}
      {data && data.nodes.length < 3 && <p className="graph-hint">Link a few notes with [[ and this fills up.</p>}
    </div>
  );
}
