import { type Line, lines } from '../world/lines.ts';
import { isPaved, LOT } from '../world/terrain.ts';
import type { Road, WorldMap } from './types.ts';

export type Flat = [x: number, z: number];
/** A way to somewhere along the roads. */
export interface Route { points: Flat[]; /** Distance along it of each point. */ s: number[]; length: number; to: Flat; name: string }

const flat = (a: Flat, b: Flat) => Math.hypot(a[0] - b[0], a[1] - b[1]);
interface Spot { road: Road; line: Line; s: number; at: Flat }
interface Link { road: Road; line: Line; to: string; back: boolean; time: number }

/** Finds the quickest way over the planned roads. */
export class Routes {
  private readonly links = new Map<string, Link[]>();
  private readonly roads: { road: Road; line: Line }[] = [];

  constructor(map: WorldMap) {
    const byId = new Map(lines.map((l) => [l.id, l]));
    for (const road of map.roads) {
      const line = byId.get(road.id);
      if (!line) continue;
      this.roads.push({ road, line });
      const time = line.s[line.s.length - 1] / (road.speedKmh / 3.6);
      for (const [from, to, back] of [[road.from, road.to, false], [road.to, road.from, true]] as const) {
        const link = { road, line, to, back, time };
        const list = this.links.get(from);
        if (list) list.push(link);
        else this.links.set(from, [link]);
      }
    }
  }

  /** The nearest planned road to a place. */
  private nearest([x, z]: Flat): Spot | null {
    let best: Spot | null = null;
    let least = Infinity;
    for (const { road, line } of this.roads) {
      for (let i = 1; i < line.x.length; i++) {
        const [ax, az, dx, dz] = [line.x[i - 1], line.z[i - 1], line.x[i] - line.x[i - 1], line.z[i] - line.z[i - 1]];
        // Most pieces are far away, and that is quick to see.
        if (Math.abs(ax - x) > least + 60 || Math.abs(az - z) > least + 60) continue;
        const t = Math.min(1, Math.max(0, ((x - ax) * dx + (z - az) * dz) / (dx * dx + dz * dz || 1)));
        const at: Flat = [ax + dx * t, az + dz * t];
        const d = flat(at, [x, z]);
        if (d < least) [least, best] = [d, { road, line, s: line.s[i - 1] + (line.s[i] - line.s[i - 1]) * t, at }];
      }
    }
    return best;
  }

  /** The way from one place to another, or null if no road leads there. `name` is that of the goal. */
  find(from: Flat, goal: Flat, name: string): Route | null {
    const [a, b] = [this.nearest(from), this.nearest(goal)];
    if (!a || !b) return null;
    const pace = (r: Road) => r.speedKmh / 3.6;
    const end = (s: Spot) => s.line.s[s.line.s.length - 1];
    const time = new Map<string, number>();
    const came = new Map<string, { link: Link; from: string } | null>();
    const open = new Map<string, number>();
    for (const [node, d] of [[a.road.from, a.s], [a.road.to, end(a) - a.s]] as const) {
      const t = d / pace(a.road);
      if (t >= (open.get(node) ?? Infinity)) continue;
      open.set(node, t);
      time.set(node, t);
      came.set(node, null);
    }
    const finish = new Map<string, number>();
    for (const [node, d] of [[b.road.from, b.s], [b.road.to, end(b) - b.s]] as const) finish.set(node, Math.min(finish.get(node) ?? Infinity, d / pace(b.road)));
    let [best, last] = [a.road === b.road ? Math.abs(a.s - b.s) / pace(a.road) : Infinity, ''];
    while (open.size) {
      let node = '';
      let t = Infinity;
      for (const [n, v] of open) if (v < t) [node, t] = [n, v];
      open.delete(node);
      if (t >= best) break;
      const left = finish.get(node);
      if (left !== undefined && t + left < best) [best, last] = [t + left, node];
      for (const link of this.links.get(node) ?? []) {
        const next = t + link.time;
        if (next >= (time.get(link.to) ?? Infinity)) continue;
        time.set(link.to, next);
        came.set(link.to, { link, from: node });
        open.set(link.to, next);
      }
    }
    if (best === Infinity) return null;

    const points: Flat[] = [];
    /** The part of a road between two distances along it. */
    const add = (line: Line, s0: number, s1: number) => {
      const part: Flat[] = [];
      const [lo, hi] = [Math.min(s0, s1), Math.max(s0, s1)];
      const at = (s: number): Flat => {
        let i = 1;
        while (i < line.s.length - 1 && line.s[i] < s) i++;
        const t = (s - line.s[i - 1]) / (line.s[i] - line.s[i - 1] || 1);
        return [line.x[i - 1] + (line.x[i] - line.x[i - 1]) * t, line.z[i - 1] + (line.z[i] - line.z[i - 1]) * t];
      };
      part.push(at(lo));
      for (let i = 0; i < line.s.length; i++) if (line.s[i] > lo + 1 && line.s[i] < hi - 1) part.push([line.x[i], line.z[i]]);
      part.push(at(hi));
      points.push(...(s0 <= s1 ? part : part.reverse()));
    };
    points.push(...streets(from, a.at));
    if (!last) add(a.line, a.s, b.s);
    else {
      const steps: Link[] = [];
      let node = last;
      for (let c = came.get(node); c; c = came.get(node)) {
        steps.unshift(c.link);
        node = c.from;
      }
      add(a.line, a.s, a.road.from === node && (a.road.to !== node || a.s < end(a) / 2) ? 0 : end(a));
      for (const l of steps) add(l.line, l.back ? l.line.s[l.line.s.length - 1] : 0, l.back ? 0 : l.line.s[l.line.s.length - 1]);
      add(b.line, b.road.from === last && (b.road.to !== last || b.s < end(b) / 2) ? 0 : end(b), b.s);
    }
    const clean = points.filter((p, i) => i === 0 || flat(p, points[i - 1]) > 0.5);
    if (clean.length < 2) clean.push(b.at);
    const s = [0];
    for (let i = 1; i < clean.length; i++) s.push(s[i - 1] + flat(clean[i], clean[i - 1]));
    return { points: clean, s, length: s[s.length - 1], to: b.at, name };
  }
}

/** From a side street to a main one, along the streets of the city. */
function streets(from: Flat, to: Flat): Flat[] {
  if (flat(from, to) < 20) return [];
  if (!isPaved(...from)) return [from];
  const near = (v: number) => Math.round(v / LOT) * LOT;
  const [gx, gz] = [near(from[0]), near(from[1])];
  // The street one is on, then the one across that leads to the goal.
  return Math.abs(from[0] - gx) < Math.abs(from[1] - gz)
    ? [[gx, from[1]], [gx, near(to[1])], [near(to[0]), near(to[1])]]
    : [[from[0], gz], [near(to[0]), gz], [near(to[0]), near(to[1])]];
}

/** Where on a route somebody is, and how far off it. */
export function progress(route: Route, at: Flat): { s: number; off: number } {
  let [best, off] = [0, Infinity];
  const { points, s } = route;
  for (let i = 1; i < points.length; i++) {
    const [a, b] = [points[i - 1], points[i]];
    if (Math.abs(a[0] - at[0]) > off + 60 + (s[i] - s[i - 1]) || Math.abs(a[1] - at[1]) > off + 60 + (s[i] - s[i - 1])) continue;
    const [dx, dz] = [b[0] - a[0], b[1] - a[1]];
    const t = Math.min(1, Math.max(0, ((at[0] - a[0]) * dx + (at[1] - a[1]) * dz) / (dx * dx + dz * dz || 1)));
    const d = flat([a[0] + dx * t, a[1] + dz * t], at);
    if (d < off) [best, off] = [s[i - 1] + (s[i] - s[i - 1]) * t, d];
  }
  return { s: best, off };
}

/** The next turn after a distance along a route, up to 3 km on. */
export function nextTurn(route: Route, from: number): { left: boolean; in: number } | null {
  const { points, s, length } = route;
  const way = (d: number): Flat => {
    const at = (v: number): Flat => {
      let [lo, hi] = [0, points.length - 1];
      while (hi - lo > 1) {
        const m = (lo + hi) >> 1;
        if (s[m] <= v) lo = m;
        else hi = m;
      }
      const t = (v - s[lo]) / (s[hi] - s[lo] || 1);
      return [points[lo][0] + (points[hi][0] - points[lo][0]) * t, points[lo][1] + (points[hi][1] - points[lo][1]) * t];
    };
    const [a, b] = [at(Math.max(0, d)), at(Math.min(length, d + 12))];
    const n = flat(a, b) || 1;
    return [(b[0] - a[0]) / n, (b[1] - a[1]) / n];
  };
  for (let d = from + 5; d < Math.min(length - 30, from + 3_000); d += 10) {
    const [a, b] = [way(d - 12), way(d + 14)];
    // +x is east and +z south, so turning right is turning clockwise on the map.
    const [cross, dot] = [a[0] * b[1] - a[1] * b[0], a[0] * b[0] + a[1] * b[1]];
    if (Math.abs(Math.atan2(cross, dot)) > 0.75) return { left: cross < 0, in: Math.max(0, d + 6 - from) };
  }
  return null;
}
