import * as THREE from 'three';
import { type Look, Shape } from '../street/shape.ts';
import { CARS, VAN } from './models.ts';

type P = [number, number, number];
/** Surfaces as the shader for light car models knows them: paint, brake lamps, reversing lamps, headlamps. */
const [PAINT, STOP, BACK, HEAD] = [1, 2, 3, 4];
const skin = (color: P, rough: number, metal = 0, tag = 0): Look => ({ color, rough, metal, tag });
const BODY = skin([1, 1, 1], 0.3, 0, PAINT);
const GLASS = skin([0.02, 0.025, 0.03], 0.04);
const BLACK = skin([0.02, 0.02, 0.022], 0.7);
const GAP = skin([0.045, 0.045, 0.05], 0.6);
const RUBBER = skin([0.022, 0.022, 0.024], 0.92);
const STEEL = skin([0.42, 0.43, 0.45], 0.35, 0.7);

const { hubs, plan } = CARS[VAN];
const RADIUS = hubs[0][1];
const ARCH = RADIUS + 0.07;
const FLOOR = 0.3;

/** `v` read off a line of points (z, value). */
function read(points: [number, number][], z: number): number {
  for (let i = 1; i < points.length; i++) {
    const [[a, p], [b, q]] = [points[i - 1], points[i]];
    if (z <= b) return p + ((q - p) * Math.max(0, z - a)) / (b - a);
  }
  return points[points.length - 1][1];
}
const topAt = (z: number) => read([[-2.75, 2.34], [-2.6, 2.44], [1, 2.46], [1.22, 2.38], [2.02, 1.27], [2.5, 1.12], [2.68, 1], [2.75, 0.84]], z);
const halfAt = (z: number) => read(plan, z);
/** Lower edge of the side, which goes up over the wheels. */
function lowAt(z: number): number {
  for (const wheel of [hubs[0][2], hubs[2][2]]) if (Math.abs(z - wheel) < ARCH) return Math.max(FLOOR, RADIUS + Math.sqrt(ARCH ** 2 - (z - wheel) ** 2));
  return FLOOR;
}
/** How far out the side is at a height: it leans in above the waist. */
const sideAt = (y: number, z: number) => halfAt(z) - Math.max(0, y - 1.15) * 0.085;

/** Half of the outline across the van, from the sill up to the middle of the roof. */
function rib(z: number): [number, number][] {
  const [top, low] = [topAt(z), lowAt(z)];
  const waist = Math.min(1.15, top - 0.1);
  const eaves = Math.max(waist + 0.02, top - 0.16);
  const x = sideAt(eaves, z);
  return [[halfAt(z), low], [halfAt(z), low + (waist - low) * 0.5], [halfAt(z), waist], [sideAt((waist + eaves) / 2, z), (waist + eaves) / 2], [x, eaves], [x - 0.035, top - 0.07], [x - 0.12, top - 0.015], [x * 0.5, top + 0.012], [0, top + 0.02]];
}

/** The police van, in the format of the light car models; `fine` has the small parts as well. */
export function vanShape(fine: boolean): THREE.BufferGeometry {
  const parts: { shape: Shape; wheel: number }[] = [];
  const s = new Shape();
  parts.push({ shape: s, wheel: 0 });
  const stops = new Set([-2.75, -2.72, -2.6, -0.9, -0.1, 0.42, 1, 1.22, 1.6, 2.02, 2.2, 2.5, 2.6, 2.68, 2.75]);
  for (const wheel of [hubs[0][2], hubs[2][2]]) {
    const n = fine ? 10 : 5;
    for (let i = 0; i <= n; i++) stops.add(wheel - Math.cos((i / n) * Math.PI) * (ARCH - 0.002));
    for (const d of [-1, 1]) stops.add(wheel + d * (ARCH + 0.002));
  }
  const z = [...stops].sort((a, b) => a - b);
  for (let i = 1; i < z.length; i++) {
    const [a, b] = [rib(z[i - 1]), rib(z[i])];
    for (let k = 1; k < a.length; k++) {
      s.quad([a[k - 1][0], a[k - 1][1], z[i - 1]], [a[k][0], a[k][1], z[i - 1]], [b[k][0], b[k][1], z[i]], [b[k - 1][0], b[k - 1][1], z[i]], BODY);
      s.quad([-b[k - 1][0], b[k - 1][1], z[i]], [-b[k][0], b[k][1], z[i]], [-a[k][0], a[k][1], z[i - 1]], [-a[k - 1][0], a[k - 1][1], z[i - 1]], BODY);
    }
  }
  // Back and nose.
  for (const [at, way] of [[z[0], -1], [z[z.length - 1], 1]]) {
    const r = rib(at);
    for (let k = 1; k < r.length; k++) {
      const [[x0, y0], [x1, y1]] = [r[k - 1], r[k]];
      const q: P[] = [[x0, y0, at], [x1, y1, at], [-x1, y1, at], [-x0, y0, at]];
      if (way > 0) s.quad(q[0], q[1], q[2], q[3], BODY);
      else s.quad(q[3], q[2], q[1], q[0], BODY);
    }
  }
  s.box(-0.62, 0.22, -2.6, 0.62, 0.95, 2.55, BLACK, 'lrdufb');

  /** A flat piece lying just over the side, between two places and two heights. */
  const onSide = (z0: number, z1: number, y0: number, y1: number, look: Look, slant = 0) => {
    for (const side of [1, -1]) {
      const p = (y: number, at: number): P => [side * (sideAt(y, at) + 0.008), y, at];
      if (side > 0) s.quad(p(y0, z1), p(y0, z0), p(y1, z0), p(y1, z1 - slant), look);
      else s.quad(p(y0, z0), p(y0, z1), p(y1, z1 - slant), p(y1, z0), look);
    }
  };
  onSide(0.5, 1.36, 1.24, 1.98, GLASS, 0.34);
  // Gaps round the doors and handles.
  for (const at of [0.42, 1.42]) onSide(at - 0.007, at + 0.007, at > 1 ? 0.82 : 0.42, at > 1 ? 1.24 : 2.2, GAP);
  onSide(-0.95, -0.938, 0.42, 2.2, GAP);
  onSide(0.42, 1.42, 0.405, 0.42, GAP);
  onSide(0.5, 0.68, 1.02, 1.06, BLACK);
  onSide(-0.05, 0.13, 1.02, 1.06, BLACK);
  onSide(-1.2, 1.2, 0.3, 0.4, BLACK);
  // Windscreen, on the slope between roof and bonnet.
  const slope = (t: number): [number, number] => [1.27 + 0.68 * t, topAt(1.27 + 0.68 * t) + 0.03];
  const [[z0, y0], [z1, y1]] = [slope(0), slope(1)];
  s.quad([-0.86, y1, z1], [0.86, y1, z1], [0.8, y0, z0], [-0.8, y0, z0], GLASS);
  for (const x of [-0.45, 0.25]) s.quad([x, y1 + 0.012, z1 + 0.008], [x + 0.55, y1 + 0.03, z1 - 0.01], [x + 0.55, y1 + 0.045, z1 - 0.018], [x, y1 + 0.027, z1], BLACK);
  // Nose: grille, bumper, lamps and plate.
  const nose = z[z.length - 1];
  s.box(-0.56, 0.62, nose - 0.08, 0.56, 0.82, nose + 0.012, BLACK, 'lrduf');
  if (fine) for (let i = 0; i < 3; i++) s.box(-0.54, 0.65 + i * 0.055, nose, 0.54, 0.668 + i * 0.055, nose + 0.024, STEEL, 'udf');
  for (const side of [1, -1]) {
    const x = (a: number, b: number): [number, number] => (side > 0 ? [a, b] : [-b, -a]);
    const [h0, h1] = x(0.58, 0.87);
    s.quad([h0, 0.72, side > 0 ? 2.77 : 2.6], [h1, 0.72, side > 0 ? 2.6 : 2.77], [h1, 0.95, side > 0 ? 2.57 : 2.73], [h0, 0.95, side > 0 ? 2.73 : 2.57], skin([0.75, 0.77, 0.8], 0.08, 0, HEAD));
    const [m0, m1] = x(0.99, 1.2);
    s.box(m0, 1.22, 1.36, m1, 1.56, 1.46, BLACK, 'lrdufb');
    const [t0, t1] = x(0.79, 0.92);
    s.box(t0, 0.95, -2.765, t1, 1.34, -2.7, skin([0.42, 0.01, 0.01], 0.2, 0, STOP), 'lrdub');
    s.box(t0, 0.84, -2.765, t1, 0.93, -2.7, skin([0.7, 0.7, 0.7], 0.2, 0, BACK), 'lrdub');
    const [w0, w1] = x(0.12, 0.74);
    s.quad([w1, 1.4, -2.757], [w0, 1.4, -2.757], [w0, 2, -2.757], [w1, 2, -2.757], GLASS);
  }
  s.box(-0.98, 0.32, 2.3, 0.98, 0.58, 2.62, BLACK, 'lrdu').box(-0.72, 0.32, 2.6, 0.72, 0.58, 2.79, BLACK, 'lrduf');
  for (const side of [1, -1]) {
    const a: P[] = [[side * 0.98, 0.32, 2.4], [side * 0.72, 0.32, 2.79], [side * 0.72, 0.58, 2.79], [side * 0.98, 0.58, 2.4]];
    if (side > 0) s.quad(a[1], a[0], a[3], a[2], BLACK);
    else s.quad(a[0], a[1], a[2], a[3], BLACK);
  }
  s.box(-0.96, 0.32, -2.82, 0.96, 0.56, -2.6, BLACK, 'lrdub');
  s.box(-0.007, 0.6, -2.758, 0.007, 2.25, -2.74, GAP, 'lrb');
  for (const [at, way] of [[2.795, 1], [-2.825, -1]]) {
    const q: P[] = [[-0.26 * way, 0.39, at], [0.26 * way, 0.39, at], [0.26 * way, 0.5, at], [-0.26 * way, 0.5, at]];
    s.quad(q[0], q[1], q[2], q[3], skin([0.7, 0.7, 0.66], 0.5));
  }

  hubs.forEach(([x, y, at], i) => {
    const w = new Shape();
    parts.push({ shape: w, wheel: i + 1 });
    const side = Math.sign(x);
    const n = fine ? 20 : 10;
    const [inside, out] = [x - side * 0.12, x + side * 0.12];
    w.tube([inside, y, at], [out, y, at], RADIUS, RADIUS, n, RUBBER);
    w.tube([out, y, at], [out + side * 0.004, y, at], RADIUS, RADIUS * 0.64, n, RUBBER);
    w.tube([out + side * 0.004, y, at], [out - side * 0.03, y, at], RADIUS * 0.64, RADIUS * 0.25, n, STEEL);
    w.tube([out - side * 0.03, y, at], [out + side * 0.01, y, at], RADIUS * 0.25, RADIUS * 0.2, n, BLACK, true);
    if (fine) for (let k = 0; k < 8; k++) {
      const a = (k / 8) * Math.PI * 2;
      const [cy, cz] = [y + Math.cos(a) * RADIUS * 0.46, at + Math.sin(a) * RADIUS * 0.46];
      w.tube([out - side * 0.05, cy, cz], [out - side * 0.004, cy, cz], 0.035, 0.035, 5, BLACK, true);
    }
    w.tube([inside + side * 0.01, y, at], [inside, y, at], RADIUS, RADIUS * 0.2, n, RUBBER, true);
  });
  return crowd(parts);
}

/** Puts the parts together, with every corner of the bodywork rounded that is not meant to be an edge. */
function crowd(parts: { shape: Shape; wheel: number }[]): THREE.BufferGeometry {
  const [pos, col, tag, index]: number[][] = [[], [], [], []];
  for (const { shape, wheel } of parts) {
    const first = pos.length / 3;
    pos.push(...shape.pos);
    for (let i = 0; i < shape.pos.length / 3; i++) col.push(...[0, 1, 2].map((k) => Math.round(255 * Math.min(1, shape.col[i * 3 + k]))), 255);
    for (let i = 0; i < shape.pos.length / 3; i++) tag.push(shape.look[i * 4 + 3], Math.round(shape.look[i * 4 + 1] * 255), Math.round(shape.look[i * 4 + 2] * 255), wheel);
    index.push(...shape.index.map((i) => first + i));
  }
  // Normals: those of all faces that meet in a point and lie nearly in one plane.
  const point = (i: number): P => [pos[i * 3], pos[i * 3 + 1], pos[i * 3 + 2]];
  const faces: { n: P; at: number[] }[] = [];
  const around = new Map<string, P[]>();
  const key = (i: number) => point(i).map((v) => Math.round(v * 2_000)).join();
  for (let i = 0; i < index.length; i += 3) {
    const at = index.slice(i, i + 3);
    const [a, b, c] = at.map(point);
    const [u, v] = [[0, 1, 2].map((k) => b[k] - a[k]), [0, 1, 2].map((k) => c[k] - a[k])];
    const n: P = [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]];
    const long = Math.hypot(...n);
    if (long < 1e-9) continue;
    faces.push({ n, at });
    for (const k of at) around.set(key(k), [...(around.get(key(k)) ?? []), n]);
  }
  const out = { pos: [] as number[], nor: [] as number[], col: [] as number[], tag: [] as number[] };
  for (const { n, at } of faces) {
    const long = Math.hypot(...n);
    for (const i of at) {
      const sum = [0, 0, 0];
      for (const m of around.get(key(i))!) if ((m[0] * n[0] + m[1] * n[1] + m[2] * n[2]) / (Math.hypot(...m) * long) > 0.72) for (let k = 0; k < 3; k++) sum[k] += m[k];
      const size = Math.hypot(...sum) || 1;
      out.pos.push(...point(i));
      out.nor.push(...sum.map((v) => v / size));
      out.col.push(...col.slice(i * 4, i * 4 + 4));
      out.tag.push(...tag.slice(i * 4, i * 4 + 4));
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(Float32Array.from(out.pos), 3));
  g.setAttribute('normal', new THREE.BufferAttribute(Float32Array.from(out.nor), 3));
  g.setAttribute('color', new THREE.BufferAttribute(Uint8Array.from(out.col), 4, true));
  g.setAttribute('_tag', new THREE.BufferAttribute(Uint8Array.from(out.tag), 4));
  g.setIndex(new THREE.BufferAttribute(Uint32Array.from({ length: out.pos.length / 3 }, (_, i) => i), 1));
  return g;
}
