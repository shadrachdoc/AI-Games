import type { P2, P3, Structure } from '../../src/map/types.ts';
import { at, DIRS, Heap, inner, N, STEP } from './land.ts';

/** Routes on the 500 m planning grid. Shared nodes are what make junctions exact. */
export class Net<T> {
  readonly adj = new Map<number, Map<number, T>>();
  add(a: number, b: number, data: T): void {
    for (const [p, q] of [[a, b], [b, a]]) {
      if (!this.adj.has(p)) this.adj.set(p, new Map());
      this.adj.get(p)!.set(q, data);
    }
  }
  remove(a: number, b: number): void {
    for (const [p, q] of [[a, b], [b, a]]) {
      this.adj.get(p)?.delete(q);
      if (this.adj.get(p)?.size === 0) this.adj.delete(p);
    }
  }
  get(a: number, b: number): T | undefined { return this.adj.get(a)?.get(b); }
  has(a: number): boolean { return this.adj.has(a); }
  degree(a: number): number { return this.adj.get(a)?.size ?? 0; }

  /** Splits the network into runs between nodes where `stop` is true. */
  chains(stop: (n: number) => boolean): { nodes: number[]; data: T }[] {
    const out: { nodes: number[]; data: T }[] = [], used = new Set<string>();
    for (const [start, links] of this.adj) {
      if (!stop(start)) continue;
      for (const [first, data] of links) {
        if (used.has(`${start},${first}`)) continue;
        const nodes = [start, first];
        while (!stop(nodes.at(-1)!)) {
          const prev = nodes.at(-2)!;
          nodes.push([...this.adj.get(nodes.at(-1)!)!.keys()].find((n) => n !== prev)!);
        }
        used.add(`${nodes.at(-1)},${nodes.at(-2)}`).add(`${start},${first}`);
        out.push({ nodes, data });
      }
    }
    return out;
  }
}

const g = new Float64Array(N * N), stamp = new Int32Array(N * N), done = new Int32Array(N * N), prev = new Int32Array(N * N);
let run = 0;
const dist = (a: number, b: number) => Math.hypot((a % N) - (b % N), Math.floor(a / N) - Math.floor(b / N)) * STEP;

/** Cheapest path. `cost` returns metres-equivalent for a step, or Infinity to forbid it. */
export function route(from: number, to: number, cost: (a: number, b: number, len: number) => number, cheapest: number): number[] | null {
  run++;
  const heap = new Heap();
  g[from] = 0; stamp[from] = run; prev[from] = -1; heap.push(from, 0);
  while (heap.size) {
    const i = heap.pop();
    if (done[i] === run) continue;
    done[i] = run;
    if (i === to) {
      const path = [];
      for (let k = to; k >= 0; k = prev[k]) path.push(k);
      return path.reverse();
    }
    for (const d of DIRS) {
      const j = i + d;
      if (!inner(j) || done[j] === run) continue;
      const c = g[i] + cost(i, j, Math.abs(d) === 1 || Math.abs(d) === N ? STEP : STEP * Math.SQRT2);
      if (c === Infinity || (stamp[j] === run && c >= g[j])) continue;
      stamp[j] = run; g[j] = c; prev[j] = i;
      heap.push(j, c + dist(j, to) * cheapest);
    }
  }
  return null;
}

/** For a diagonal step, the two nodes of the opposite diagonal; crossing there would have no node. */
export const opposite = (a: number, b: number): [number, number] | null => {
  const dx = (b % N) - (a % N), dz = Math.floor(b / N) - Math.floor(a / N);
  return dx !== 0 && dz !== 0 ? [a + dx, a + dz * N] : null;
};

/** Rounds off grid corners by relaxing node positions, so every route through a node still meets there. */
export function relax<T>(net: Net<T>, rounds: number, fixed: Map<number, P2>, limit: number, pinned: (n: number) => boolean, allowed: (p: P2) => boolean): Map<number, P2> {
  let pos = new Map<number, P2>();
  for (const n of net.adj.keys()) pos.set(n, fixed.get(n) ?? at(n));
  for (let r = 0; r < rounds; r++) {
    const next = new Map<number, P2>();
    for (const [n, links] of net.adj) {
      const p = pos.get(n)!;
      if (fixed.has(n) || links.size === 1 || pinned(n)) { next.set(n, p); continue; }
      let x = 0, z = 0;
      for (const m of links.keys()) { const q = pos.get(m)!; x += q[0]; z += q[1]; }
      const o = at(n);
      const c = (v: number, k: number) => Math.min(o[k] + limit, Math.max(o[k] - limit, v));
      const moved: P2 = [c((p[0] + x / links.size) / 2, 0), c((p[1] + z / links.size) / 2, 1)];
      next.set(n, allowed(moved) ? moved : p);
    }
    pos = next;
  }
  return pos;
}

/**
 * Road or track height at every node, never steeper than `grade`. It balances cutting and filling, but
 * stands at most `rise` metres above the ground: past that it tunnels rather than using a taller viaduct.
 */
export function profile<T>(net: Net<T>, pos: Map<number, P2>, ground: (p: P2) => number, grade: number, rise: number): Map<number, number> {
  const hi = new Map<number, number>(), lo = new Map<number, number>();
  for (const [n, p] of pos) { const y = Math.max(4, ground(p)); hi.set(n, y); lo.set(n, y); }
  for (const [map, sign] of [[hi, 1], [lo, -1]] as const) {
    const heap = new Heap();
    for (const [n, y] of map) heap.push(n, -y * sign);
    while (heap.size) {
      const n = heap.pop();
      const y = map.get(n)!, p = pos.get(n)!;
      for (const m of net.adj.get(n)!.keys()) {
        const q = pos.get(m)!;
        const bound = y - sign * grade * Math.hypot(p[0] - q[0], p[1] - q[1]);
        if (sign * (bound - map.get(m)!) > 1e-6) { map.set(m, bound); heap.push(m, -bound * sign); }
      }
    }
  }
  return new Map([...hi].map(([n, y]) => [n, Math.min((y + lo.get(n)!) / 2, lo.get(n)! + rise)]));
}

export function structures(points: P3[], ground: (p: P2) => number): Structure[] {
  const out: Structure[] = [];
  let d = 0;
  for (let i = 1; i < points.length; i++) {
    const a = points[i - 1], b = points[i], len = Math.hypot(b[0] - a[0], b[1] - a[1]);
    const mid = ground([(a[0] + b[0]) / 2, (a[1] + b[1]) / 2]) - (a[2] + b[2]) / 2;
    const kind = mid > 28 ? 'tunnel' : mid < -14 ? 'bridge' : null;
    const last = out.at(-1);
    if (kind && last?.kind === kind && last.toM === Math.round(d)) last.toM = Math.round(d + len);
    else if (kind) out.push({ kind, fromM: Math.round(d), toM: Math.round(d + len) });
    d += len;
  }
  return out;
}

/** Every place where lines of `a` cross lines of `b`. */
export function intersections<A, B>(a: { points: readonly (P2 | P3)[]; tag: A }[], b: { points: readonly (P2 | P3)[]; tag: B }[]): { at: P2; a: A; b: B; ia: number; ib: number }[] {
  const CELL = 2_000, bins = new Map<string, [number, number][]>(), out: { at: P2; a: A; b: B; ia: number; ib: number }[] = [];
  const cells = (p: P2 | P3, q: P2 | P3) => {
    const r: string[] = [];
    for (let x = Math.floor(Math.min(p[0], q[0]) / CELL); x <= Math.floor(Math.max(p[0], q[0]) / CELL); x++)
      for (let z = Math.floor(Math.min(p[1], q[1]) / CELL); z <= Math.floor(Math.max(p[1], q[1]) / CELL); z++) r.push(`${x},${z}`);
    return r;
  };
  b.forEach((l, k) => { for (let i = 1; i < l.points.length; i++) for (const c of cells(l.points[i - 1], l.points[i])) { if (!bins.has(c)) bins.set(c, []); bins.get(c)!.push([k, i]); } });
  for (const l of a) for (let i = 1; i < l.points.length; i++) {
    const p = l.points[i - 1], q = l.points[i], seen = new Set<string>();
    for (const c of cells(p, q)) for (const [k, j] of bins.get(c) ?? []) {
      if (seen.has(`${k},${j}`)) continue;
      seen.add(`${k},${j}`);
      const r = b[k].points[j - 1], s = b[k].points[j];
      const ax = q[0] - p[0], az = q[1] - p[1], bx = s[0] - r[0], bz = s[1] - r[1], det = ax * bz - az * bx;
      if (Math.abs(det) < 1e-6) continue;
      const t = ((r[0] - p[0]) * bz - (r[1] - p[1]) * bx) / det, u = ((r[0] - p[0]) * az - (r[1] - p[1]) * ax) / det;
      const e = 1e-7;
      if (t < -e || t > 1 + e || u < -e || u > 1 + e) continue;
      const x: P2 = [p[0] + ax * t, p[1] + az * t];
      if (!out.some((o) => o.a === l.tag && o.b === b[k].tag && Math.hypot(o.at[0] - x[0], o.at[1] - x[1]) < 150)) out.push({ at: x, a: l.tag, b: b[k].tag, ia: i, ib: j });
    }
  }
  return out;
}
