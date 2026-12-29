import { linesNear } from '../world/lines.ts';
import { isPaved, LOT } from '../world/terrain.ts';

export type Flat = [x: number, z: number];
/** How far round a goal the streets are searched, in blocks. */
const REACH = 6;

interface Place { /** Crossings at both ends of the piece of street, in blocks. */ a: Flat; b: Flat; /** Metres from the first one. */ s: number; at: Flat }

const known = new Map<string, boolean>();
/** Whether there is a street between two neighbouring crossings: an ordinary one or, beside a river, one of the planned main streets. */
function there(a: Flat, b: Flat): boolean {
  const [x, z] = [((a[0] + b[0]) / 2) * LOT, ((a[1] + b[1]) / 2) * LOT];
  const key = `${x},${z}`;
  let is = known.get(key);
  if (is === undefined) {
    is = isPaved(x, z) || [-0.3, 0, 0.3].every((t) => linesNear(x + (b[0] - a[0]) * LOT * t, z + (b[1] - a[1]) * LOT * t, false).some((l) => l.line.kind === 'c2' && l.dist < 5));
    known.set(key, is);
  }
  return is;
}

/** The piece of street nearest to a place, if it is no further than a pavement and a front garden away. */
function pieceAt(x: number, z: number): Place | null {
  const [gx, gz] = [Math.round(x / LOT), Math.round(z / LOT)];
  const [fx, fz] = [Math.floor(x / LOT), Math.floor(z / LOT)];
  const both: { d: number; place: Place }[] = [
    { d: Math.abs(x - gx * LOT), place: { a: [gx, fz], b: [gx, fz + 1], s: z - fz * LOT, at: [gx * LOT, z] } },
    { d: Math.abs(z - gz * LOT), place: { a: [fx, gz], b: [fx + 1, gz], s: x - fx * LOT, at: [x, gz * LOT] } },
  ];
  return both.sort((p, q) => p.d - q.d).find(({ d, place }) => d < 45 && there(place.a, place.b))?.place ?? null;
}

/**
 * The shortest way through the streets of a city, as a line of points: from beside `from` to beside `to`. Null where there are no streets.
 * `heading` is the way the car faces, for turning round costs time.
 */
export function streetPath(from: Flat, heading: number, to: Flat): Flat[] | null {
  const [p, q] = [pieceAt(...from), pieceAt(...to)];
  if (!p || !q) return null;
  const same = (a: Flat, b: Flat) => a[0] === b[0] && a[1] === b[1];
  if (same(p.a, q.a) && same(p.b, q.b)) return [p.at, q.at];
  const key = ([x, z]: Flat) => `${x},${z}`;
  const time = new Map<string, number>();
  const came = new Map<string, Flat | null>();
  const open = new Map<string, { at: Flat; t: number }>();
  for (const [end, d] of [[p.a, p.s], [p.b, LOT - p.s]] as [Flat, number][]) {
    const facing = (end[0] * LOT - p.at[0]) * Math.sin(heading) + (end[1] * LOT - p.at[1]) * Math.cos(heading);
    const t = d + (facing < 0 && d > 6 ? 40 : 0);
    open.set(key(end), { at: end, t });
    time.set(key(end), t);
    came.set(key(end), null);
  }
  let [best, last] = [Infinity, null as Flat | null];
  while (open.size) {
    let next: { at: Flat; t: number } | null = null;
    for (const o of open.values()) if (!next || o.t < next.t) next = o;
    const { at, t } = next!;
    open.delete(key(at));
    if (t >= best) break;
    for (const [end, d] of [[q.a, q.s], [q.b, LOT - q.s]] as [Flat, number][]) if (same(end, at) && t + d < best) [best, last] = [t + d, at];
    for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
      const to2: Flat = [at[0] + dx, at[1] + dz];
      if (Math.max(Math.abs(to2[0] - q.a[0]), Math.abs(to2[1] - q.a[1])) > REACH || !there(at, to2)) continue;
      const then = t + LOT;
      if (then >= (time.get(key(to2)) ?? Infinity)) continue;
      time.set(key(to2), then);
      came.set(key(to2), at);
      open.set(key(to2), { at: to2, t: then });
    }
  }
  if (!last) return null;
  const nodes: Flat[] = [];
  for (let n: Flat | null = last; n; n = came.get(key(n)) ?? null) nodes.unshift([n[0] * LOT, n[1] * LOT]);
  return [p.at, ...nodes, q.at];
}

/** What to steer for on a line of points when `ahead` metres on, how fast the bends allow, and how long it is. */
export function pursue(path: Flat[], ahead: number, bend: number, brakes: number): { aim: Flat; most: number; length: number } {
  let s = 0;
  let aim: Flat | null = null;
  let most = Infinity;
  for (let i = 1; i < path.length; i++) {
    const [a, b] = [path[i - 1], path[i]];
    const [dx, dz] = [b[0] - a[0], b[1] - a[1]];
    const d = Math.hypot(dx, dz);
    if (!aim && s + d >= ahead) aim = [a[0] + (dx * (ahead - s)) / d, a[1] + (dz * (ahead - s)) / d];
    s += d;
    const c = path[i + 1];
    if (!c) break;
    const turn = Math.abs(Math.atan2(dx * (c[1] - b[1]) - dz * (c[0] - b[0]), dx * (c[0] - b[0]) + dz * (c[1] - b[1])));
    if (d > 0.5 && turn > 0.35) most = Math.min(most, Math.sqrt((bend / Math.min(1.6, turn)) ** 2 + 2 * brakes * Math.max(0, s - 9)));
  }
  return { aim: aim ?? path[path.length - 1], most, length: s };
}
