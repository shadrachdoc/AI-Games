import { BLOCK_SIZE } from '../config.ts';
import { cityNear } from './land.ts';
import { along, BRIDGE, GROUND, joinsHere, type Line, lines, linesBelow, MOUTH, type Pad, pads, TUNNEL, TUNNEL_HEIGHT, typesOf } from './lines.ts';
import { MeshBuilder, type MeshData, type Rgb, type V3 } from './meshBuilder.ts';
import { plan } from './plan.ts';
import { ASPHALT_U, COLUMNS, REPEAT } from './roadTypes.ts';
import { heightAt, isPaved, LOT } from './terrain.ts';

const SURFACE = 0;
const SOLID = 1;
/** The inside of tunnels, lit by its own lamps and never by the sun. */
const LINING = 2;
/** Roads are modelled out to tiles of this level; the last level keeps only the widest routes. */
const ROAD_LEVELS = 4;
const STRIDE = [1, 1, 2, 4, 8];
/** Lifts road surfaces just clear of the city streets they run along. */
const RISE = 0.07;

const WHITE: Rgb = [1, 1, 1];
const VERGE: Rgb = [0.1, 0.12, 0.03];
const CONCRETE: Rgb = [0.42, 0.41, 0.39];
const DARK: Rgb = [0.2, 0.2, 0.2];
const STEEL: Rgb = [0.35, 0.37, 0.39];
const GRASS: Rgb = [0.165, 0.23, 0.036];
const LAMP: Rgb = [1, 0.95, 0.75];

interface Frame { x: number; z: number; y: number; s: number; rx: number; rz: number }

class RoadBuilder extends MeshBuilder {
  constructor() {
    super(3);
  }

  quad(a: V3, b: V3, c: V3, d: V3, color: Rgb, shade = 1, group = SOLID, uv?: number[]): void {
    const ux = b[0] - a[0], uy = b[1] - a[1], uz = b[2] - a[2];
    const vx = d[0] - a[0], vy = d[1] - a[1], vz = d[2] - a[2];
    const n = [uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx];
    const len = Math.sqrt(n[0] ** 2 + n[1] ** 2 + n[2] ** 2) || 1;
    const normal: V3 = [n[0] / len, n[1] / len, n[2] / len];
    const t = uv ?? [0, 0, 0, 0, 0, 0, 0, 0];
    const i = this.vertex(a, normal, t[0], t[1], color, shade);
    this.vertex(b, normal, t[2], t[3], color, shade);
    this.vertex(c, normal, t[4], t[5], color, shade);
    this.vertex(d, normal, t[6], t[7], color, shade);
    this.index[group].push(i, i + 1, i + 2, i, i + 2, i + 3);
  }

  /** A bar running from frame `f` to `g`, given its left and right offsets and top and bottom heights. */
  bar(f: Frame, g: Frame, left: number, right: number, low: number, high: number, color: Rgb, ends = false): void {
    const p = (q: Frame, side: number, up: number): V3 => [q.x + q.rx * side, q.y + up, q.z + q.rz * side];
    this.quad(p(f, left, high), p(f, right, high), p(g, right, high), p(g, left, high), color);
    this.quad(p(g, left, low), p(g, right, low), p(f, right, low), p(f, left, low), color, 0.6);
    this.quad(p(f, right, low), p(g, right, low), p(g, right, high), p(f, right, high), color, 0.85);
    this.quad(p(g, left, low), p(f, left, low), p(f, left, high), p(g, left, high), color, 0.85);
    if (!ends) return;
    this.quad(p(f, left, low), p(f, right, low), p(f, right, high), p(f, left, high), color, 0.8);
    this.quad(p(g, right, low), p(g, left, low), p(g, left, high), p(g, right, high), color, 0.8);
  }

  /** An upright post, square to the road. */
  post(f: Frame, side: number, width: number, depth: number, low: number, high: number, color: Rgb): void {
    const ax = f.rz * depth, az = -f.rx * depth;
    this.bar({ ...f, x: f.x - ax / 2, z: f.z - az / 2 }, { ...f, x: f.x + ax / 2, z: f.z + az / 2 }, side - width / 2, side + width / 2, low - f.y, high - f.y, color, true);
  }
}

/** Everything built for roads and railways in one terrain tile, or null if there is nothing. */
export function buildRoads(level: number, ix: number, iz: number, margin = 0): MeshData | null {
  if (level > ROAD_LEVELS) return null;
  const size = BLOCK_SIZE * 2 ** level;
  const ox = ix * size;
  const oz = iz * size;
  const inside = (x: number, z: number) => x >= ox - margin && x < ox + size + margin && z >= oz - margin && z < oz + size + margin;
  const b = new RoadBuilder();
  const stride = STRIDE[level];

  for (const line of lines) {
    if (level === ROAD_LEVELS && !['m3', 'm2', 'a2', 'a1', 'rail'].includes(line.kind)) continue;
    const { box } = boundsOf(line);
    if (box[0] > ox + size + margin || box[1] < ox - margin || box[2] > oz + size + margin || box[3] < oz - margin) continue;
    const last = line.x.length - 1;
    for (let i = 0; i < last; i += stride) {
      const k = Math.min(last, i + stride);
      // Each stretch belongs to the one tile that holds its middle.
      if (!inside((line.x[i] + line.x[k]) / 2, (line.z[i] + line.z[k]) / 2)) continue;
      stretch(b, line, i, k, level, ox, oz);
    }
  }
  for (const pad of pads) if (level < ROAD_LEVELS && inside(pad.x, pad.z)) junction(b, pad, level, ox, oz);
  return b.finish();
}

/** The same for a block and whatever reaches into it from the blocks around. */
export const roadsAround = (ix: number, iz: number): MeshData | null => buildRoads(0, ix, iz, 45);

/** Places for tufts along roads in one block, on the green strips between lanes and over the edges: x, y, z, the slope of the road, and 1 at an edge. */
export function grassyRows(ix: number, iz: number): number[] {
  const [ox, oz] = [ix * BLOCK_SIZE, iz * BLOCK_SIZE];
  const out: number[] = [];
  for (const line of lines) {
    // Motorways have a barrier down the middle, avenues in the city do not.
    if (line.kind === 'rail') continue;
    const rows = line.kind === 'c2' ? [0] : line.kind === 'm2' || line.kind === 'm3' ? [-1.02, 1.02] : [];
    const edges = line.kind === 'c2' ? [] : [-line.half - 0.2, line.half + 0.2];
    const { box } = boundsOf(line);
    if (box[0] > ox + BLOCK_SIZE || box[1] < ox || box[2] > oz + BLOCK_SIZE || box[3] < oz) continue;
    const type = typesOf(line);
    const end = line.s[line.s.length - 1] - line.trim[1];
    for (let i = 0; i < line.x.length - 1; i++) {
      if (type[i] !== GROUND || type[i + 1] !== GROUND) continue;
      const [x, z] = [line.x[i] - ox, line.z[i] - oz];
      const long = line.s[i + 1] - line.s[i];
      if (x < -long || x > BLOCK_SIZE + long || z < -long || z > BLOCK_SIZE + long) continue;
      for (let s = Math.ceil(Math.max(line.s[i], line.trim[0] + 1) / 0.85) * 0.85; s < Math.min(line.s[i + 1], end - 1); s += 0.85) {
        const f = frameAt(line, s, ox, oz);
        const g = frameAt(line, Math.min(end, s + 1), ox, oz);
        const [dx, dz] = [g.x - f.x, g.z - f.z];
        const rise = (g.y - f.y) / (dx * dx + dz * dz || 1);
        for (const side of [...rows, ...edges]) {
          const [px, pz] = [f.x + f.rx * side, f.z + f.rz * side];
          if (px < 0 || px >= BLOCK_SIZE || pz < 0 || pz >= BLOCK_SIZE) continue;
          const edge = edges.includes(side);
          // Not where another road joins, in streets, or where the ground falls away.
          if (edge && (joinsHere(line, ox + px, oz + pz, f.y) || isPaved(ox + px, oz + pz) || Math.abs(heightAt(ox + px, oz + pz) - f.y) > 1.6)) continue;
          out.push(px, f.y - (edge ? 0.12 : 0), pz, dx * rise, dz * rise, Number(edge));
        }
      }
    }
  }
  return out;
}

const bounds = new Map<Line, { box: [number, number, number, number] }>();
function boundsOf(line: Line): { box: [number, number, number, number] } {
  let v = bounds.get(line);
  if (!v) {
    v = { box: [Infinity, -Infinity, Infinity, -Infinity] };
    for (let i = 0; i < line.x.length; i++) {
      v.box = [Math.min(v.box[0], line.x[i]), Math.max(v.box[1], line.x[i]), Math.min(v.box[2], line.z[i]), Math.max(v.box[3], line.z[i])];
    }
    bounds.set(line, v);
  }
  return v;
}

function frameAt(line: Line, s: number, ox: number, oz: number): Frame {
  const p = along(line, s);
  const len = Math.sqrt(p.tx * p.tx + p.tz * p.tz) || 1;
  return { x: p.x - ox, z: p.z - oz, y: p.y + RISE, s, rx: -p.tz / len, rz: p.tx / len };
}

function stretch(b: RoadBuilder, line: Line, i: number, k: number, level: number, ox: number, oz: number): void {
  const total = line.s[line.s.length - 1];
  const s0 = Math.max(line.s[i], line.trim[0]);
  const s1 = Math.min(line.s[k], total - line.trim[1]);
  if (s1 - s0 < 0.05) return;
  const f = frameAt(line, s0, ox, oz);
  const g = frameAt(line, s1, ox, oz);
  const { half, kind } = line;
  const col = COLUMNS[kind];
  const type = typesOf(line);
  const edge = (q: Frame, side: number, up = 0): V3 => [q.x + q.rx * side, q.y + up, q.z + q.rz * side];
  b.quad(edge(f, -half), edge(f, half), edge(g, half), edge(g, -half), WHITE, 1, SURFACE,
    [col.u0, s0 / REPEAT, col.u1, s0 / REPEAT, col.u1, s1 / REPEAT, col.u0, s1 / REPEAT]);

  const [a, c] = [type[i], type[k]];
  const bridge = a === BRIDGE || c === BRIDGE;
  const tunnel = a === TUNNEL || c === TUNNEL;
  if (!bridge && !tunnel) {
    const drop = -0.6 - level;
    b.quad(edge(f, half, drop), edge(g, half, drop), edge(g, half), edge(f, half), VERGE);
    b.quad(edge(g, -half, drop), edge(f, -half, drop), edge(f, -half), edge(g, -half), VERGE);
  }

  if (bridge) {
    b.bar(f, g, -half - 0.4, half + 0.4, -1.6, -0.05, CONCRETE, a !== BRIDGE || c !== BRIDGE);
    if (level <= 2) {
      // Short pieces, so a gap for a joining road is no wider than it needs to be.
      const n = level === 0 ? 5 : 1;
      let from = f;
      for (let m = 1; m <= n; m++) {
        const to = m === n ? g : frameAt(line, s0 + ((s1 - s0) * m) / n, ox, oz);
        for (const side of [-1, 1]) {
          const x = ox + (from.x + to.x) / 2 + from.rx * (half + 0.2) * side;
          const z = oz + (from.z + to.z) / 2 + from.rz * (half + 0.2) * side;
          if (!joinsHere(line, x, z, (from.y + to.y) / 2)) b.bar(from, to, side < 0 ? -half - 0.4 : half, side < 0 ? -half : half + 0.4, 0, 1, CONCRETE);
        }
        from = to;
      }
    }
    if (level <= 2 && a === BRIDGE && i % 2 === 0) {
      const x = line.x[i];
      const z = line.z[i];
      const base = heightAt(x, z) - 3;
      const m = (v: number) => Math.abs(v - Math.round(v / LOT) * LOT);
      const street = cityNear(x, z) !== null && line.kind !== 'c2' && Math.min(m(x), m(z)) < 11;
      if (f.y - base > 5.5 && !street && !linesBelow(line, x, z, line.y[i], 5, 3)) {
        const w = half * 1.1;
        if (half > 8) for (const side of [-half * 0.5, half * 0.5]) b.post(f, side, 2, 1.6, base, f.y - 1.6, CONCRETE);
        else b.post(f, 0, w, 1.4, base, f.y - 1.6, CONCRETE);
      }
    }
  }

  if (tunnel && level <= 1) {
    let [p, q] = [f, g];
    const mouth = line.s[i] + (line.s[k] - line.s[i]) * (a === GROUND ? MOUTH : 1 - MOUTH);
    if (a === GROUND) p = frameAt(line, mouth, ox, oz);
    if (c === GROUND) q = frameAt(line, mouth, ox, oz);
    const w = half + 0.8;
    const H = TUNNEL_HEIGHT;
    b.quad(edge(p, -w, -0.5), edge(q, -w, -0.5), edge(q, -w, H), edge(p, -w, H), CONCRETE, 0.3, LINING);
    b.quad(edge(q, w, -0.5), edge(p, w, -0.5), edge(p, w, H), edge(q, w, H), CONCRETE, 0.3, LINING);
    b.quad(edge(p, -w, H), edge(q, -w, H), edge(q, w, H), edge(p, w, H), DARK, 0.3, LINING);
    b.quad(edge(p, -w, -0.1), edge(p, -half, -0.1), edge(q, -half, -0.1), edge(q, -w, -0.1), DARK, 0.3, LINING);
    b.quad(edge(p, half, -0.1), edge(p, w, -0.1), edge(q, w, -0.1), edge(q, half, -0.1), DARK, 0.3, LINING);
    for (const side of [-half * 0.5, half * 0.5]) {
      b.quad(edge(p, side - 0.15, H - 0.1), edge(q, side - 0.15, H - 0.1), edge(q, side + 0.15, H - 0.1), edge(p, side + 0.15, H - 0.1), LAMP, 1, LINING);
    }
    const face = a === GROUND ? p : c === GROUND ? q : null;
    if (face) {
      const d = 0.5;
      const far = { ...face, x: face.x + face.rz * d, z: face.z - face.rx * d };
      b.bar(face, far, -w - 9, -w, -3, H + 2.5, CONCRETE, true);
      b.bar(face, far, w, w + 9, -3, H + 2.5, CONCRETE, true);
      b.bar(face, far, -w, w, H, H + 2.5, CONCRETE, true);
    }
  }

  if (level === 0 && (kind === 'm2' || kind === 'm3') && !tunnel) b.bar(f, g, -0.3, 0.3, 0, 0.85, CONCRETE);
  if (kind === 'rail') railway(b, line, f, g, i, level, tunnel);
}

function railway(b: RoadBuilder, line: Line, f: Frame, g: Frame, i: number, level: number, tunnel: boolean): void {
  if (level === 0 && i % 2 === 0 && !tunnel) {
    // Masts for the overhead wires.
    for (const side of [-1, 1]) {
      b.post(f, side * 5, 0.25, 0.25, f.y, f.y + 7.2, STEEL);
      b.post(f, side * 3.6, 2.8, 0.15, f.y + 6.3, f.y + 6.45, STEEL);
    }
  }
  if (level === 0) for (const side of [-2.25, 2.25]) b.bar(f, g, side - 0.03, side + 0.03, 5.6, 5.66, DARK);
  if (level > 2) return;
  for (const p of platformsOf(line)) {
    const mid = (line.s[i] + line.s[Math.min(line.s.length - 1, i + 1)]) / 2;
    const d = Math.abs(mid - p);
    if (d > 130) continue;
    for (const side of [-1, 1]) {
      const [l, r] = side < 0 ? [-10.2, -5.6] : [5.6, 10.2];
      b.bar(f, g, l, r, -1.2, 0.95, CONCRETE, true);
      if (d > 80) continue;
      b.bar(f, g, l - 0.3, r - 0.4, 4.6, 4.9, STEEL, true);
      b.post(f, side * 9.4, 0.3, 0.3, f.y + 0.95, f.y + 4.6, STEEL);
    }
  }
}

const platforms = new Map<Line, number[]>();
/** How far along a railway each station stands. */
export function platformsOf(line: Line): number[] {
  let list = platforms.get(line);
  if (list) return list;
  list = [];
  for (const st of plan().stations) {
    let best = 60 ** 2;
    let at = -1;
    for (let i = 0; i < line.x.length; i++) {
      const d = (line.x[i] - st.at[0]) ** 2 + (line.z[i] - st.at[1]) ** 2;
      if (d < best) {
        best = d;
        at = line.s[i];
      }
    }
    if (at >= 0) list.push(at);
  }
  platforms.set(line, list);
  return list;
}

function junction(b: RoadBuilder, pad: Pad, level: number, ox: number, oz: number): void {
  const cx = pad.x - ox;
  const cz = pad.z - oz;
  const y = pad.y + RISE + 0.02;
  const up: V3 = [0, 1, 0];
  const arms = pad.arms.map(({ line, end, cut }) => {
    const total = line.s[line.s.length - 1];
    const f = frameAt(line, end ? total - cut : cut, ox, oz);
    // Right-hand side as seen leaving the junction.
    const sign = end ? -1 : 1;
    return { f, half: line.half, rx: f.rx * sign, rz: f.rz * sign };
  });

  const ring: [number, number, number][] = [];
  if (pad.kind === 'roundabout') {
    for (let k = 0; k < 32; k++) ring.push([cx + Math.cos((k / 32) * 2 * Math.PI) * pad.r, cz + Math.sin((k / 32) * 2 * Math.PI) * pad.r, y]);
  } else {
    for (const a of arms) for (const side of [-1, 1]) ring.push([a.f.x + a.rx * a.half * side, a.f.z + a.rz * a.half * side, a.f.y + 0.02]);
    ring.sort((p, q) => Math.atan2(p[1] - cz, p[0] - cx) - Math.atan2(q[1] - cz, q[0] - cx));
  }
  const uv = (x: number, z: number): [number, number] => [ASPHALT_U + ((x - cx) / 60) * 0.02, (z - cz) / REPEAT];
  const mid = b.vertex([cx, y, cz], up, ...uv(cx, cz), WHITE);
  const first = b.count;
  for (const [x, z, h] of ring) b.vertex([x, h, z], up, ...uv(x, z), WHITE);
  ring.forEach((_, k) => b.index[SURFACE].push(mid, first + ((k + 1) % ring.length), first + k));

  if (pad.kind === 'roundabout' && level <= 2) {
    const n = 16;
    const p = (k: number, r: number, h: number): V3 => [cx + Math.cos((k / n) * 2 * Math.PI) * r, y + h, cz + Math.sin((k / n) * 2 * Math.PI) * r];
    for (let k = 0; k < n; k++) {
      b.quad(p(k + 1, 9, 0), p(k, 9, 0), p(k, 9, 0.3), p(k + 1, 9, 0.3), CONCRETE);
      b.quad(p(k + 1, 9, 0.3), p(k, 9, 0.3), p(k, 0, 1.4), p(k + 1, 0, 1.4), GRASS);
    }
  }
  if (pad.kind === 'signals' && level === 0) {
    for (const a of arms) {
      // Drivers arriving keep right, which is the left side as seen from the junction.
      const side = -(a.half + 0.7);
      const f = { ...a.f, rx: a.rx, rz: a.rz };
      b.post(f, side, 0.18, 0.18, f.y - 0.3, f.y + 5.6, STEEL);
      b.post(f, side + 1.6, 3.2, 0.12, f.y + 5.45, f.y + 5.6, STEEL);
      for (const at of [side, side + 3]) {
        b.post(f, at, 0.4, 0.35, f.y + 4.2, f.y + 5.4, DARK);
        [[0.55, 0.02, 0.01], [0.5, 0.28, 0.02], [0.02, 0.4, 0.1]].forEach((c, k) => b.post(f, at, 0.22, 0.42, f.y + 5.05 - k * 0.36, f.y + 5.27 - k * 0.36, c as unknown as Rgb));
      }
    }
  }
}
