import type { Rgb } from '../world/meshBuilder.ts';
import { type Look, Shape } from '../street/shape.ts';
import { RIG } from '../traffic/rig.ts';

const PAINT: Look = { color: [1, 1, 1], painted: true, rough: 0.28 };
const CHROME: Look = { color: [0.78, 0.79, 0.8], rough: 0.14, metal: 0.95 };
const ALLOY: Look = { color: [0.62, 0.63, 0.65], rough: 0.3, metal: 0.8 };
const BLACK: Look = { color: [0.015, 0.015, 0.017], rough: 0.6 };
const RUBBER: Look = { color: [0.02, 0.02, 0.021], rough: 0.92 };
const FRAME: Look = { color: [0.035, 0.035, 0.04], rough: 0.6, metal: 0.2 };
const GLASS: Look = { color: [0.02, 0.024, 0.028], rough: 0.04 };
const plain = (color: Rgb, rough = 0.5): Look => ({ color, rough });
const AMBER = plain([0.9, 0.35, 0.02], 0.3);
const TAIL: Look = { color: [0.5, 0.01, 0.008], rough: 0.3, kind: 'lamp' };
type P = [number, number, number];

/** Rounds off everything made since corner `from`, except over edges sharper than about 40 degrees. */
function soften(s: Shape, from: number): void {
  const at = new Map<string, number[]>();
  const key = (i: number) => [0, 1, 2].map((k) => Math.round(s.pos[i * 3 + k] * 1000)).join();
  const count = s.pos.length / 3;
  for (let i = from; i < count; i++) {
    const list = at.get(key(i));
    if (list) list.push(i);
    else at.set(key(i), [i]);
  }
  const flat = s.nor.slice();
  for (let i = from; i < count; i++) {
    const sum = [0, 0, 0];
    for (const j of at.get(key(i))!) {
      const dot = flat[i * 3] * flat[j * 3] + flat[i * 3 + 1] * flat[j * 3 + 1] + flat[i * 3 + 2] * flat[j * 3 + 2];
      if (dot > 0.76) for (let k = 0; k < 3; k++) sum[k] += flat[j * 3 + k];
    }
    const len = Math.hypot(...sum) || 1;
    for (let k = 0; k < 3; k++) s.nor[i * 3 + k] = sum[k] / len;
  }
}

/** A skin over outlines one behind the other, back to front, each going anticlockwise as seen from the front. */
function loft(s: Shape, rings: P[][], look: Look, caps = true): void {
  const from = s.pos.length / 3;
  for (let r = 1; r < rings.length; r++) {
    const [a, b] = [rings[r - 1], rings[r]];
    a.forEach((_, i) => {
      const j = (i + 1) % a.length;
      s.quad(a[i], a[j], b[j], b[i], look);
    });
  }
  if (caps) {
    for (const [ring, front] of [[rings[0], false], [rings[rings.length - 1], true]] as const) {
      const c = s.corner([0, 0, 0].map((_, k) => ring.reduce((n, p) => n + p[k], 0) / ring.length) as P, [0, 0, front ? 1 : -1], look);
      ring.forEach((p) => s.corner(p, [0, 0, front ? 1 : -1], look));
      ring.forEach((_, i) => {
        const j = (i + 1) % ring.length;
        s.index.push(c, ...(front ? [c + 1 + i, c + 1 + j] : [c + 1 + j, c + 1 + i]));
      });
    }
  }
  soften(s, from);
}

/** A rectangle with round corners, across the truck at z. */
function rounded(z: number, half: number, y0: number, y1: number, r: number, n: number): P[] {
  const out: P[] = [];
  for (const [cx, cy, a] of [[half - r, y1 - r, 0], [-half + r, y1 - r, 1], [-half + r, y0 + r, 2], [half - r, y0 + r, 3]]) {
    for (let i = 0; i <= n; i++) {
      const t = (a + i / n) * (Math.PI / 2);
      out.push([cx + Math.cos(t) * r, cy + Math.sin(t) * r, z]);
    }
  }
  return out;
}

/** A side view drawn as points (z, y), anticlockwise as seen from the left, pulled out to a width. */
function profile(s: Shape, points: [number, number][], half: number, look: Look): void {
  const from = s.pos.length / 3;
  points.forEach(([z, y], i) => {
    const [z2, y2] = points[(i + 1) % points.length];
    s.quad([-half, y, z], [-half, y2, z2], [half, y2, z2], [half, y, z], look);
  });
  for (const x of [half, -half]) {
    const c = s.corner([x, points.reduce((n, p) => n + p[1], 0) / points.length, points.reduce((n, p) => n + p[0], 0) / points.length], [Math.sign(x), 0, 0], look);
    points.forEach(([z, y]) => s.corner([x, y, z], [Math.sign(x), 0, 0], look));
    points.forEach((_, i) => {
      const j = (i + 1) % points.length;
      s.index.push(c, ...(x > 0 ? [c + 1 + i, c + 1 + j] : [c + 1 + j, c + 1 + i]));
    });
  }
  soften(s, from);
}

/** A mudguard: part of a ring over a wheel. Angles are measured from the front, upwards. */
function guard(s: Shape, x0: number, x1: number, y: number, z: number, r: number, a0: number, a1: number, n: number, look: Look): void {
  const from = s.pos.length / 3;
  for (let i = 0; i < n; i++) {
    const p = (k: number, x: number, d: number): P => {
      const a = a0 + ((a1 - a0) * k) / n;
      return [x, y + Math.sin(a) * d, z + Math.cos(a) * d];
    };
    s.quad(p(i, x0, r), p(i, x1, r), p(i + 1, x1, r), p(i + 1, x0, r), look);
    s.quad(p(i, x1, r - 0.05), p(i, x0, r - 0.05), p(i + 1, x0, r - 0.05), p(i + 1, x1, r - 0.05), BLACK);
    for (const [x, way] of [[x0, -1], [x1, 1]]) {
      const [a, b, c, d] = [p(i, x, r - 0.05), p(i, x, r), p(i + 1, x, r), p(i + 1, x, r - 0.05)];
      if (way > 0) s.quad(b, a, d, c, look);
      else s.quad(a, b, c, d, look);
    }
  }
  soften(s, from);
}

/** The pulling half. Its middle is between the axles, on the road. */
export function tractorShape(fine: boolean): Shape {
  const s = new Shape();
  const n = fine ? 4 : 1;
  // Cab, with a sloping windscreen, and the bonnet in front of it.
  profile(s, [[-0.8, 0.95], [-0.8, 2.85], [-0.68, 3.0], [0.42, 3.0], [0.62, 2.92], [1.1, 2.08], [1.2, 1.95], [1.2, 0.95]], 1.08, PAINT);
  s.quad([-0.98, 2.1, 1.1], [0.98, 2.1, 1.1], [0.94, 2.84, 0.677], [-0.94, 2.84, 0.677], GLASS);
  if (fine) s.quad([-0.02, 2.1, 1.108], [0.02, 2.1, 1.108], [0.02, 2.84, 0.685], [-0.02, 2.84, 0.685], BLACK);
  for (const x of [1.085, -1.085]) {
    const pane: P[] = [[x, 2.02, 0.95], [x, 2.02, -0.05], [x, 2.72, -0.05], [x, 2.72, 0.55]];
    if (x > 0) s.quad(pane[0], pane[1], pane[2], pane[3], GLASS);
    else s.quad(pane[1], pane[0], pane[3], pane[2], GLASS);
  }
  loft(s, [rounded(1.15, 0.92, 0.95, 2.03, 0.16, n), rounded(2.2, 0.86, 0.95, 1.92, 0.2, n), rounded(2.95, 0.76, 0.98, 1.72, 0.2, n), rounded(3.18, 0.68, 1.02, 1.58, 0.16, n)], PAINT);
  // Grille, headlamps and bumper.
  loft(s, [rounded(3.1, 0.62, 0.98, 1.6, 0.1, n), rounded(3.25, 0.62, 0.98, 1.58, 0.1, n)], CHROME);
  s.quad([-0.53, 1.06, 3.256], [0.53, 1.06, 3.256], [0.53, 1.5, 3.256], [-0.53, 1.5, 3.256], BLACK);
  if (fine) for (let i = 0; i < 6; i++) s.box(-0.53, 1.09 + i * 0.07, 3.25, 0.53, 1.115 + i * 0.07, 3.275, CHROME, 'udf');
  loft(s, [rounded(2.95, 1.2, 0.4, 0.92, 0.12, n), rounded(3.3, 1.18, 0.42, 0.9, 0.12, n), rounded(RIG.nose, 1.08, 0.47, 0.85, 0.1, n)], PAINT);
  s.quad([-0.6, 0.55, 3.405], [0.6, 0.55, 3.405], [0.6, 0.68, 3.405], [-0.6, 0.68, 3.405], BLACK);
  s.quad([-0.17, 0.44, 3.41], [0.17, 0.44, 3.41], [0.17, 0.54, 3.41], [-0.17, 0.54, 3.41], plain([0.7, 0.7, 0.68]));
  for (const x of [-1, 1]) {
    guard(s, x < 0 ? -1.24 : 0.74, x < 0 ? -0.74 : 1.24, RIG.wheel, RIG.steerAxle, 0.68, -0.1, Math.PI * 0.98, fine ? 12 : 6, PAINT);
    s.box(x * 0.97 - 0.2, 1.0, 2.75, x * 0.97 + 0.2, 1.24, 3.08, PAINT);
    s.quad([x * 0.97 - 0.17, 1.02, 3.085], [x * 0.97 + 0.17, 1.02, 3.085], [x * 0.97 + 0.17, 1.21, 3.085], [x * 0.97 - 0.17, 1.21, 3.085], plain([0.85, 0.87, 0.9], 0.08));
    // Fuel tanks, steps, mirrors and exhaust stack.
    s.tube([x * 0.93, 0.72, -0.95], [x * 0.93, 0.72, 0.75], 0.31, 0.31, fine ? 16 : 8, CHROME, true).tube([x * 0.93, 0.72, 0.75], [x * 0.93, 0.72, -0.95], 0.308, 0.308, fine ? 16 : 8, CHROME, true);
    s.box(x * 1.05 - 0.17, 0.42, 0.85, x * 1.05 + 0.17, 0.5, 1.45, ALLOY, 'lrduf').box(x * 1.0 - 0.17, 0.82, 0.85, x * 1.0 + 0.17, 0.88, 1.35, ALLOY, 'lrduf');
    s.box(x * 1.36 - 0.11, 1.98, 0.98, x * 1.36 + 0.11, 2.62, 1.1, BLACK, 'lrdufb');
    s.quad([x * 1.36 + 0.09, 2.02, 0.975], [x * 1.36 - 0.09, 2.02, 0.975], [x * 1.36 - 0.09, 2.58, 0.975], [x * 1.36 + 0.09, 2.58, 0.975], CHROME);
    for (const y of [2.05, 2.55]) s.tube([x * 1.08, y, 0.95], [x * 1.3, y, 1.04], 0.018, 0.018, 4, BLACK);
    s.box(x * 0.92 - 0.3, 0.12, -4.05, x * 0.92 + 0.3, 0.95, -4.02, BLACK, 'lrfb');
    guard(s, x < 0 ? -1.22 : 0.62, x < 0 ? -0.62 : 1.22, RIG.wheel, -2.1, 0.62, 0.35, 1.5, fine ? 5 : 3, BLACK);
    guard(s, x < 0 ? -1.22 : 0.62, x < 0 ? -0.62 : 1.22, RIG.wheel, -3.4, 0.62, 1.64, 2.8, fine ? 5 : 3, BLACK);
    s.box(x * 0.45 - 0.05, 0.72, -4, x * 0.45 + 0.05, 0.98, 1.2, FRAME, 'lrdufb');
    s.box(x * 0.5 - 0.09, 0.72, -4.04, x * 0.5 + 0.09, 0.84, -4.0, TAIL, 'b');
  }
  const sides = fine ? 12 : 6;
  s.tube([-1.16, 0.95, -0.95], [-1.16, 1.5, -0.95], 0.06, 0.06, sides, CHROME).tube([-1.16, 1.5, -0.95], [-1.16, 2.75, -0.95], 0.11, 0.11, sides, CHROME);
  s.tube([-1.16, 2.75, -0.95], [-1.16, 3.5, -0.95], 0.07, 0.07, sides, CHROME).tube([-1.16, 3.5, -0.95], [-1.16, 3.72, -1.08], 0.07, 0.065, sides, CHROME);
  for (const x of [-0.8, -0.28, 0, 0.28, 0.8]) s.box(x - 0.07, 3.0, 0.3, x + 0.07, 3.07, 0.42, AMBER);
  if (fine) {
    s.tube([-0.45, 3.1, -0.3], [-0.45, 3.1, 0.35], 0.03, 0.09, 8, CHROME, true).tube([-0.45, 3.0, -0.1], [-0.45, 3.1, -0.1], 0.02, 0.02, 4, CHROME);
    for (const x of [1.1, -1.1]) s.box(x - 0.02, 1.72, -0.02, x + 0.02, 1.77, 0.18, CHROME, 'lrduf');
    for (let i = 0; i < 3; i++) s.tube([-0.3 + i * 0.3, 1.5, -0.8], [-0.2 + i * 0.2, 1.2, -1.75], 0.02, 0.02, 5, plain(i ? [0.4, 0.02, 0.02] : [0.02, 0.05, 0.3]));
  }
  // The plate the trailer rests on.
  s.box(-0.5, 0.98, -3.3, 0.5, 1.1, -2.2, FRAME, 'lrufb');
  return s;
}

const MIDDLE = 2.33;
const [WIDE, HIGH] = [1.22, 1.0];

/** The tank on its wheels, measured from the coupling. */
export function trailerShape(fine: boolean): Shape {
  const s = new Shape();
  const around = fine ? 32 : 14;
  // An egg-shaped tank with domed ends.
  const [z0, z1] = [-RIG.back + 0.25, RIG.front];
  const ring = (z: number, k: number): P[] => [...Array(around)].map((_, i) => {
    const a = (i / around) * Math.PI * 2;
    return [Math.cos(a) * WIDE * k, MIDDLE + Math.sin(a) * HIGH * k, z];
  });
  const dome: [number, number][] = fine ? [[0, 0.35], [0.06, 0.66], [0.17, 0.86], [0.32, 0.96], [0.52, 1]] : [[0, 0.5], [0.15, 0.85], [0.52, 1]];
  const inner = fine ? [0.25, 0.5, 0.75] : [];
  loft(s, [
    ...dome.map(([d, k]) => ring(z0 + d, k)), ...inner.map((t) => ring(z0 + 0.52 + (z1 - z0 - 1.04) * t, 1)), ...[...dome].reverse().map(([d, k]) => ring(z1 - d, k)),
  ], PAINT);
  // Company name and stripes, laid over both sides.
  const [b0, b1] = [z0 + 0.6, z1 - 0.6];
  const steps = fine ? 10 : 4;
  for (const side of [1, -1]) {
    for (let i = 0; i < steps; i++) {
      const [t0, t1] = [i / steps, (i + 1) / steps];
      const at = (t: number): [P, P, P] => {
        const a = -0.72 + t * 1.5;
        const n = [Math.cos(a) / WIDE, Math.sin(a) / HIGH];
        const len = Math.hypot(...n);
        const p = (z: number): P => [side * Math.cos(a) * (WIDE + 0.008), MIDDLE + Math.sin(a) * (HIGH + 0.008), z];
        return [p(side > 0 ? b1 : b0), p(side > 0 ? b0 : b1), [(side * n[0]) / len, n[1] / len, 0]];
      };
      const [a, b, m] = at(t0);
      const [d, c, k] = at(t1);
      const look: Look = { color: [1, 1, 1], painted: true, rough: 0.28, kind: 'livery' };
      const first = s.corner(a, m, look, 0, t0);
      s.corner(b, m, look, 1, t0);
      s.corner(c, k, look, 1, t1);
      s.corner(d, k, look, 0, t1);
      s.index.push(first, first + 1, first + 2, first, first + 2, first + 3);
    }
  }
  // Walkway and hatches on top.
  for (const x of [-0.42, 0.36]) s.box(x, 3.22, z0 + 0.8, x + 0.06, 3.46, z1 - 0.8, PAINT, 'lrufb');
  for (let i = 0; i < 4; i++) s.tube([0, 3.3, z0 + 2 + i * 2.4], [0, 3.43, z0 + 2 + i * 2.4], 0.24, 0.24, fine ? 14 : 7, ALLOY, true);
  // Frame with a strip of red and white reflectors.
  for (const x of [-1, 1]) {
    s.box(x * 1.17 - 0.05, 1.18, z0 + 0.1, x * 1.17 + 0.05, 1.34, z1 - 0.2, ALLOY, 'lrdufb');
    const count = fine ? 18 : 6;
    for (let i = 0; i < count; i++) {
      const [a, b] = [z0 + 0.15 + ((z1 - z0 - 0.4) * i) / count, z0 + 0.15 + ((z1 - z0 - 0.4) * (i + 1)) / count];
      const look = plain(i % 2 ? [0.75, 0.75, 0.75] : [0.6, 0.02, 0.02], 0.3);
      if (x > 0) s.quad([1.225, 1.22, b], [1.225, 1.22, a], [1.225, 1.3, a], [1.225, 1.3, b], look);
      else s.quad([-1.225, 1.22, a], [-1.225, 1.22, b], [-1.225, 1.3, b], [-1.225, 1.3, a], look);
    }
    s.box(x * 0.5 - 0.06, 0.95, z0 + 0.1, x * 0.5 + 0.06, 1.4, 0.4, FRAME, 'lrdufb');
    // Landing legs, lockers, mudguards and flaps.
    s.box(x * 0.85 - 0.06, 0.32, -2.35, x * 0.85 + 0.06, 1.2, -2.23, ALLOY, 'lrdufb').box(x * 0.85 - 0.15, 0.28, -2.42, x * 0.85 + 0.15, 0.33, -2.16, ALLOY, 'lrdufb');
    for (const z of [-3.6, -5.6]) s.box(x * 1.0 - 0.2, 0.55, z, x * 1.0 + 0.2, 1.17, z + 0.65, plain([0.6, 0.6, 0.58], 0.4), 'lrdufb');
    guard(s, x < 0 ? -1.22 : 0.62, x < 0 ? -0.62 : 1.22, RIG.wheel, -7.85, 0.64, 0.1, 1.5, fine ? 6 : 3, ALLOY);
    guard(s, x < 0 ? -1.22 : 0.62, x < 0 ? -0.62 : 1.22, RIG.wheel, -9.15, 0.64, 1.64, 3.0, fine ? 6 : 3, ALLOY);
    s.box(x * 0.92 - 0.3, 0.14, z0 + 0.32, x * 0.92 + 0.3, 0.95, z0 + 0.35, BLACK, 'lrfb');
    s.box(x * 0.85 - 0.16, 0.98, z0 - 0.06, x * 0.85 + 0.16, 1.1, z0, TAIL, 'b').box(x * 0.45 - 0.1, 0.98, z0 - 0.06, x * 0.45 + 0.1, 1.1, z0, TAIL, 'b');
    s.tube([x * 0.2, 1.3, z0 - 0.05], [x * 0.2, 3.3, z0 + 0.25], 0.022, 0.022, 5, ALLOY);
  }
  s.box(-1.2, 0.92, z0, 1.2, 1.18, z0 + 0.12, FRAME, 'lrdufb').box(-1.1, 0.5, z0 - 0.02, 1.1, 0.62, z0 + 0.06, FRAME, 'lrdufb');
  if (fine) for (let i = 0; i < 6; i++) s.tube([-0.2, 1.5 + i * 0.3, z0 - 0.02 + i * 0.045], [0.2, 1.5 + i * 0.3, z0 - 0.02 + i * 0.045], 0.018, 0.018, 4, ALLOY);
  // Hazard diamond on a plate at the back, as every fuel truck carries.
  s.box(-1.0, 1.18, z0, -0.5, 1.68, z0 + 0.03, ALLOY, 'lrufb');
  s.quad([-0.75, 1.2, z0 - 0.006], [-0.98, 1.43, z0 - 0.006], [-0.75, 1.66, z0 - 0.006], [-0.52, 1.43, z0 - 0.006], plain([0.7, 0.03, 0.02], 0.35));
  for (const y of [1.1]) s.tube([0, y, -4.2], [0.9, y - 0.25, -4.2], 0.08, 0.08, 8, ALLOY, true);
  return s;
}

/** A pair of wheels with the axle between them, round x at the origin. */
export function axleShape(fine: boolean, twin: boolean): Shape {
  const s = new Shape();
  const n = fine ? 22 : 10;
  const r = RIG.wheel;
  for (const x of [-1, 1]) {
    for (const inner of twin ? [0, 1] : [0]) {
      const [a, b] = [1.23 - inner * 0.33, 0.95 - inner * 0.33];
      s.tube([x * b, 0, 0], [x * a, 0, 0], r, r, n, RUBBER);
      if (inner) continue;
      s.tube([x * a, 0, 0], [x * (a + 0.012), 0, 0], r, r * 0.62, n, RUBBER);
      s.tube([x * (a + 0.012), 0, 0], [x * (a - (twin ? 0.13 : -0.02)), 0, 0], r * 0.6, r * 0.28, n, ALLOY);
      s.tube([x * (a - (twin ? 0.13 : -0.02)), 0, 0], [x * (a + (twin ? -0.02 : 0.06)), 0, 0], r * 0.28, r * 0.2, n, CHROME, true);
      if (fine) for (let i = 0; i < 8; i++) {
        const t = (i / 8) * Math.PI * 2;
        const [y, z] = [Math.cos(t) * r * 0.46, Math.sin(t) * r * 0.46];
        s.tube([x * (a - 0.03), y, z], [x * (a + 0.015), y, z], 0.035, 0.035, 5, BLACK, true);
      }
    }
    // The inner side of the wheel.
    const back = x * (0.95 - (twin ? 0.33 : 0));
    s.tube([back + x * 0.02, 0, 0], [back, 0, 0], r, r * 0.3, n, RUBBER, true);
  }
  s.tube([-0.7, 0, 0], [0.7, 0, 0], 0.07, 0.07, 6, FRAME);
  return s;
}
