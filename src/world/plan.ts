import { HALF_MAP, SEED } from '../config.ts';
import type { Airport, City, Crossing, Junction, P2, Railway, River, Road, Station, WorldMap } from '../map/types.ts';
import { noise } from './noise.ts';

/** The parts of the map plan needed to build the world. Sent to every worker. */
export interface LandPlan {
  nodes: number;
  spacing: number;
  elevation: Int16Array;
  cities: City[];
  airports: Airport[];
  lakes: { level: number; outline: P2[] }[];
  rivers: Pick<River, 'id' | 'points' | 'widths' | 'joins'>[];
  roads: (Pick<Road, 'id' | 'class' | 'from' | 'to' | 'points' | 'medianM' | 'shoulderM'> & { lanes: number; laneWidth: number })[];
  railways: Pick<Railway, 'id' | 'from' | 'to' | 'points'>[];
  junctions: Pick<Junction, 'id' | 'kind' | 'at' | 'roads'>[];
  stations: Station[];
  crossings: Crossing[];
}

export function landPlan(map: WorldMap, elevation: ArrayBuffer): LandPlan {
  return {
    nodes: map.elevation.nodes,
    spacing: map.elevation.spacingM,
    elevation: new Int16Array(elevation),
    cities: map.cities,
    airports: map.airports,
    lakes: map.lakes.map(({ level, outline }) => ({ level, outline })),
    rivers: map.rivers.map(({ id, points, widths, joins }) => ({ id, points, widths, joins })),
    roads: map.roads.map((r) => ({
      id: r.id, class: r.class, from: r.from, to: r.to, points: r.points, medianM: r.medianM, shoulderM: r.shoulderM,
      lanes: r.lanes.length / 2, laneWidth: r.lanes[0].width,
    })),
    railways: map.railways.map(({ id, from, to, points }) => ({ id, from, to, points })),
    junctions: map.junctions.map(({ id, kind, at, roads }) => ({ id, kind, at, roads })),
    stations: map.stations,
    crossings: map.crossings,
  };
}

interface Reach {
  river: number;
  ax: number; az: number; bx: number; bz: number;
  /** Half width and water height at each end. */
  wa: number; wb: number; ya: number; yb: number;
}
export interface NearRiver { dist: number; half: number; level: number }

/** Lake water stands a little below its rim, so the shore always rises out of it. */
const LAKE_DROP = 1.2;
const BIN = 500;
/** How far from a river its valley can shape the ground. */
export const RIVER_REACH = 600;

let N = 0;
let S = 0;
let elev: Int16Array = new Int16Array(0);
let lakeArea = new Uint8Array(0); // lake index + 1 on lake nodes and their neighbours
let calm = new Float32Array(0); // 0 around lakes, 1 elsewhere
let lakeLevels: number[] = [];
let reaches: Reach[] = [];
let bins = new Map<number, Reach[]>();
let current: LandPlan;

export const plan = (): LandPlan => current;

export function usePlan(p: LandPlan): void {
  current = p;
  N = p.nodes;
  S = p.spacing;
  elev = p.elevation;
  lakeLevels = p.lakes.map((l) => l.level - LAKE_DROP);
  markLakes(p);
  reaches = [];
  bins = new Map();
  traceRivers(p);
}

function markLakes(p: LandPlan): void {
  lakeArea = new Uint8Array(N * N);
  calm = new Float32Array(N * N).fill(1);
  p.lakes.forEach(({ outline, level }, k) => {
    const wet = new Set<number>();
    const xs = outline.map((q) => q[0]);
    const zs = outline.map((q) => q[1]);
    const node = (v: number) => Math.round((v + HALF_MAP) / S);
    for (let j = node(Math.min(...zs)); j <= node(Math.max(...zs)); j++) {
      for (let i = node(Math.min(...xs)); i <= node(Math.max(...xs)); i++) {
        const x = i * S - HALF_MAP;
        const z = j * S - HALF_MAP;
        let inside = false;
        for (let a = 0, b = outline.length - 1; a < outline.length; b = a++) {
          const [ax, az] = outline[a];
          const [bx, bz] = outline[b];
          if (az > z !== bz > z && x < ((bx - ax) * (z - az)) / (bz - az) + ax) inside = !inside;
        }
        if (inside) wet.add(j * N + i);
      }
    }
    // The outline is smoothed, so also take in any inlets below the rim that it cut off.
    for (const n of wet) {
      for (const d of [1, -1, N, -N, N + 1, N - 1, 1 - N, -N - 1]) if (elev[n + d] < level - 1) wet.add(n + d);
    }
    for (const n of wet) {
      for (let dz = -2; dz <= 2; dz++) {
        for (let dx = -2; dx <= 2; dx++) {
          calm[n + dz * N + dx] = 0;
          if (Math.abs(dx) < 2 && Math.abs(dz) < 2) lakeArea[n + dz * N + dx] = k + 1;
        }
      }
    }
  });
}

const clampNode = (v: number) => Math.min(N - 2, Math.max(1, v));

/** Nudges positions by up to ~90 m, so shores do not follow the 500 m planning grid. */
export function warp(x: number, z: number, out: P2): void {
  out[0] = x + noise(x / 700, z / 700, SEED + 30) * 70 + noise(x / 170, z / 170, SEED + 31) * 18;
  out[1] = z + noise(x / 700, z / 700, SEED + 32) * 70 + noise(x / 170, z / 170, SEED + 33) * 18;
}

function lerpGrid(grid: Float32Array, x: number, z: number): number {
  const fx = (x + HALF_MAP) / S;
  const fz = (z + HALF_MAP) / S;
  const i = clampNode(Math.floor(fx));
  const j = clampNode(Math.floor(fz));
  const u = Math.min(1, Math.max(0, fx - i));
  const v = Math.min(1, Math.max(0, fz - j));
  const n = j * N + i;
  const top = grid[n] + (grid[n + 1] - grid[n]) * u;
  const low = grid[n + N] + (grid[n + N + 1] - grid[n + N]) * u;
  return top + (low - top) * v;
}

export const cubic = (a: number, b: number, c: number, d: number, t: number) =>
  b + 0.5 * t * (c - a + t * (2 * a - 5 * b + 4 * c - d + t * (3 * (b - c) + d - a)));

/** 0 beside lakes, 1 away from them. */
export const calmAt = (x: number, z: number) => lerpGrid(calm, x, z);

/** Planned height, smoothly interpolated between grid nodes. */
export function plannedHeight(x: number, z: number): number {
  const fx = (x + HALF_MAP) / S;
  const fz = (z + HALF_MAP) / S;
  const i = Math.min(N - 3, Math.max(1, Math.floor(fx)));
  const j = Math.min(N - 3, Math.max(1, Math.floor(fz)));
  const u = Math.min(1, Math.max(0, fx - i));
  const v = Math.min(1, Math.max(0, fz - j));
  const n = j * N + i;
  const row = (k: number) => cubic(elev[k - 1], elev[k], elev[k + 1], elev[k + 2], u);
  const smooth = cubic(row(n - N), row(n), row(n + N), row(n + 2 * N), v);
  const a = elev[n], b = elev[n + 1], c = elev[n + N], d = elev[n + N + 1];
  // Beside lakes, never overshoot the planned heights: the rim has to hold the water in.
  const safe = Math.min(Math.max(smooth, Math.min(a, b, c, d)), Math.max(a, b, c, d));
  return safe + (smooth - safe) * calmAt(x, z);
}

/** Lake water height at a warped position, or NaN. Bounded by nodes at or above the rim. */
export function lakeAt(x: number, z: number): number {
  const i = Math.floor((x + HALF_MAP) / S);
  const j = Math.floor((z + HALF_MAP) / S);
  if (i < 0 || j < 0 || i >= N - 1 || j >= N - 1) return NaN;
  const n = j * N + i;
  const id = lakeArea[n];
  return id && lakeArea[n + 1] && lakeArea[n + N] && lakeArea[n + N + 1] ? lakeLevels[id - 1] : NaN;
}

function traceRivers(p: LandPlan): void {
  const levels: number[][] = [];
  const index = new Map(p.rivers.map((r, k) => [r.id, k]));
  p.rivers.forEach((r, k) => {
    // Water only ever falls on its way downstream, and meets the river or sea it joins level.
    let end = 0.1;
    const main = r.joins === null ? undefined : index.get(r.joins);
    if (main !== undefined) {
      const last = r.points.at(-1)!;
      let best = Infinity;
      p.rivers[main].points.forEach((q, i) => {
        const d = (q[0] - last[0]) ** 2 + (q[1] - last[1]) ** 2;
        if (d < best) {
          best = d;
          end = levels[main][i];
        }
      });
    }
    let y = Infinity;
    const ys = r.points.map(([x, z]) => {
      const lake = lakeAt(x, z);
      y = Math.max(end, Math.min(y, Number.isNaN(lake) ? plannedHeight(x, z) - 2 : lake));
      return y;
    });
    ys[ys.length - 1] = end;
    levels.push(ys);

    const PIECES = 6;
    const pts = r.points;
    for (let i = 0; i < pts.length - 1; i++) {
      const [a, b, c, d] = [pts[Math.max(0, i - 1)], pts[i], pts[i + 1], pts[Math.min(pts.length - 1, i + 2)]];
      let px = b[0], pz = b[1];
      for (let s = 1; s <= PIECES; s++) {
        const t = s / PIECES;
        const t0 = (s - 1) / PIECES;
        const x = cubic(a[0], b[0], c[0], d[0], t);
        const z = cubic(a[1], b[1], c[1], d[1], t);
        const w = (f: number) => (r.widths[i] + (r.widths[i + 1] - r.widths[i]) * f) / 2;
        const h = (f: number) => ys[i] + (ys[i + 1] - ys[i]) * f;
        const reach: Reach = { river: k, ax: px, az: pz, bx: x, bz: z, wa: w(t0), wb: w(t), ya: h(t0), yb: h(t) };
        reaches.push(reach);
        const R = RIVER_REACH + Math.max(reach.wa, reach.wb);
        for (let bz = Math.floor((Math.min(pz, z) - R) / BIN); bz <= Math.floor((Math.max(pz, z) + R) / BIN); bz++) {
          for (let bx = Math.floor((Math.min(px, x) - R) / BIN); bx <= Math.floor((Math.max(px, x) + R) / BIN); bx++) {
            const key = bx * 10_000 + bz;
            const list = bins.get(key);
            if (list) list.push(reach);
            else bins.set(key, [reach]);
          }
        }
        px = x;
        pz = z;
      }
    }
  });
}

/** The nearest point of each river whose valley can reach here, always in the same order. */
export function riversNear(x: number, z: number): NearRiver[] {
  const list = bins.get(Math.floor(x / BIN) * 10_000 + Math.floor(z / BIN));
  if (!list) return [];
  const out: NearRiver[] = [];
  let river = -1;
  for (const r of list) {
    const dx = r.bx - r.ax;
    const dz = r.bz - r.az;
    const t = Math.min(1, Math.max(0, ((x - r.ax) * dx + (z - r.az) * dz) / (dx * dx + dz * dz || 1)));
    const ex = x - r.ax - dx * t;
    const ez = z - r.az - dz * t;
    const dist = Math.sqrt(ex * ex + ez * ez);
    const here = { dist, half: r.wa + (r.wb - r.wa) * t, level: r.ya + (r.yb - r.ya) * t };
    if (r.river !== river) {
      river = r.river;
      out.push(here);
    } else if (dist < out[out.length - 1].dist) out[out.length - 1] = here;
  }
  return out;
}
