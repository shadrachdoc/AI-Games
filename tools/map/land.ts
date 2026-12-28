import { HALF_MAP, SEED } from '../../src/config.ts';
import type { P2 } from '../../src/map/types.ts';
import { fbm, ridged, smoothstep } from '../../src/world/noise.ts';
import { type Km, LAND, RANGES } from './layout.ts';

export const N = 1001;
export const STEP = 500;
export const at = (i: number): P2 => [(i % N) * STEP - HALF_MAP, Math.floor(i / N) * STEP - HALF_MAP];
export const nodeAt = (x: number, z: number) =>
  Math.round((z + HALF_MAP) / STEP) * N + Math.round((x + HALF_MAP) / STEP);
export const DIRS = [1, -1, N, -N, N + 1, N - 1, -N + 1, -N - 1];
export const inner = (i: number) => i % N > 0 && i % N < N - 1 && i >= N && i < N * (N - 1);

export function segDist(px: number, pz: number, a: Km, b: Km): number {
  const dx = b[0] - a[0], dz = b[1] - a[1];
  const t = Math.min(1, Math.max(0, ((px - a[0]) * dx + (pz - a[1]) * dz) / (dx * dx + dz * dz)));
  return Math.sqrt((px - a[0] - dx * t) ** 2 + (pz - a[1] - dz * t) ** 2);
}

function shoreDist(x: number, z: number): number {
  let best = -Infinity;
  for (const poly of LAND) {
    let d = Infinity, inside = false;
    for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
      const a = poly[i], b = poly[j];
      d = Math.min(d, segDist(x, z, a, b));
      if (a[1] > z !== b[1] > z && x < ((b[0] - a[0]) * (z - a[1])) / (b[1] - a[1]) + a[0]) inside = !inside;
    }
    best = Math.max(best, inside ? d : -d);
  }
  return best;
}

export function makeElevation(): Float64Array {
  const h = new Float64Array(N * N);
  for (let i = 0; i < N * N; i++) {
    const [x, z] = at(i);
    const X = x / 1000, Z = z / 1000;
    let s = shoreDist(X, Z) + fbm(x, z, 55_000, 6, SEED + 501) * 24;
    s = Math.min(s, 250 - Math.max(Math.abs(X), Math.abs(Z)) - 6);
    if (s <= 0) { h[i] = Math.max(-200, s * 14 - 1); continue; }
    const rough = smoothstep(-0.1, 0.4, fbm(x, z, 70_000, 2, SEED + 502));
    let y = 3 + 130 * (1 - 1 / (1 + s / 30));
    y += smoothstep(1, 22, s) * (0.5 + 0.5 * fbm(x, z, 17_000, 5, SEED + 503)) * (25 + rough * 170);
    for (const r of RANGES) {
      let d = Infinity;
      for (let k = 1; k < r.ridge.length; k++) d = Math.min(d, segDist(X, Z, r.ridge[k - 1], r.ridge[k]));
      if (d > r.width * 1.5) continue;
      d += fbm(x, z, 26_000, 3, SEED + 504) * 12;
      const t = smoothstep(r.width, 0, d) * smoothstep(0, 14, s);
      y += t * r.height * (0.22 + 0.95 * ridged(x, z, 15_000, 5, SEED + 505));
    }
    h[i] = y;
  }
  return h;
}

/** Binary min-heap of node ids. */
export class Heap {
  private ids: number[] = [];
  private keys: number[] = [];
  get size() { return this.ids.length; }
  push(id: number, key: number): void {
    let i = this.ids.length;
    this.ids.push(id); this.keys.push(key);
    while (i > 0) {
      const p = (i - 1) >> 1;
      if (this.keys[p] <= key) break;
      this.ids[i] = this.ids[p]; this.keys[i] = this.keys[p]; i = p;
    }
    this.ids[i] = id; this.keys[i] = key;
  }
  pop(): number {
    const top = this.ids[0];
    const id = this.ids.pop()!, key = this.keys.pop()!;
    const n = this.ids.length;
    if (n > 0) {
      let i = 0;
      for (;;) {
        let c = i * 2 + 1;
        if (c >= n) break;
        if (c + 1 < n && this.keys[c + 1] < this.keys[c]) c++;
        if (this.keys[c] >= key) break;
        this.ids[i] = this.ids[c]; this.keys[i] = this.keys[c]; i = c;
      }
      this.ids[i] = id; this.keys[i] = key;
    }
    return top;
  }
}

export interface Water {
  ocean: Uint8Array; lake: Uint16Array; lakeLevel: number[]; mainland: Uint8Array;
  rivers: { cells: number[]; area: number[]; joins: number }[]; riverAt: Uint8Array;
}

/** Fills hollows, sends every drop of rain downhill to the sea and keeps the largest streams. */
export function makeWater(h: Float64Array): Water {
  const T = N * N;
  const ocean = new Uint8Array(T);
  const stack = [0]; ocean[0] = 1;
  while (stack.length) {
    const i = stack.pop()!;
    for (const d of [1, -1, N, -N]) {
      const j = i + d;
      if (j < 0 || j >= T || Math.abs((j % N) - (i % N)) > 1 || ocean[j] || h[j] >= 0) continue;
      ocean[j] = 1; stack.push(j);
    }
  }
  const filled = new Float64Array(T), down = new Int32Array(T).fill(-1), order: number[] = [];
  const seen = new Uint8Array(ocean), heap = new Heap();
  for (let i = 0; i < T; i++) if (ocean[i] && inner(i) && DIRS.some((d) => !ocean[i + d])) heap.push(i, 0);
  while (heap.size) {
    const i = heap.pop();
    if (!ocean[i]) order.push(i);
    for (const d of DIRS) {
      const j = i + d;
      if (seen[j] || !inner(j)) continue;
      seen[j] = 1; down[j] = i;
      filled[j] = Math.max(h[j], filled[i] + 0.02);
      heap.push(j, filled[j]);
    }
  }
  const lake = new Uint16Array(T), lakeLevel = [0];
  const tested = new Uint8Array(T);
  for (let s = 0; s < T; s++) {
    if (ocean[s] || tested[s] || filled[s] - h[s] < 9) continue;
    const cells = [s]; tested[s] = 1;
    for (let k = 0; k < cells.length; k++) for (const d of [1, -1, N, -N]) {
      const j = cells[k] + d;
      if (!tested[j] && !ocean[j] && filled[j] - h[j] >= 9) { tested[j] = 1; cells.push(j); }
    }
    if (cells.length < 130) continue;
    for (const c of cells) lake[c] = lakeLevel.length;
    lakeLevel.push(Math.round(filled[s]));
  }
  const area = new Float64Array(T).fill(0.25);
  for (let k = order.length - 1; k >= 0; k--) {
    const i = order[k];
    if (down[i] >= 0) area[down[i]] += area[i];
    if (!lake[i]) h[i] = filled[i];
  }
  const MIN = 280;
  const rivers: Water['rivers'] = [], riverAt = new Uint8Array(T);
  const feeders = (i: number) => DIRS.map((d) => i + d).filter((j) => down[j] === i && area[j] >= MIN && !ocean[j]).sort((a, b) => area[b] - area[a]);
  const todo: [number, number, number][] = [];
  for (const i of order) if (ocean[down[i]] && area[i] >= MIN) todo.push([i, down[i], -1]);
  todo.sort((a, b) => area[b[0]] - area[a[0]]);
  for (let k = 0; k < todo.length; k++) {
    const [start, mouth, joins] = todo[k];
    const cells = [mouth, start], side: number[] = [];
    for (let i = start; ;) {
      const [main, ...rest] = feeders(i);
      side.push(...rest.flatMap((r) => [r, i]));
      if (main === undefined) break;
      cells.push(main); i = main;
    }
    if (cells.length < 40) continue;
    const id = rivers.length;
    for (const c of cells) riverAt[c] = 1;
    rivers.push({ cells: cells.toReversed(), area: cells.toReversed().map((c) => (ocean[c] ? area[start] : area[c])), joins });
    for (let s = 0; s < side.length; s += 2) todo.push([side[s], side[s + 1], id]);
  }
  const mainland = new Uint8Array(T);
  const c = nodeAt(0, 0);
  const land = [c]; mainland[c] = 1;
  while (land.length) {
    const i = land.pop()!;
    for (const d of [1, -1, N, -N]) if (!ocean[i + d] && !mainland[i + d]) { mainland[i + d] = 1; land.push(i + d); }
  }
  return { ocean, lake, lakeLevel, mainland, rivers, riverAt };
}

/** Closed outlines where a field crosses `level`, simplified to within `tolerance` metres. */
export function contour(field: (i: number) => number, level: number, tolerance: number): P2[][] {
  const pts = new Map<number, P2>(), next = new Map<number, number>();
  const cut = (a: number, b: number): number => {
    const lo = Math.min(a, b), key = lo * 2 + (Math.abs(a - b) === 1 ? 0 : 1);
    if (!pts.has(key)) {
      const va = field(a), t = (level - va) / (field(b) - va), pa = at(a), pb = at(b);
      pts.set(key, [pa[0] + (pb[0] - pa[0]) * t, pa[1] + (pb[1] - pa[1]) * t]);
    }
    return key;
  };
  for (let r = 0; r < N - 1; r++) for (let c = 0; c < N - 1; c++) {
    const a = r * N + c;
    const q = [a, a + 1, a + N + 1, a + N];
    const on = q.map((i) => field(i) >= level);
    if (on.every((v) => v === on[0])) continue;
    const outs: number[] = [], ins: number[] = [];
    for (let k = 0; k < 4; k++) {
      const m = (k + 1) % 4;
      if (on[k] && !on[m]) outs.push(cut(q[k], q[m]));
      if (!on[k] && on[m]) ins.push(cut(q[k], q[m]));
    }
    // Going round the square, each exit joins the entry that follows it, keeping land on one side.
    if (outs.length === 1) next.set(outs[0], ins[0]);
    else { const flip = on[0]; next.set(outs[0], ins[flip ? 0 : 1]); next.set(outs[1], ins[flip ? 1 : 0]); }
  }
  const loops: P2[][] = [];
  while (next.size) {
    const [start] = next.keys();
    const loop: P2[] = [];
    for (let k: number | undefined = start; k !== undefined && next.has(k);) {
      loop.push(pts.get(k)!);
      const n: number = next.get(k)!; next.delete(k); k = n;
    }
    if (loop.length > 12) {
      const half = loop.length >> 1;
      loops.push([...simplify(loop.slice(0, half + 1), tolerance), ...simplify([...loop.slice(half), loop[0]], tolerance).slice(1, -1)]);
    }
  }
  return loops.sort((a, b) => b.length - a.length);
}

export function simplify(p: P2[], tol: number): P2[] {
  const keep = new Uint8Array(p.length); keep[0] = keep[p.length - 1] = 1;
  const todo = [[0, p.length - 1]];
  while (todo.length) {
    const [a, b] = todo.pop()!;
    let far = -1, best = tol;
    for (let i = a + 1; i < b; i++) { const d = segDist(p[i][0], p[i][1], p[a], [p[b][0] + 1e-6, p[b][1]]); if (d > best) { best = d; far = i; } }
    if (far > 0) { keep[far] = 1; todo.push([a, far], [far, b]); }
  }
  return p.filter((_, i) => keep[i]);
}
