import type { Junction, Road, WorldMap } from '../map/types.ts';
import { cityNear } from '../world/land.ts';
import { along, type Line, lines, linesNear } from '../world/lines.ts';
import { isPaved, LOT, lotAt } from '../world/terrain.ts';

/** A point on a lane, with the unit direction of travel. */
export interface Pose { x: number; y: number; z: number; tx: number; tz: number }
export interface Entry { track: Track; at: number }
type Turn = 'straight' | 'left' | 'right' | 'u-turn';

/** Something cars drive along from start to end: a lane, a slip road, or a path across a junction. */
export interface Track {
  id: string;
  length: number;
  /** Speed limit in m/s at a distance along. */
  limit(s: number): number;
  pose(s: number): Pose;
  /** The junction at the far end, if there is one. */
  readonly node: Node | null;
  /** Ways on from the end, worked out when first needed. */
  onward(): Entry[];
  /** Slip roads leaving part of the way along. */
  exits: { s: number; to: Track }[];
  /** Set on paths across a junction. */
  crossing: { node: Node; turn: Turn; points: Pose[] } | null;
  /** Wide roads go before side streets. */
  main: boolean;
  /** Everything on this track, furthest along last. */
  cars: { s: number }[];
}

interface Arm { inbound: Track[]; outbound: Track[]; dx: number; dz: number; main: boolean }
export interface Node {
  key: string;
  x: number;
  z: number;
  arms: Arm[];
  kind: 'signals' | 'roundabout' | 'open';
  /** Seconds by which this junction's lights run ahead of the others. */
  shift: number;
  /** Paths being driven across it now. */
  busy: Map<object, Track>;
  /** Cars held up here, with the path each wants and when it arrived. */
  waiting: Map<object, { path: Track; since: number }>;
}
interface Piece { line: Line; road: Road; s0: number; s1: number; cut0: number; cut1: number; from: string; to: string; lanes: [Track[], Track[]] | null }

/** Cars stop this far from the middle of a city crossing. */
const CITY_CUT = 14;
/** Middle of the lane on an ordinary street, and its limit in km/h. */
const STREET_LANE = 3.2;
const STREET_KMH = 40;
/** Planned roads are drawn this far above their centre line. */
const RISE = 0.07;
const RING = 14;
const CYCLE = 26;
const GREEN = 10;

const KMH = 1 / 3.6;
const cellOf = (v: number) => Math.round(v / LOT);
const onGrid = (x: number, z: number) => Math.hypot(x - cellOf(x) * LOT, z - cellOf(z) * LOT) < 1.5;
const gridKey = (x: number, z: number) => `g${cellOf(x)}/${cellOf(z)}`;

/** Smooth path from one lane end to the start of another. */
function bend(a: Pose, b: Pose, stretch = 1): Pose[] {
  const d = Math.hypot(b.x - a.x, b.z - a.z) * stretch;
  const n = Math.max(4, Math.min(24, Math.ceil(d / 2)));
  const out: Pose[] = [];
  for (let i = 0; i <= n; i++) {
    const t = i / n;
    const h1 = t * t * t - 2 * t * t + t;
    const h2 = t * t * t - t * t;
    const f = t * t * (3 - 2 * t);
    const e1 = 3 * t * t - 4 * t + 1;
    const e2 = 3 * t * t - 2 * t;
    const g = 6 * t * (1 - t);
    const vx = (b.x - a.x) * g + (a.tx * e1 + b.tx * e2) * d;
    const vz = (b.z - a.z) * g + (a.tz * e1 + b.tz * e2) * d;
    const v = Math.hypot(vx, vz) || 1;
    out.push({
      x: a.x + (b.x - a.x) * f + (a.tx * h1 + b.tx * h2) * d,
      y: a.y + (b.y - a.y) * f,
      z: a.z + (b.z - a.z) * f + (a.tz * h1 + b.tz * h2) * d,
      tx: vx / v,
      tz: vz / v,
    });
  }
  return out;
}

/** Round the island, anticlockwise as seen from above. */
function ringPath(a: Pose, b: Pose, x: number, z: number): Pose[] {
  const from = Math.atan2(a.z - z, a.x - x) - 0.5;
  let to = Math.atan2(b.z - z, b.x - x) + 0.5;
  while (to > from) to -= Math.PI * 2;
  if (from - to > Math.PI * 1.9) to = from; // the very next arm
  const at = (q: number): Pose => ({ x: x + Math.cos(q) * RING, z: z + Math.sin(q) * RING, y: (a.y + b.y) / 2, tx: Math.sin(q), tz: -Math.cos(q) });
  const n = Math.max(1, Math.ceil((from - to) / 0.2));
  const ring: Pose[] = [];
  for (let i = 0; i <= n; i++) ring.push(at(from + ((to - from) * i) / n));
  return [...bend(a, ring[0]), ...ring.slice(1), ...bend(ring[ring.length - 1], b).slice(1)];
}

function pathTrack(id: string, points: Pose[], speed: number, crossing: Track['crossing'], main: boolean, on: () => Entry[]): Track {
  const s = [0];
  for (let i = 1; i < points.length; i++) s.push(s[i - 1] + Math.hypot(points[i].x - points[i - 1].x, points[i].z - points[i - 1].z));
  const length = s[s.length - 1];
  let list: Entry[] | null = null;
  return {
    id, length, crossing, main, node: null, exits: [], cars: [],
    limit: () => speed,
    pose(at) {
      let i = 1;
      while (i < s.length - 1 && s[i] < at) i++;
      const t = Math.min(1, Math.max(0, (at - s[i - 1]) / (s[i] - s[i - 1] || 1)));
      const [p, q] = [points[i - 1], points[i]];
      const [tx, tz] = [p.tx + (q.tx - p.tx) * t, p.tz + (q.tz - p.tz) * t];
      const v = Math.hypot(tx, tz) || 1;
      return { x: p.x + (q.x - p.x) * t, y: p.y + (q.y - p.y) * t, z: p.z + (q.z - p.z) * t, tx: tx / v, tz: tz / v };
    },
    onward: () => (list ??= on()),
  };
}

/** The lanes of the plan and the ordinary city streets as one connected network, built as it is needed. */
export class Network {
  private readonly roads: Map<string, Road>;
  private readonly junctions: Map<string, Junction>;
  private readonly links = new Map<string, Set<string>>();
  private readonly pieces: Piece[] = [];
  private readonly ends = new Map<string, { piece: Piece; end: 0 | 1 }[]>();
  private readonly nodes = new Map<string, Node>();
  private readonly streets = new Map<string, [Track, Track] | null>();
  private readonly bins = new Map<string, { piece: Piece; s: number }[]>();
  private readonly ramped = new Set<string>();

  constructor(map: WorldMap) {
    this.roads = new Map(map.roads.map((r) => [r.id, r]));
    this.junctions = new Map(map.junctions.map((j) => [j.id, j]));
    for (const j of map.junctions) {
      for (const l of j.links) {
        if (l.ramp) continue;
        const set = this.links.get(l.from) ?? new Set();
        this.links.set(l.from, set.add(l.to));
      }
    }
    const motorways = new Map<string, number>();
    for (const r of map.roads) if (r.class === 'motorway') for (const e of [r.from, r.to]) motorways.set(e, (motorways.get(e) ?? 0) + 1);
    for (const line of lines) {
      const road = this.roads.get(line.id);
      if (!road) continue;
      const total = line.s[line.s.length - 1];
      const keyOf = (id: string, i: number) => {
        // Where roads pass over a motorway, the two levels do not meet.
        if ((motorways.get(id) ?? 0) > 1) return `${id}/${road.class === 'motorway' ? 'motorway' : 'road'}`;
        return onGrid(line.x[i], line.z[i]) && (road.class === 'city' || isPaved(line.x[i], line.z[i])) ? gridKey(line.x[i], line.z[i]) : id;
      };
      const cuts = [{ s: 0, key: keyOf(road.from, 0), cut: line.trim[0] }];
      if (road.class === 'city') {
        // Main streets meet a side street at every block.
        for (let i = 1; i < line.x.length; i++) {
          const [ax, az, bx, bz] = [line.x[i - 1], line.z[i - 1], line.x[i], line.z[i]];
          const [gx, gz] = [cellOf((ax + bx) / 2) * LOT, cellOf((az + bz) / 2) * LOT];
          const d2 = (bx - ax) ** 2 + (bz - az) ** 2 || 1;
          const t = ((gx - ax) * (bx - ax) + (gz - az) * (bz - az)) / d2;
          if (t < 0 || t > 1.0001 || Math.hypot(ax + (bx - ax) * t - gx, az + (bz - az) * t - gz) > 1.5) continue;
          const s = line.s[i - 1] + (line.s[i] - line.s[i - 1]) * t;
          if (s - cuts[cuts.length - 1].s < 40 || total - s < 40) continue;
          cuts.push({ s, key: gridKey(gx, gz), cut: CITY_CUT });
        }
      }
      const last = line.x.length - 1;
      cuts.push({ s: total, key: keyOf(road.to, last), cut: line.trim[1] });
      for (let i = 1; i < cuts.length; i++) {
        const [a, b] = [cuts[i - 1], cuts[i]];
        const most = (b.s - a.s) * 0.4;
        const city = (c: typeof a) => Math.min(most, c.key[0] === 'g' ? Math.max(c.cut, CITY_CUT) : c.cut);
        const piece: Piece = { line, road, s0: a.s, s1: b.s, cut0: city(a), cut1: city(b), from: a.key, to: b.key, lanes: null };
        this.pieces.push(piece);
        for (const [key, end] of [[a.key, 0], [b.key, 1]] as const) this.ends.set(key, [...(this.ends.get(key) ?? []), { piece, end }]);
        for (let s = a.s + 30; s < b.s - 20; s += 60) {
          const p = along(line, s);
          const bin = `${Math.floor(p.x / 250)}/${Math.floor(p.z / 250)}`;
          const list = this.bins.get(bin);
          if (list) list.push({ piece, s });
          else this.bins.set(bin, [{ piece, s }]);
        }
      }
    }
  }

  // ---- Lanes
  private lanes(piece: Piece): [Track[], Track[]] {
    if (piece.lanes) return piece.lanes;
    const { line, road, s0, s1, cut0, cut1 } = piece;
    const [a, b] = [s0 + cut0, s1 - cut1];
    const make = (way: 1 | -1, node: () => Node): Track[] => road.lanes
      .filter((l) => (l.direction === 'forward') === (way === 1))
      .sort((p, q) => p.index - q.index)
      .map((lane): Track => {
        let next: Entry[] | null = null;
        const track: Track = {
          id: lane.id + (s0 > 0 ? `@${Math.round(s0)}` : ''), length: b - a, exits: [], crossing: null, main: road.class !== 'secondary', cars: [],
          get node() { return node(); },
          limit: (s) => {
            const m = way === 1 ? a + s : b - s;
            return (road.speedZones.find((q) => m >= q.fromM && m <= q.toM)?.kmh ?? road.speedKmh) * KMH;
          },
          pose: (s) => {
            const p = along(line, way === 1 ? a + s : b - s);
            const v = Math.hypot(p.tx, p.tz) || 1;
            const [tx, tz] = [p.tx / v, p.tz / v];
            return { x: p.x - tz * lane.offset, y: p.y + RISE, z: p.z + tx * lane.offset, tx: tx * way, tz: tz * way };
          },
          onward: () => (next ??= this.waysOn(track, lane.id)),
        };
        return track;
      });
    // Junctions are looked up only when a car gets near one, or the whole map would be built at once.
    piece.lanes = [make(1, () => this.node(piece.to)), make(-1, () => this.node(piece.from))];
    this.slipRoads(piece.road.from);
    this.slipRoads(piece.road.to);
    return piece.lanes;
  }

  /** Both directions of an ordinary street, from the crossing at (gx, gz) one block along x or z. */
  private street(gx: number, gz: number, alongX: boolean): [Track, Track] | null {
    const key = `${gx}/${gz}/${alongX ? 'x' : 'z'}`;
    const known = this.streets.get(key);
    if (known !== undefined) return known;
    this.streets.set(key, null);
    const [dx, dz] = alongX ? [1, 0] : [0, 1];
    const lot = lotAt(gx, gz);
    if (!lot || !lotAt(gx - dz, gz - dx)) return null;
    const [x, z] = [gx * LOT, gz * LOT];
    if (!isPaved(x, z) || !isPaved(x + dx * LOT, z + dz * LOT)) return null;
    const level = lot.city.level;
    for (let d = 5; d < LOT; d += 10) {
      // Planned routes on the same ground take the place of the street.
      for (const l of linesNear(x + dx * d, z + dz * d, false)) if (Math.abs(l.y - level) < 6 && l.dist < l.line.half + 3 && !(l.line.kind === 'c2' && Math.min(d, LOT - d) < 12)) return null;
    }
    const make = (way: 1 | -1, node: () => Node): Track => {
      let next: Entry[] | null = null;
      const [sx, sz] = [x + dx * (way > 0 ? CITY_CUT : LOT - CITY_CUT) - dz * way * STREET_LANE, z + dz * (way > 0 ? CITY_CUT : LOT - CITY_CUT) + dx * way * STREET_LANE];
      const track: Track = {
        id: `${key}${way > 0 ? '+' : '-'}`, length: LOT - CITY_CUT * 2, exits: [], crossing: null, main: false, cars: [],
        get node() { return node(); },
        limit: () => STREET_KMH * KMH,
        pose: (s) => ({ x: sx + dx * way * s, y: level, z: sz + dz * way * s, tx: dx * way, tz: dz * way }),
        onward: () => (next ??= this.waysOn(track, '')),
      };
      return track;
    };
    const pair: [Track, Track] = [make(1, () => this.node(`g${gx + dx}/${gz + dz}`)), make(-1, () => this.node(`g${gx}/${gz}`))];
    this.streets.set(key, pair);
    return pair;
  }

  // ---- Junctions
  node(key: string): Node {
    let node = this.nodes.get(key);
    if (node) return node;
    const ends = this.ends.get(key) ?? [];
    const j = this.junctions.get(key.split('/')[0]) ?? [...ends].map(({ piece, end }) => this.junctions.get(end ? piece.road.to : piece.road.from)).find((q) => q && onGrid(...q.at) && gridKey(...q.at) === key);
    const [gx, gz] = key[0] === 'g' ? key.slice(1).split('/').map(Number) : [0, 0];
    node = {
      key, x: key[0] === 'g' ? gx * LOT : (j?.at[0] ?? 0), z: key[0] === 'g' ? gz * LOT : (j?.at[1] ?? 0),
      arms: [], kind: j?.kind === 'signals' || j?.kind === 'roundabout' ? j.kind : 'open', shift: 0, busy: new Map(), waiting: new Map(),
    };
    node.shift = shiftAt(node.x, node.z);
    this.nodes.set(key, node);
    for (const { piece, end } of ends) {
      const [f, b] = this.lanes(piece);
      const p = along(piece.line, end ? piece.s1 - piece.cut1 : piece.s0 + piece.cut0);
      const way = end ? -1 : 1;
      node.arms.push({ inbound: end ? f : b, outbound: end ? b : f, dx: p.tx * way, dz: p.tz * way, main: piece.road.class !== 'secondary' });
    }
    if (key[0] === 'g' && isPaved(node.x, node.z)) {
      for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
        const pair = this.street(dx < 0 ? gx - 1 : gx, dz < 0 ? gz - 1 : gz, dx !== 0);
        if (!pair) continue;
        const out = dx + dz > 0;
        node.arms.push({ inbound: [pair[out ? 1 : 0]], outbound: [pair[out ? 0 : 1]], dx, dz, main: false });
      }
    }
    return node;
  }

  private waysOn(track: Track, laneId: string): Entry[] {
    const node = track.node;
    if (!node) return [];
    const from = node.arms.find((a) => a.inbound.includes(track));
    if (!from) return [];
    const lane = from.inbound.indexOf(track);
    const lanes = from.inbound.length;
    const end = track.pose(track.length);
    const planned = this.links.get(laneId);
    const options: { to: Track; turn: Turn; fits: boolean }[] = [];
    for (const arm of node.arms) {
      if (arm === from) continue;
      const cross = -from.dx * arm.dz + from.dz * arm.dx; // above 0 turns right, with z pointing south
      const dot = -from.dx * arm.dx - from.dz * arm.dz;
      const turn: Turn = dot > 0.75 ? 'straight' : cross > 0 ? 'right' : 'left';
      const best = turn === 'right' ? arm.outbound.length - 1 : turn === 'left' ? 0 : Math.min(lane, arm.outbound.length - 1);
      arm.outbound.forEach((to, i) => {
        const byPlan = node.key[0] !== 'g' && planned && arm.outbound.some((t) => planned.has(t.id.split('@')[0]));
        const fits = byPlan ? planned.has(to.id.split('@')[0]) : i === best && (turn === 'straight' || lane === (turn === 'right' ? lanes - 1 : 0));
        if (fits || i === best) options.push({ to, turn, fits });
      });
    }
    let use = options.filter((o) => o.fits);
    if (!use.length) use = options;
    // A dead end: turn round. The end of a motorway cut back for its slip roads has those instead.
    if (!use.length && !node.key.endsWith('/motorway') && from.outbound.length) use = [{ to: from.outbound[0], turn: 'u-turn', fits: true }];
    const result = use.flatMap(({ to, turn }): Entry[] => {
      const start = to.pose(0);
      const gap = Math.hypot(start.x - end.x, start.z - end.z);
      if (gap < 0.6) return [{ track: to, at: 0 }];
      // At a motorway fork the joining road stops short; slip roads cover the rest.
      if (gap > 150) return [];
      const points = node.kind === 'roundabout' ? ringPath(end, start, node.x, node.z) : bend(end, start, turn === 'u-turn' ? 5 : 1);
      const speed = turn === 'straight' && node.kind !== 'roundabout' ? Math.min(track.limit(track.length), to.limit(0)) : turn === 'right' ? 6 : turn === 'left' ? 7.5 : turn === 'u-turn' ? 3 : 7;
      const path = pathTrack(`${track.id}>${to.id}`, points, speed, { node, turn, points }, from.main, () => [{ track: to, at: 0 }]);
      return [{ track: path, at: 0 }];
    });
    // Where a slip road starts right at the end of a lane.
    for (const e of track.exits) if (e.s >= track.length - 1) result.push({ track: e.to, at: 0 });
    return result;
  }

  // ---- Slip roads
  /** Ties the slip roads of one junction to the lanes they leave and join. */
  private slipRoads(id: string): void {
    if (this.ramped.has(id)) return;
    this.ramped.add(id);
    const ramps = lines.filter((l) => l.kind === 'ramp' && l.id.startsWith(`${id}/`));
    if (!ramps.length) return;
    const near: Track[] = [];
    for (const key of [`${id}/motorway`, `${id}/road`]) for (const { piece } of this.ends.get(key) ?? []) near.push(...this.lanes(piece).flat());
    /** The outer lane beside a point, running the same way unless `turned`. */
    const beside = (p: Pose, reach: number, turned: 'in' | 'out' | null): { track: Track; s: number } | null => {
      let best: { track: Track; s: number } | null = null;
      let least = reach;
      for (const track of near) {
        const motorway = this.roads.get(track.id.split(':')[0])?.class === 'motorway';
        if (Boolean(turned) === motorway) continue;
        // Slip roads never reach further than this from the junction, which is at one end of the lane.
        const spots: number[] = [];
        for (let s = 0; s < track.length; s += 5) if (Math.min(s, track.length - s) < 1_000) spots.push(s);
        for (const s of [...spots, track.length]) {
          const q = track.pose(s);
          const d = Math.hypot(q.x - p.x, q.z - p.z, (q.y - p.y) * 2);
          const same = q.tx * p.tx + q.tz * p.tz;
          // Turning on or off always means turning right.
          const side = turned === 'out' ? p.tx * q.tz - p.tz * q.tx > 0.5 : turned === 'in' ? q.tx * p.tz - q.tz * p.tx > 0.5 : same > 0.8;
          if (side && d < least) [least, best] = [d, { track, s }];
        }
      }
      return best;
    };
    const starts: Track[] = [];
    for (const line of ramps) {
      const total = line.s[line.s.length - 1];
      const pose = (s: number, way: 1 | -1): Pose => {
        const p = along(line, way === 1 ? s : total - s);
        const v = Math.hypot(p.tx, p.tz) || 1;
        return { x: p.x, y: p.y + RISE, z: p.z, tx: (p.tx / v) * way, tz: (p.tz / v) * way };
      };
      const diamond = line.id.includes('/slip');
      // At an interchange every slip road is drawn from the motorway out; half of them are driven the other way.
      const way = !diamond || beside(pose(0, 1), 14, null) ? 1 : -1;
      const start = beside(pose(0, way), 16, diamond && way === -1 ? 'in' : null);
      const end = beside(pose(total, way), 16, diamond && way === 1 ? 'out' : null);
      if (!start || !end) continue;
      const speed = 60 * KMH;
      const [first, last] = [pose(0, way), pose(total, way)];
      const s0 = Math.max(0, start.s - (diamond && way === -1 ? 9 : 45));
      const s1 = Math.min(end.track.length - 1, end.s + (diamond && way === 1 ? 9 : 45));
      const slow = (turning: boolean) => (turning ? 6 : speed);
      const joining = pathTrack(`${line.id}>`, bend(last, end.track.pose(s1)), slow(diamond && way === 1), null, false, () => [{ track: end.track, at: s1 }]);
      const ramp: Track = {
        id: line.id, length: total, exits: [], crossing: null, main: false, cars: [], node: null,
        limit: () => speed, pose: (s) => pose(Math.min(total, Math.max(0, s)), way), onward: () => [{ track: joining, at: 0 }],
      };
      const leaving = pathTrack(`<${line.id}`, bend(start.track.pose(s0), first), slow(diamond && way === -1), null, false, () => [{ track: ramp, at: 0 }]);
      start.track.exits.push({ s: s0, to: leaving });
      if (!diamond) starts.push(ramp);
    }
    // Where a motorway ends in its slip roads, the lanes without one of their own squeeze into the nearest.
    for (const track of near) {
      if (track.exits.length || track.node?.key !== `${id}/motorway` || track.onward().length) continue;
      const end = track.pose(track.length);
      const far = (r: Track) => Math.hypot(r.pose(0).x - end.x, r.pose(0).z - end.z);
      const ramp = starts.sort((a, b) => far(a) - far(b))[0];
      if (!ramp || far(ramp) > 25) continue;
      track.exits.push({ s: track.length - 45, to: pathTrack(`<${ramp.id}+${track.id}`, bend(track.pose(track.length - 45), ramp.pose(25)), 60 * KMH, null, false, () => [{ track: ramp, at: 25 }]) });
    }
  }

  // ---- Finding places
  /** Lanes passing near a point, each with a distance along it; the starting points for new traffic. */
  near(x: number, z: number, reach: number): Entry[] {
    const out: Entry[] = [];
    for (let bx = Math.floor((x - reach) / 250); bx <= Math.floor((x + reach) / 250); bx++) {
      for (let bz = Math.floor((z - reach) / 250); bz <= Math.floor((z + reach) / 250); bz++) {
        for (const { piece, s } of this.bins.get(`${bx}/${bz}`) ?? []) {
          const [f, b] = this.lanes(piece);
          for (const track of f) out.push({ track, at: s - piece.s0 - piece.cut0 });
          for (const track of b) out.push({ track, at: piece.s1 - piece.cut1 - s });
        }
      }
    }
    if (cityNear(x, z)) {
      for (let gx = Math.floor((x - reach) / LOT); gx <= Math.ceil((x + reach) / LOT); gx++) {
        for (let gz = Math.floor((z - reach) / LOT); gz <= Math.ceil((z + reach) / LOT); gz++) {
          for (const alongX of [true, false]) for (const track of this.street(gx, gz, alongX) ?? []) for (const at of [20, 50, 80]) out.push({ track, at });
        }
      }
    }
    return out.filter((e) => e.at > 3 && e.at < e.track.length - 3);
  }
}

/** Junctions take turns, so the lights do not all change at once. */
export const shiftAt = (x: number, z: number): number => (Math.abs(cellOf(x) * 7 + cellOf(z) * 13) % 5) * 5;

/** Which way has the green light: 0 for east-west, 1 for north-south, -1 while the junction clears. */
export function lightAt(node: Pick<Node, 'shift'>, time: number): number {
  const t = (time + node.shift) % CYCLE;
  return t < GREEN ? 0 : t < CYCLE / 2 ? -1 : t < CYCLE / 2 + GREEN ? 1 : -1;
}
/** Which way has amber, in the first moments after its green; otherwise -1. */
export function amberAt(node: Pick<Node, 'shift'>, time: number): number {
  const t = (time + node.shift) % CYCLE;
  return t >= GREEN && t < GREEN + 1.8 ? 0 : t >= CYCLE / 2 + GREEN && t < CYCLE / 2 + GREEN + 1.8 ? 1 : -1;
}
export const axisOf = (p: { tx: number; tz: number }): number => (Math.abs(p.tx) > Math.abs(p.tz) ? 0 : 1);

const clashes = new WeakMap<Track, WeakMap<Track, boolean>>();
/** True if cars on two paths across the same junction could touch. */
export function clash(a: Track, b: Track): boolean {
  const known = clashes.get(a)?.get(b);
  if (known !== undefined) return known;
  const [p, q] = [a.crossing!.points, b.crossing!.points];
  // Cars from the same lane follow one another instead.
  const apart = Math.hypot(p[0].x - q[0].x, p[0].z - q[0].z) < 0.5;
  const hit = !apart && p.some((m) => q.some((n) => Math.hypot(m.x - n.x, m.z - n.z) < 2.5));
  for (const [s, t] of [[a, b], [b, a]]) {
    if (!clashes.has(s)) clashes.set(s, new WeakMap());
    clashes.get(s)!.set(t, hit);
  }
  return hit;
}
