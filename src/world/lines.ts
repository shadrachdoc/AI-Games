import type { P2, P3 } from '../map/types.ts';
import { cityNear, landAt, waterAt } from './land.ts';
import { smoothstep } from './noise.ts';
import { cubic, plan, riversNear } from './plan.ts';

/** Road cross-sections: motorway, A road, B road and city street by lanes each way, slip road, track. */
export type Kind = 'm3' | 'm2' | 'a2' | 'a1' | 'b1' | 'c2' | 'ramp' | 'rail';
type Group = 'motorway' | 'road' | 'rail' | 'ramp';

export const GROUND = 0;
export const BRIDGE = 1;
export const TUNNEL = 2;

/** One road, slip road or railway as a smooth centre line, sampled about every 25 m. */
export interface Line {
  index: number;
  id: string;
  kind: Kind;
  group: Group;
  half: number;
  x: Float64Array;
  z: Float64Array;
  /** Height of the driving surface or rail top. */
  y: Float64Array;
  /** Distance along the line. */
  s: Float64Array;
  /** Unit direction of travel. */
  tx: Float64Array;
  tz: Float64Array;
  /** Metres of surface left out at each end, where a junction covers it. */
  trim: [number, number];
  /** Ground, bridge or tunnel at each sample; filled in when first needed. */
  type: Uint8Array | null;
}

/** The paved area where roads meet. */
export interface Pad {
  id: string;
  kind: 'signals' | 'roundabout' | 'priority' | 'join';
  x: number; z: number; y: number;
  r: number;
  arms: { line: Line; end: 0 | 1; cut: number }[];
}
export interface NearLine {
  line: Line;
  /** Sample before the nearest point, and how far on to the next (0..1). */
  i: number; t: number;
  dist: number;
  y: number;
  kind: number;
  /** 1 where the ground is shaped to the line, 0 on bridges and in tunnels. */
  fill: number;
}
export interface NearPad { pad: Pad; dist: number }

const STEP = 25;
const REACH = 90;
const BIN = 250;
const FAR_REACH = 230;
const FAR_BIN = 1_000;
const FAR_STRIDE = 4;
/** Clear height from a surface to the one passing over it. */
export const CLEARANCE = 7.5;
const VIADUCT = 9;

export let lines: Line[] = [];
export let pads: Pad[] = [];
let nearBins = new Map<number, number[]>();
let farBins = new Map<number, number[]>();
let padBins = new Map<number, Pad[]>();
const binKey = (bx: number, bz: number) => bx * 100_000 + bz;

const smooth3 = (d: number, flat: number, len: number) => 1 - smoothstep(flat, flat + len, d);

function makeLine(id: string, kind: Kind, group: Group, half: number, pts: { x: number; z: number; y: number }[]): Line {
  const n = pts.length;
  const line: Line = {
    index: 0, id, kind, group, half, trim: [0, 0], type: null,
    x: new Float64Array(n), z: new Float64Array(n), y: new Float64Array(n), s: new Float64Array(n), tx: new Float64Array(n), tz: new Float64Array(n),
  };
  pts.forEach((p, i) => {
    line.x[i] = p.x;
    line.z[i] = p.z;
    line.y[i] = p.y;
    if (i > 0) line.s[i] = line.s[i - 1] + Math.sqrt((p.x - pts[i - 1].x) ** 2 + (p.z - pts[i - 1].z) ** 2);
  });
  for (let i = 0; i < n; i++) {
    const a = Math.max(0, i - 1);
    const b = Math.min(n - 1, i + 1);
    const d = Math.sqrt((line.x[b] - line.x[a]) ** 2 + (line.z[b] - line.z[a]) ** 2) || 1;
    line.tx[i] = (line.x[b] - line.x[a]) / d;
    line.tz[i] = (line.z[b] - line.z[a]) / d;
  }
  return line;
}

/** Position, height and direction at a distance along a line. */
export function along(line: Line, s: number): { x: number; z: number; y: number; tx: number; tz: number } {
  let lo = 0;
  let hi = line.s.length - 1;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (line.s[mid] <= s) lo = mid;
    else hi = mid;
  }
  const t = Math.min(1, Math.max(0, (s - line.s[lo]) / (line.s[hi] - line.s[lo] || 1)));
  const mix = (a: Float64Array) => a[lo] + (a[hi] - a[lo]) * t;
  return { x: mix(line.x), z: mix(line.z), y: mix(line.y), tx: mix(line.tx), tz: mix(line.tz) };
}
const lengthOf = (l: Line) => l.s[l.s.length - 1];

/** Raises or lowers everything of one group around a point, so routes that meet there still meet. */
interface Lift { x: number; z: number; amount: number; flat: number; len: number }

class Lifts {
  private readonly bins = new Map<number, Lift[]>();
  add(lift: Lift): void {
    const R = lift.flat + lift.len;
    for (let bx = Math.floor((lift.x - R) / 1_000); bx <= Math.floor((lift.x + R) / 1_000); bx++) {
      for (let bz = Math.floor((lift.z - R) / 1_000); bz <= Math.floor((lift.z + R) / 1_000); bz++) {
        const list = this.bins.get(binKey(bx, bz));
        if (list) list.push(lift);
        else this.bins.set(binKey(bx, bz), [lift]);
      }
    }
  }
  at(x: number, z: number): number {
    let up = 0;
    let down = 0;
    for (const l of this.bins.get(binKey(Math.floor(x / 1_000), Math.floor(z / 1_000))) ?? []) {
      const d = Math.sqrt((x - l.x) ** 2 + (z - l.z) ** 2);
      if (d >= l.flat + l.len) continue;
      const v = l.amount * smooth3(d, l.flat, l.len);
      up = Math.max(up, v);
      down = Math.min(down, v);
    }
    return up + down;
  }
}

/** Planned height, eased onto the level ground of a city. Railways cross cities on a viaduct. */
function surface(x: number, z: number, y: number, rail: boolean): number {
  const near = cityNear(x, z);
  if (!near) return y;
  const { city, dist } = near;
  const eased = city.level + (y - city.level) * smoothstep(city.radius, city.radius * 1.25, dist);
  return rail ? Math.max(eased, city.level + VIADUCT - Math.max(0, dist - city.radius) * 0.02) : eased;
}

export function buildLines(): void {
  const p = plan();
  lines = [];
  pads = [];
  nearBins = new Map();
  farBins = new Map();
  padBins = new Map();

  // ---- Centre lines. Where routes run on through a junction they share a tangent, so there is no kink.
  interface Source { id: string; group: Group; kind: Kind; half: number; from: string; to: string; points: P3[] }
  const sources: Source[] = p.roads.map((r) => {
    const kind: Kind = r.class === 'motorway' ? (r.lanes >= 3 ? 'm3' : 'm2') : r.class === 'primary' ? (r.lanes > 1 ? 'a2' : 'a1') : r.class === 'city' ? 'c2' : 'b1';
    const group: Group = r.class === 'motorway' ? 'motorway' : 'road';
    return { id: r.id, group, kind, half: r.medianM / 2 + r.lanes * r.laneWidth + r.shoulderM, from: r.from, to: r.to, points: r.points };
  });
  for (const r of p.railways) sources.push({ id: r.id, group: 'rail', kind: 'rail', half: 5.5, from: r.from, to: r.to, points: r.points });

  interface Arm { src: number; end: 0 | 1; dx: number; dz: number; next: P3 }
  const nodes = new Map<string, Arm[]>();
  sources.forEach((s, src) => {
    for (const end of [0, 1] as const) {
      const a = end ? s.points[s.points.length - 1] : s.points[0];
      const next = end ? s.points[s.points.length - 2] : s.points[1];
      const d = Math.sqrt((next[0] - a[0]) ** 2 + (next[1] - a[1]) ** 2) || 1;
      const key = end ? s.to : s.from;
      if (!nodes.has(key)) nodes.set(key, []);
      nodes.get(key)!.push({ src, end, dx: (next[0] - a[0]) / d, dz: (next[1] - a[1]) / d, next });
    }
  });
  const onward = new Map<string, Arm>();
  for (const arms of nodes.values()) {
    const pairs: { a: Arm; b: Arm; dot: number }[] = [];
    arms.forEach((a, i) => arms.slice(i + 1).forEach((b) => {
      const dot = a.dx * b.dx + a.dz * b.dz;
      if (sources[a.src].group === sources[b.src].group && dot < -0.3) pairs.push({ a, b, dot });
    }));
    const taken = new Set<Arm>();
    for (const { a, b } of pairs.sort((m, n) => m.dot - n.dot)) {
      if (taken.has(a) || taken.has(b)) continue;
      taken.add(a).add(b);
      onward.set(`${a.src}/${a.end}`, b);
      onward.set(`${b.src}/${b.end}`, a);
    }
  }
  sources.forEach((s, k) => {
    const q = s.points;
    const before = onward.get(`${k}/0`)?.next ?? q[0];
    const after = onward.get(`${k}/1`)?.next ?? q[q.length - 1];
    const out: { x: number; z: number; y: number }[] = [];
    for (let i = 0; i < q.length - 1; i++) {
      const [a, b, c, d] = [i ? q[i - 1] : before, q[i], q[i + 1], i + 2 < q.length ? q[i + 2] : after];
      const n = Math.max(1, Math.round(Math.sqrt((c[0] - b[0]) ** 2 + (c[1] - b[1]) ** 2) / STEP));
      for (let m = i ? 1 : 0; m <= n; m++) {
        const t = m / n;
        const x = cubic(a[0], b[0], c[0], d[0], t);
        const z = cubic(a[1], b[1], c[1], d[1], t);
        out.push({ x, z, y: surface(x, z, cubic(a[2], b[2], c[2], d[2], t), s.group === 'rail') });
      }
    }
    lines.push(makeLine(s.id, s.kind, s.group, s.half, out));
  });
  const byId = new Map(lines.map((l) => [l.id, l]));
  const lineAt = (a: Arm) => lines[a.src];
  const nodeY = (l: Line, end: 0 | 1) => l.y[end ? l.y.length - 1 : 0];

  // ---- Heights: over rivers and lakes first, then over and under each other.
  const lifts: Record<Group, Lifts> = { motorway: new Lifts(), road: new Lifts(), rail: new Lifts(), ramp: new Lifts() };
  const apply = (group: Group, field: Lifts) => {
    for (const l of lines) if (l.group === group) for (let i = 0; i < l.x.length; i++) l.y[i] += field.at(l.x[i], l.z[i]);
  };
  const over = new Lifts();
  const overs = { motorway: new Lifts(), road: over, rail: new Lifts(), ramp: over };
  for (const l of lines) {
    let start = -1;
    let need = 0;
    for (let i = 0; i <= l.x.length; i++) {
      let short = 0;
      if (i < l.x.length) {
        for (const r of riversNear(l.x[i], l.z[i])) if (r.dist < r.half + 12) short = Math.max(short, r.level + 5 - l.y[i]);
        const lake = waterAt(l.x[i], l.z[i], []);
        if (!Number.isNaN(lake)) short = Math.max(short, lake + 4 - l.y[i]);
      }
      if (short > 0) {
        if (start < 0) start = i;
        need = Math.max(need, short);
      } else if (start >= 0) {
        const mid = (start + i - 1) >> 1;
        const town = cityNear(l.x[mid], l.z[mid]);
        const flat = (l.s[i - 1] - l.s[start]) / 2 + 15;
        overs[l.group].add({ x: l.x[mid], z: l.z[mid], amount: need, flat, len: Math.max(40, need * (town ? 18 : l.group === 'road' ? 25 : 40)) });
        start = -1;
        need = 0;
      }
    }
  }
  for (const g of ['motorway', 'road', 'rail'] as const) apply(g, overs[g]);

  const crossings = p.crossings.filter((c) => c.kind !== 'river-bridge').flatMap((c) => {
    const a = byId.get(c.a);
    const b = byId.get(c.b);
    const hit = a && b ? meeting(a, b, c.at) : null;
    return a && b && hit ? [{ ...hit, a, b, kind: c.kind }] : [];
  });
  const yAt = (l: Line, i: number) => l.y[i];
  for (const c of crossings) {
    if (c.kind !== 'rail-bridge') continue;
    const gap = yAt(c.a, c.ia) - yAt(c.b, c.ib);
    if (gap > 1.5 && gap < CLEARANCE) lifts.rail.add({ x: c.x, z: c.z, amount: CLEARANCE - gap, flat: c.b.half + 25, len: (CLEARANCE - gap) * 45 });
  }
  apply('rail', lifts.rail);
  for (const group of ['motorway', 'road'] as const) {
    for (const c of crossings) {
      const upper = c.kind === 'road-over-road' ? c.a : c.b;
      const [iu, lower, il] = upper === c.a ? [c.ia, c.b, c.ib] : [c.ib, c.a, c.ia];
      if (upper.group !== group) continue;
      const gap = yAt(upper, iu) - yAt(lower, il);
      // The map plans a level crossing here, but only where the two really are at about the same height.
      if (c.kind === 'level-crossing' && Math.abs(gap) < CLEARANCE - 1) lifts[group].add({ x: c.x, z: c.z, amount: -gap, flat: 14, len: Math.max(50, Math.abs(gap) * 25) });
      else if (gap > -CLEARANCE + 0.5 && gap < CLEARANCE) lifts[group].add({ x: c.x, z: c.z, amount: CLEARANCE - gap, flat: lower.half + 20, len: (CLEARANCE - gap) * 25 });
    }
    if (group === 'motorway') {
      apply('motorway', lifts.motorway);
      // Roads pass over the motorway at an interchange, or run into it where the motorway ends.
      for (const j of p.junctions) {
        const arms = nodes.get(j.id) ?? [];
        const m = arms.filter((a) => lineAt(a).group === 'motorway');
        const r = arms.filter((a) => lineAt(a).group === 'road');
        if (!m.length || !r.length) continue;
        const gap = nodeY(lineAt(m[0]), m[0].end) + (m.length > 1 ? CLEARANCE : 0) - nodeY(lineAt(r[0]), r[0].end);
        lifts.road.add({ x: j.at[0], z: j.at[1], amount: gap, flat: 45, len: Math.max(60, Math.abs(gap) * 25) });
      }
    }
  }
  apply('road', lifts.road);

  // ---- Junctions: level the arms, trim them back and pave the middle.
  for (const j of p.junctions) {
    const arms = nodes.get(j.id) ?? [];
    const motorArms = arms.filter((a) => lineAt(a).group === 'motorway');
    if (motorArms.length > 1) continue;
    if (arms.length < 2) continue;
    const widest = Math.max(...arms.map((a) => lineAt(a).half));
    if (arms.length === 2 && widest - Math.min(...arms.map((a) => lineAt(a).half)) < 0.5) continue;
    const kind: Pad['kind'] = j.kind === 'signals' || j.kind === 'roundabout' || j.kind === 'priority' ? j.kind : 'join';
    const r = kind === 'roundabout' ? 20 : widest + (arms.length === 2 ? 4 : 6);
    const y = nodeY(lineAt(arms[0]), arms[0].end);
    pads.push({
      id: j.id, kind, x: j.at[0], z: j.at[1], y, r,
      arms: arms.map((a) => {
        const line = lineAt(a);
        const cut = Math.min(r - 0.5, lengthOf(line) * 0.4);
        line.trim[a.end] = cut;
        const last = line.s.length - 1;
        for (let i = 0; i <= last; i++) {
          const d = a.end ? line.s[last] - line.s[i] : line.s[i];
          if (d < r + 90) line.y[i] = y + (line.y[i] - y) * smoothstep(r + 5, r + 90, d);
        }
        return { line, end: a.end, cut };
      }),
    });
  }
  const ramps: Line[] = [];
  for (const j of p.junctions) {
    const ends = (nodes.get(j.id) ?? []).map((a) => ({ line: lineAt(a), end: a.end, dx: a.dx, dz: a.dz }));
    const motor = ends.filter((e) => e.line.group === 'motorway');
    const road = ends.filter((e) => e.line.group === 'road');
    if (motor.length === 3) ramps.push(...motorwayFork(j.id, motor));
    if (motor.length === 2 && road.length) ramps.push(...diamond(j.id, motor, road));
  }
  lines.push(...ramps);
  lines.forEach((l, i) => (l.index = i));

  // ---- Lookup tables
  for (const l of lines) {
    const last = l.x.length - 1;
    fillBins(nearBins, l, 1, BIN, l.half + REACH, 0, last);
    fillBins(farBins, l, FAR_STRIDE, FAR_BIN, l.half + FAR_REACH, 0, last);
  }
  for (const pad of pads) {
    const R = pad.r + REACH;
    for (let bx = Math.floor((pad.x - R) / BIN); bx <= Math.floor((pad.x + R) / BIN); bx++) {
      for (let bz = Math.floor((pad.z - R) / BIN); bz <= Math.floor((pad.z + R) / BIN); bz++) {
        const list = padBins.get(binKey(bx, bz));
        if (list) list.push(pad);
        else padBins.set(binKey(bx, bz), [pad]);
      }
    }
  }
}

function fillBins(bins: Map<number, number[]>, l: Line, stride: number, size: number, reach: number, from: number, to: number): void {
  for (let i = from; i < to; i += stride) {
    const k = Math.min(to, i + stride);
    const code = l.index * 65_536 + i;
    for (let bx = Math.floor((Math.min(l.x[i], l.x[k]) - reach) / size); bx <= Math.floor((Math.max(l.x[i], l.x[k]) + reach) / size); bx++) {
      for (let bz = Math.floor((Math.min(l.z[i], l.z[k]) - reach) / size); bz <= Math.floor((Math.max(l.z[i], l.z[k]) + reach) / size); bz++) {
        const list = bins.get(binKey(bx, bz));
        if (list) list.push(code);
        else bins.set(binKey(bx, bz), [code]);
      }
    }
  }
}

/** Where two lines cross near a planned crossing. */
function meeting(a: Line, b: Line, at: P2): { x: number; z: number; ia: number; ib: number } | null {
  const close = (l: Line) => {
    const out: number[] = [];
    for (let i = 0; i < l.x.length; i++) if (Math.abs(l.x[i] - at[0]) < 700 && Math.abs(l.z[i] - at[1]) < 700) out.push(i);
    return out;
  };
  const cb = close(b);
  let best = Infinity;
  let hit = null;
  for (const ia of close(a)) {
    for (const ib of cb) {
      const d = (a.x[ia] - b.x[ib]) ** 2 + (a.z[ia] - b.z[ib]) ** 2;
      if (d < best) {
        best = d;
        hit = { x: (a.x[ia] + b.x[ib]) / 2, z: (a.z[ia] + b.z[ib]) / 2, ia, ib };
      }
    }
  }
  return best < 40 ** 2 ? hit : null;
}

type End = { line: Line; end: 0 | 1 };
/** A point on an arm `d` metres out from the junction, `side` metres right of the way out. */
function armPoint({ line, end }: End, d: number, side: number): { x: number; z: number; y: number; ox: number; oz: number } {
  const p = along(line, end ? lengthOf(line) - d : d);
  const ox = end ? -p.tx : p.tx;
  const oz = end ? -p.tz : p.tz;
  return { x: p.x - oz * side, z: p.z + ox * side, y: p.y, ox, oz };
}

function curve(id: string, a: ReturnType<typeof armPoint>, b: ReturnType<typeof armPoint>, lead: { x: number; z: number; y: number }[], tail: { x: number; z: number; y: number }[], hump = 0, rise = [0, 0.36], fall = [0.64, 1]): Line {
  // Leaves `a` heading in towards the junction and arrives at `b` heading outwards.
  const d = Math.sqrt((a.x - b.x) ** 2 + (a.z - b.z) ** 2);
  const n = Math.max(4, Math.round(d / 15));
  const pts = [...lead];
  for (let i = 0; i <= n; i++) {
    const t = i / n;
    const h1 = t * t * t - 2 * t * t + t;
    const h2 = t * t * t - t * t;
    const f = t * t * (3 - 2 * t);
    pts.push({
      x: a.x + (b.x - a.x) * f - a.ox * d * h1 + b.ox * d * h2,
      z: a.z + (b.z - a.z) * f - a.oz * d * h1 + b.oz * d * h2,
      y: a.y + (b.y - a.y) * f + hump * smoothstep(rise[0], rise[1], t) * smoothstep(fall[1], fall[0], t),
    });
  }
  return makeLine(id, 'ramp', 'ramp', 3, [...pts, ...tail]);
}

/** Two motorways joining: slip roads for every turn, with the left turns stacked over the through road. */
function motorwayFork(id: string, arms: (End & { dx: number; dz: number })[]): Line[] {
  let [a, b, c] = arms;
  const dot = (p: typeof a, q: typeof a) => p.dx * q.dx + p.dz * q.dz;
  if (dot(a, c) < dot(a, b) && dot(a, c) < dot(b, c)) [a, b, c] = [a, c, b];
  else if (dot(b, c) < dot(a, b)) [a, b, c] = [b, c, a];
  // Put `a` on the side whose traffic turns right to reach `c`.
  if (a.dx * c.dz - a.dz * c.dx > 0) [a, b] = [b, a];
  const START = 520;
  const MERGE = 640;
  const arm = (e: End, d: number, side: number) => armPoint(e, Math.min(d, lengthOf(e.line) * 0.45), side);
  const out = (e: End) => e.line.half + 3;
  // Drive on the right: inbound traffic is on the left as seen going out.
  const branch = START - 60;
  const lanes = c.line.half / 2 + 0.5;
  const inC = arm(c, branch, -lanes);
  const high = CLEARANCE + 1;
  const exit = (e: End) => [arm(e, MERGE + 80, -out(e)), arm(e, MERGE, -out(e))].map(({ x, z, y }) => ({ x, z, y }));
  const entry = (e: End) => [arm(e, MERGE, out(e)), arm(e, MERGE + 80, out(e))].map(({ x, z, y }) => ({ x, z, y }));
  const landing = (d: number) => {
    const q = arm(c, branch + d, out(c));
    return d === 0 ? q : { ...q, y: q.y + high * smoothstep(240, 0, d) };
  };
  const result = [
    curve(`${id}/a-c`, arm(a, START, -out(a)), arm(c, branch, lanes + 2), exit(a), []),
    curve(`${id}/c-b`, arm(c, branch, -lanes - 2), arm(b, START, out(b)), [], entry(b)),
    // Stays up until it has crossed the joining motorway, then comes down beside it.
    curve(`${id}/b-c`, arm(b, START, -out(b)), landing(0), exit(b), [40, 80, 120, 160, 200, 240].map(landing), high, [0, 0.36], [2, 3]),
    // Leaves underneath that one, then climbs over the through motorway.
    curve(`${id}/c-a`, { ...inC, ...shift(inC, 2) }, arm(a, START, out(a)), [], entry(a), high, [0.14, 0.42], [0.78, 1]),
  ];
  cutBack(c, branch);
  return result;
}
const shift = (p: { x: number; z: number; ox: number; oz: number }, side: number) => ({ x: p.x - p.oz * side, z: p.z + p.ox * side });

/** Shortens a line so that it stops `d` metres before a junction. */
function cutBack({ line, end }: End, d: number): void {
  const keep = [];
  const total = lengthOf(line);
  for (let i = 0; i < line.x.length; i++) if ((end ? total - line.s[i] : line.s[i]) >= d) keep.push(i);
  const p = along(line, end ? total - d : d);
  const pts = keep.map((i) => ({ x: line.x[i], z: line.z[i], y: line.y[i] }));
  if (end) pts.push(p);
  else pts.unshift(p);
  const cut = makeLine(line.id, line.kind, line.group, line.half, pts);
  Object.assign(line, { x: cut.x, z: cut.z, y: cut.y, s: cut.s, tx: cut.tx, tz: cut.tz });
}

/** Road over motorway, with a slip road in each quarter. */
function diamond(id: string, motor: End[], roads: End[]): Line[] {
  const result: Line[] = [];
  const m = armPoint(motor[0], 40, 0);
  const node = armPoint(motor[0], 0, 0);
  for (const side of [1, -1]) {
    // `side` is right or left of the way out along the first motorway arm.
    const across = roads.map((e) => {
      const p = armPoint(e, Math.min(70, lengthOf(e.line) * 0.4), 0);
      return { e, p, reach: ((p.x - node.x) * -m.oz + (p.z - node.z) * m.ox) * side };
    }).sort((p, q) => q.reach - p.reach)[0];
    let target: { x: number; z: number; y: number };
    let half: number;
    if (across.reach > 25) {
      target = across.p;
      half = across.e.line.half;
    } else {
      // No road on this side: carry the bridge across far enough to turn onto the slip roads.
      const first = roads[0];
      const y = armPoint(first, 0, 0).y;
      half = first.line.half;
      const at = (d: number) => ({ x: node.x - m.oz * side * d, z: node.z + m.ox * side * d, y });
      result.push(makeLine(`${id}/stub${side}`, first.line.kind, 'road', half, [0, 25, 50, 78].map(at)));
      target = at(70);
    }
    motor.forEach((e, k) => {
      const s = k === 0 ? side : -side;
      const off = e.line.half + 3;
      const d = (v: number) => Math.min(v, lengthOf(e.line) * 0.45);
      const from = armPoint(e, d(330), s * off);
      const near = armPoint(e, d(20), 0);
      const to = { x: target.x + near.ox * (half + 2), z: target.z + near.oz * (half + 2), y: target.y, ox: -near.ox, oz: -near.oz };
      const lead = [armPoint(e, d(500), s * off), armPoint(e, d(415), s * off)].map(({ x, z, y }) => ({ x, z, y }));
      result.push(curve(`${id}/slip${k}${side}`, from, to, lead, []));
    });
  }
  return result;
}

/** The nearest point of every line close to a position. The far version is for coarse terrain. */
export function linesNear(x: number, z: number, far: boolean): NearLine[] {
  const size = far ? FAR_BIN : BIN;
  const list = (far ? farBins : nearBins).get(binKey(Math.floor(x / size), Math.floor(z / size)));
  if (!list) return [];
  const out: NearLine[] = [];
  let current = -1;
  let best = 0;
  const reach = far ? FAR_REACH : REACH;
  for (const code of list) {
    const index = Math.floor(code / 65_536);
    const i = code - index * 65_536;
    const l = lines[index];
    const k = far ? Math.min(l.x.length - 1, i + FAR_STRIDE) : i + 1;
    const dx = l.x[k] - l.x[i];
    const dz = l.z[k] - l.z[i];
    const t = Math.min(1, Math.max(0, ((x - l.x[i]) * dx + (z - l.z[i]) * dz) / (dx * dx + dz * dz || 1)));
    const ex = x - l.x[i] - dx * t;
    const ez = z - l.z[i] - dz * t;
    const d2 = ex * ex + ez * ez;
    if (d2 > (l.half + reach) ** 2) continue;
    if (index !== current) {
      current = index;
      best = Infinity;
      out.push({ line: l, i: 0, t: 0, dist: 0, y: 0, kind: GROUND, fill: 1 });
    }
    if (d2 >= best) continue;
    best = d2;
    const n = out[out.length - 1];
    n.i = i;
    n.t = t;
    n.dist = Math.sqrt(d2);
    n.y = l.y[i] + (l.y[k] - l.y[i]) * t;
    const type = typesOf(l);
    n.kind = type[i] === TUNNEL || type[k] === TUNNEL ? TUNNEL : type[i] === BRIDGE || type[k] === BRIDGE ? BRIDGE : GROUND;
    n.fill = (type[i] === GROUND ? 1 - t : 0) + (type[k] === GROUND ? t : 0);
  }
  return out;
}

export function padsNear(x: number, z: number): NearPad[] {
  const list = padBins.get(binKey(Math.floor(x / BIN), Math.floor(z / BIN)));
  return list ? list.map((pad) => ({ pad, dist: Math.sqrt((x - pad.x) ** 2 + (z - pad.z) ** 2) })).filter((n) => n.dist < n.pad.r + REACH) : [];
}

/** Lines passing at least `gap` metres below a point, close enough to be underneath a deck there. */
export function linesBelow(line: Line, x: number, z: number, y: number, gap: number, margin: number): boolean {
  const list = nearBins.get(binKey(Math.floor(x / BIN), Math.floor(z / BIN)));
  for (const code of list ?? []) {
    const index = Math.floor(code / 65_536);
    const i = code - index * 65_536;
    const l = lines[index];
    if (l === line) continue;
    const dx = l.x[i + 1] - l.x[i];
    const dz = l.z[i + 1] - l.z[i];
    const t = Math.min(1, Math.max(0, ((x - l.x[i]) * dx + (z - l.z[i]) * dz) / (dx * dx + dz * dz || 1)));
    if (l.y[i] + (l.y[i + 1] - l.y[i]) * t > y - gap) continue;
    if ((x - l.x[i] - dx * t) ** 2 + (z - l.z[i] - dz * t) ** 2 < (l.half + margin) ** 2) return true;
  }
  return false;
}

/** True where another route joins this one at the same height, so there must be no wall between them. */
export function joinsHere(line: Line, x: number, z: number, y: number): boolean {
  return linesNear(x, z, false).some((l) => l.line !== line && Math.abs(l.y - y) < 1.5 && l.dist < l.line.half + 1.5)
    || padsNear(x, z).some((p) => Math.abs(p.pad.y - y) < 1.5 && p.dist < p.pad.r + 1);
}

/** Decides where a line runs on the ground, over a bridge or through a tunnel. */
export function typesOf(line: Line): Uint8Array {
  if (line.type) return line.type;
  const n = line.x.length;
  const type = new Uint8Array(n);
  for (let i = 0; i < n; i++) {
    const [x, y, z] = [line.x[i], line.y[i], line.z[i]];
    const rivers = riversNear(x, z);
    const land = landAt(x, z, rivers);
    const water = waterAt(x, z, []);
    if (land < 0.3 || y - land > 7 || land < water || rivers.some((r) => r.dist < r.half + 9 && y > r.level) || linesBelow(line, x, z, y, 5, 5)) type[i] = BRIDGE;
    else if (land - y > 16) type[i] = TUNNEL;
  }
  // Tidy up: no tunnels under junctions, none too short, and no scraps of ground between bridges.
  const total = line.s[n - 1];
  if (line.group !== 'rail') for (let i = 0; i < n; i++) if (type[i] === TUNNEL && Math.min(line.s[i], total - line.s[i]) < 100) type[i] = GROUND;
  const runs = (each: (from: number, to: number, kind: number) => void) => {
    for (let i = 0; i < n;) {
      let k = i;
      while (k + 1 < n && type[k + 1] === type[i]) k++;
      each(i, k, type[i]);
      i = k + 1;
    }
  };
  runs((a, b, kind) => {
    if (kind === GROUND && a > 0 && b < n - 1 && b - a < 2 && type[a - 1] === type[b + 1]) type.fill(type[a - 1], a, b + 1);
  });
  runs((a, b, kind) => {
    if (kind === TUNNEL && b - a < 4) type.fill(GROUND, a, b + 1);
  });
  // A tunnel mouth needs open ground in front of it.
  for (let i = 1; i < n; i++) if (type[i] + type[i - 1] === BRIDGE + TUNNEL) type[type[i] === TUNNEL ? i : i - 1] = GROUND;
  line.type = type;
  return type;
}

/** Height inside a tunnel. */
export const TUNNEL_HEIGHT = 7;
/** Where in the stretch between open ground (0) and tunnel (1) the mouth stands. */
export const MOUTH = 0.35;

/** True where the ground surface would block a tunnel mouth and has to be cut open. */
export function mouthsNear(x: number, z: number, h: number): boolean {
  return linesNear(x, z, false).some((l) => {
    if (l.kind !== TUNNEL || l.dist > l.line.half + 0.5 || h < l.y - 0.1 || h > l.y + TUNNEL_HEIGHT + 0.5) return false;
    const type = typesOf(l.line);
    return type[l.i] !== TUNNEL || type[l.i + 1] !== TUNNEL;
  });
}

/** Road height if this point is inside a tunnel, otherwise NaN. */
export function tunnelAt(x: number, y: number, z: number): number {
  for (const l of linesNear(x, z, false)) {
    if (l.kind === TUNNEL && l.dist < l.line.half && y > l.y - 3 && y < l.y + TUNNEL_HEIGHT) return l.y;
  }
  return NaN;
}
