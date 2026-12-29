import type { Rgb } from '../world/meshBuilder.ts';
import { hash } from '../world/noise.ts';
import { type Look, Shape } from './shape.ts';

/** Every kind of piece a street is put together from. The order is what the numbers in a tile's street data mean. */
export const PIECES = [
  'window', 'plainWall', 'shop', 'door', 'corner', 'cornice', 'balcony', 'fireEscape', 'aircon', 'awning',
  'parapet', 'tank', 'cooler', 'vent',
  'trunkA', 'leavesA', 'trunkB', 'leavesB', 'lamp', 'bench', 'bin', 'hydrant', 'planter', 'postbox', 'parkingSign', 'manhole', 'stand',
] as const;
export type Piece = (typeof PIECES)[number];

/** One detail level: used up to `reach` metres away, and casting shadows in these cascades. */
export interface Level { shape: Shape; reach: number; cascades: readonly number[] }

/** How far the front of a wall stands out from the plain box behind it, which is all there is from further away. */
export const DEPTH = 0.22;
export const HALF_BAY = 1.75;
/** Heights of a window in its wall, the same as in the painted walls. */
const SILL = 0.73;
const HEAD = 2.81;
const HALF_WINDOW = 0.875;
const FLOOR = 3.6;

const WALL: Look = { color: [0.88, 0.87, 0.84], painted: true, rough: 0.92, kind: 'wall' };
const STONE: Look = { color: [0.66, 0.64, 0.6], painted: true, rough: 0.85 };
const TRIM: Look = { color: [0.58, 0.56, 0.52], rough: 0.8 };
const PANE: Look = { color: [1, 1, 1], rough: 0.08, kind: 'pane' };
const FRAME: Look = { color: [0.42, 0.41, 0.39], rough: 0.5 };
const IRON: Look = { color: [0.025, 0.027, 0.03], rough: 0.5, metal: 0.3 };
const STEEL: Look = { color: [0.42, 0.43, 0.44], rough: 0.42, metal: 0.6 };
const WOOD: Look = { color: [0.2, 0.1, 0.05], rough: 0.7 };
const SHOPGLASS: Look = { color: [0.035, 0.04, 0.045], rough: 0.05 };
/** A shop window with a room behind it, which the shader works out. */
const DISPLAY: Look = { color: [0.01, 0.011, 0.012], rough: 0.05, kind: 'display' };
const BARK: Look = { color: [0.115, 0.085, 0.062], rough: 0.95, kind: 'bark' };
const plain = (color: Rgb, rough = 0.8, metal = 0): Look => ({ color, rough, metal });
const painted = (color: Rgb = [1, 1, 1], rough = 0.5): Look => ({ color, painted: true, rough });

/** A wall front with a hole in it, and the sides of the hole back to the glass. */
function opening(s: Shape, x0: number, x1: number, y0: number, y1: number, back: number, wall: Look): void {
  const [w, z] = [HALF_BAY, DEPTH];
  s.quad([-w, 0, z], [w, 0, z], [w, y0, z], [-w, y0, z], wall);
  s.quad([-w, y1, z], [w, y1, z], [w, FLOOR, z], [-w, FLOOR, z], wall);
  s.quad([-w, y0, z], [x0, y0, z], [x0, y1, z], [-w, y1, z], wall);
  s.quad([x1, y0, z], [w, y0, z], [w, y1, z], [x1, y1, z], wall);
  s.quad([x0, y0, z], [x0, y0, back], [x0, y1, back], [x0, y1, z], wall);
  s.quad([x1, y0, back], [x1, y0, z], [x1, y1, z], [x1, y1, back], wall);
  s.quad([x0, y1, back], [x1, y1, back], [x1, y1, z], [x0, y1, z], wall);
  s.quad([x0, y0, z], [x1, y0, z], [x1, y0, back], [x0, y0, back], wall);
}

function wallWindow(fine: boolean): Shape {
  const s = new Shape();
  const [w, back] = [HALF_WINDOW, 0.03];
  opening(s, -w, w, SILL, HEAD, back, WALL);
  s.quad([-w, SILL, back], [w, SILL, back], [w, HEAD, back], [-w, HEAD, back], PANE);
  if (!fine) {
    s.box(-0.05, SILL, back, 0.05, HEAD, back + 0.04, FRAME, 'f');
    s.box(-1.04, 0.56, DEPTH, 1.04, SILL, DEPTH + 0.1, STONE, 'uf');
    s.box(-1.04, HEAD, DEPTH, 1.04, 2.98, DEPTH + 0.04, STONE, 'f');
    s.box(-HALF_BAY, 0.11, DEPTH, HALF_BAY, 0.28, DEPTH + 0.03, STONE, 'f');
    return s;
  }
  const f = back + 0.07;
  for (const x of [-w, -0.05, w - 0.09]) s.box(x, SILL, back, x + (x === -0.05 ? 0.1 : 0.09), HEAD, f, FRAME, 'lrf');
  for (const y of [SILL, HEAD - 0.09]) s.box(-w, y, back, w, y + 0.09, f, FRAME, 'udf');
  // The upper sash sits a little further out than the lower one.
  s.box(-w, 1.74, back, w, 1.81, f - 0.02, FRAME, 'udf');
  s.box(-1.1, 0.56, DEPTH, 1.1, SILL, DEPTH + 0.13, STONE);
  s.box(-1.04, HEAD, DEPTH, 1.04, 2.98, DEPTH + 0.05, STONE);
  s.box(-0.14, HEAD - 0.02, DEPTH, 0.14, 3.06, DEPTH + 0.09, STONE);
  s.box(-HALF_BAY, 0.11, DEPTH, HALF_BAY, 0.28, DEPTH + 0.04, STONE, 'udf');
  return s;
}

function shop(fine: boolean): Shape {
  const s = new Shape();
  const [w, back] = [1.55, 0.04];
  opening(s, -w, w, 0.5, 2.6, back, STONE);
  s.quad([-w, 0.5, back], [w, 0.5, back], [w, 2.6, back], [-w, 2.6, back], DISPLAY);
  // Sign above the window, its lettering chosen by the copy.
  s.box(-HALF_BAY, 2.72, DEPTH, HALF_BAY, 3.34, DEPTH + 0.1, plain([0.03, 0.03, 0.035], 0.6), fine ? 'ud' : 'u');
  s.quad([-HALF_BAY, 2.72, DEPTH + 0.1], [HALF_BAY, 2.72, DEPTH + 0.1], [HALF_BAY, 3.34, DEPTH + 0.1], [-HALF_BAY, 3.34, DEPTH + 0.1], { color: [1, 1, 1], rough: 0.6, kind: 'sign' });
  s.box(-HALF_BAY, 3.42, DEPTH, HALF_BAY, 3.6, DEPTH + 0.16, STONE, 'udf');
  if (!fine) return s;
  const f = back + 0.08;
  for (const x of [-w, -0.04, w - 0.08]) s.box(x, 0.5, back, x + 0.08, 2.6, f, IRON, 'lrf');
  for (const y of [0.5, 2.05, 2.52]) s.box(-w, y, back, w, y + 0.08, f, IRON, 'udf');
  s.box(-w, 0.42, DEPTH, w, 0.5, DEPTH + 0.06, STONE, 'uf');
  s.box(-w + 0.15, 0.1, DEPTH, w - 0.15, 0.36, DEPTH + 0.02, STONE, 'uf');
  for (const x of [-HALF_BAY, w + 0.04]) s.box(x, 0, DEPTH, x + 0.16, 2.72, DEPTH + 0.06, STONE, 'lrf');
  return s;
}

function door(fine: boolean): Shape {
  const s = new Shape();
  const STONE = plain([0.5, 0.47, 0.42], 0.85);
  opening(s, -0.95, 0.95, 0.02, 2.75, 0.03, STONE);
  s.quad([-0.95, 0.02, 0.03], [0.95, 0.02, 0.03], [0.95, 2.75, 0.03], [-0.95, 2.75, 0.03], painted([0.5, 0.5, 0.5], 0.45));
  s.box(-1.25, 2.75, DEPTH, 1.25, 3.0, DEPTH + 0.3, STONE);
  s.box(-1.2, 0, DEPTH, 1.2, 0.14, DEPTH + 0.5, TRIM, 'lruf');
  s.box(-HALF_BAY, 3.42, DEPTH, HALF_BAY, 3.6, DEPTH + 0.16, STONE, 'udf');
  if (!fine) return s;
  for (const x of [-1.2, 0.95]) s.box(x, 0, DEPTH, x + 0.25, 2.75, DEPTH + 0.1, STONE, 'lrf');
  for (const x of [-0.85, 0.07]) {
    s.box(x, 1.2, 0.03, x + 0.78, 2.45, 0.05, SHOPGLASS, 'f');
    s.box(x + 0.08, 0.25, 0.03, x + 0.7, 1.0, 0.07, painted([0.4, 0.4, 0.4], 0.45));
  }
  for (const x of [-0.13, 0.08]) s.box(x, 1.0, 0.05, x + 0.05, 1.45, 0.13, plain([0.6, 0.42, 0.15], 0.3, 0.8));
  for (const x of [-1.6, 1.42]) s.box(x, 2.1, DEPTH, x + 0.18, 2.5, DEPTH + 0.18, plain([0.8, 0.66, 0.4], 0.4));
  return s;
}

function balcony(fine: boolean): Shape {
  const s = new Shape();
  const [w, out, z0] = [1.5, 1.25, DEPTH];
  s.box(-w, 0.38, z0, w, 0.54, out, TRIM, 'lrduf');
  for (const x of [-w, w - 0.05]) s.box(x, 1.5, z0, x + 0.05, 1.56, out, IRON);
  s.box(-w, 1.5, out - 0.05, w, 1.56, out, IRON);
  const n = fine ? 19 : 8;
  for (let i = 0; i <= n; i++) {
    const x = -w + 0.01 + (i / n) * (2 * w - 0.05);
    s.box(x, 0.54, out - 0.045, x + 0.025, 1.5, out - 0.02, IRON, fine ? 'lrfb' : 'f');
  }
  for (let i = 1; i < 6 && fine; i++) for (const x of [-w + 0.01, w - 0.035]) s.box(x, 0.54, z0 + i * 0.17, x + 0.025, 1.5, z0 + i * 0.17 + 0.025, IRON, 'lrfb');
  if (fine) for (const x of [-1.2, 1.0]) s.box(x, 0.18, z0, x + 0.18, 0.38, 0.9, TRIM);
  return s;
}

function fireEscape(fine: boolean): Shape {
  const s = new Shape();
  const [w, out, z0] = [1.65, 1.3, DEPTH];
  s.box(-w, 0.36, z0, w, 0.41, out, IRON, 'lrduf');
  s.box(-w, 1.3, out - 0.04, w, 1.34, out, IRON);
  s.box(-w, 0.85, out - 0.03, w, 0.88, out, IRON, 'udf');
  for (const x of [-w, w - 0.04]) s.box(x, 1.3, z0, x + 0.04, 1.34, out, IRON);
  const n = fine ? 13 : 5;
  for (let i = 0; i <= n; i++) {
    const x = -w + (i / n) * (2 * w - 0.03);
    s.box(x, 0.41, out - 0.035, x + 0.03, 1.3, out - 0.005, IRON, fine ? 'lrfb' : 'f');
  }
  // Steps down to the floor below.
  for (const z of [0.55, 1.0]) s.quad([-1.2, 0.36, z], [-1.05, 0.36, z], [1.25, -3.2, z], [1.1, -3.2, z], IRON).quad([-1.05, 0.36, z], [-1.2, 0.36, z], [1.1, -3.2, z], [1.25, -3.2, z], IRON);
  for (let i = 0; i < 13 && fine; i++) {
    const t = (i + 0.5) / 13;
    s.box(-1.2 + t * 2.3, 0.33 - t * 3.55, 0.55, -1.0 + t * 2.3, 0.36 - t * 3.55, 1.0, IRON, 'uf');
  }
  return s;
}

function cornice(fine: boolean): Shape {
  const s = new Shape();
  const [w, y] = [HALF_BAY, 0];
  s.box(-w, y - 0.75, DEPTH, w, y - 0.62, DEPTH + 0.08, STONE, 'udf');
  s.box(-w, y - 0.28, DEPTH, w, y - 0.08, DEPTH + 0.42, STONE, 'udf');
  s.box(-w, y - 0.08, DEPTH - 0.22, w, y + 0.08, DEPTH + 0.55, STONE, 'udf');
  for (let i = 0; i < 5 && fine; i++) s.box(-w + 0.21 + i * 0.7, y - 0.62, DEPTH, -w + 0.49 + i * 0.7, y - 0.28, DEPTH + 0.32, STONE, 'lrdf');
  return s;
}

function aircon(): Shape {
  const s = new Shape();
  s.box(-0.42, 0.75, 0.05, 0.42, 1.28, DEPTH + 0.42, plain([0.55, 0.55, 0.52], 0.6));
  for (let i = 0; i < 5; i++) s.box(-0.36, 0.82 + i * 0.085, DEPTH + 0.42, 0.36, 0.86 + i * 0.085, DEPTH + 0.44, plain([0.2, 0.2, 0.2]), 'udf');
  return s;
}

function awning(fine: boolean): Shape {
  const s = new Shape();
  const [w, z, y, out, low] = [1.7, DEPTH + 0.1, 2.7, 1.5, 2.25];
  const n = fine ? 9 : 1;
  for (let i = 0; i < n; i++) {
    const [x0, x1] = [-w + (i / n) * 2 * w, -w + ((i + 1) / n) * 2 * w];
    const cloth = fine && i % 2 ? plain([0.78, 0.76, 0.7], 0.9) : painted([1, 1, 1], 0.9);
    s.quad([x0, low, out], [x1, low, out], [x1, y, z], [x0, y, z], cloth);
    s.quad([x0, y, z], [x1, y, z], [x1, low, out], [x0, low, out], cloth);
    s.quad([x0, low - 0.22, out], [x1, low - 0.22, out], [x1, low, out], [x0, low, out], cloth);
    s.quad([x1, low - 0.22, out], [x0, low - 0.22, out], [x0, low, out], [x1, low, out], cloth);
  }
  return s;
}

function tank(fine: boolean): Shape {
  const s = new Shape();
  const n = fine ? 18 : 9;
  for (const [x, z] of [[-1, -1], [1, -1], [-1, 1], [1, 1]]) s.box(x - 0.08, 0, z - 0.08, x + 0.08, 2.3, z + 0.08, IRON, 'lrfb');
  s.box(-1.3, 2.2, -1.3, 1.3, 2.35, 1.3, IRON, 'lrdufb');
  s.tube([0, 2.35, 0], [0, 5.2, 0], 1.45, 1.4, n, WOOD);
  s.tube([0, 5.15, 0], [0, 6.2, 0], 1.55, 0.05, n, plain([0.12, 0.1, 0.09]));
  for (let i = 0; i < 4 && fine; i++) s.tube([0, 2.6 + i * 0.7, 0], [0, 2.65 + i * 0.7, 0], 1.475, 1.475, n, IRON);
  return s;
}

function cooler(fine: boolean): Shape {
  const s = new Shape();
  s.box(-1.2, 0, -0.8, 1.2, 1.3, 0.8, plain([0.4, 0.41, 0.42], 0.55, 0.3), 'lrufb');
  if (!fine) return s;
  for (const x of [-0.6, 0.6]) s.tube([x, 1.3, 0], [x, 1.42, 0], 0.48, 0.48, 14, plain([0.1, 0.1, 0.1]), true);
  for (let i = 0; i < 7; i++) s.box(-1.05, 0.2 + i * 0.14, 0.8, 1.05, 0.25 + i * 0.14, 0.83, plain([0.16, 0.16, 0.17]), 'uf');
  return s;
}

const vent = () => new Shape().tube([0, 0, 0], [0, 1.1, 0], 0.13, 0.13, 8, STEEL).tube([0, 1.1, 0], [0, 1.3, 0], 0.26, 0.06, 8, STEEL, true);

type Point = readonly [number, number, number];
interface Limb { a: Point; b: Point; ra: number; rb: number; depth: number }
/** The middle of the crown of a tree one metre high. */
const CROWN = 0.67;

/** The limbs of a tree one metre high: a bare trunk that forks into a spreading crown. */
function limbs(seed: number): Limb[] {
  let n = 0;
  const rnd = () => hash(n++, seed, 77) / 2 ** 32;
  const out: Limb[] = [];
  const grow = (a: Point, turn: number, tilt: number, len: number, r: number, depth: number) => {
    const b: Point = [a[0] + Math.sin(tilt) * Math.cos(turn) * len, a[1] + Math.cos(tilt) * len, a[2] + Math.sin(tilt) * Math.sin(turn) * len];
    const thin = r * (depth === 3 ? 0.35 : 0.68);
    out.push({ a, b, ra: r, rb: thin, depth });
    if (depth === 3) return;
    const forks = depth === 0 ? 3 : 2;
    for (let i = 0; i < forks; i++) grow(b, turn + (i - (forks - 1) / 2) * (1.15 + rnd() * 0.5), Math.min(1.45, tilt * 0.75 + 0.1 + rnd() * 0.5), len * (0.66 + rnd() * 0.22), thin * 0.92, depth + 1);
  };
  const knee: Point = [(rnd() - 0.5) * 0.02, 0.2, (rnd() - 0.5) * 0.02];
  const fork: Point = [(rnd() - 0.5) * 0.045, 0.35, (rnd() - 0.5) * 0.045];
  out.push({ a: [0, 0, 0], b: [0, 0.035, 0], ra: 0.03, rb: 0.021, depth: -1 }, { a: [0, 0.035, 0], b: knee, ra: 0.021, rb: 0.018, depth: -1 }, { a: knee, b: fork, ra: 0.018, rb: 0.0165, depth: -1 });
  for (let i = 0; i < 4; i++) grow(fork, i * 1.57 + rnd() * 0.6, 0.3 + rnd() * 0.32, 0.19 + rnd() * 0.05, 0.0115, 0);
  grow(fork, rnd() * 6, 0.08, 0.27, 0.012, 0);
  return out;
}

function trunk(seed: number, depth: number, sides: number): Shape {
  const s = new Shape();
  for (const l of limbs(seed)) if (l.depth <= depth) s.tube(l.a, l.b, l.ra, l.rb, l.depth < 0 ? sides : Math.max(3, sides - 2 - l.depth), BARK);
  return s;
}

/** Sprays of leaves on flat cards along the outer branches. `litter` more lie on the ground. */
function leaves(seed: number, cards: number, size: number, litter: number): Shape {
  const s = new Shape();
  let n = 0;
  const rnd = () => hash(n++, seed, 91) / 2 ** 32;
  const twigs = limbs(seed).filter((l) => l.depth >= 1);
  const card = (p: Point, u: Point, v: Point, r: number, normal: Point, shade: number) => {
    const first = s.pos.length / 3;
    const look: Look = { color: [shade, shade * (0.93 + rnd() * 0.14), shade], painted: true, rough: 0.7 };
    // Any of the picture's four sides can be up.
    const turn = Math.floor(rnd() * 4);
    [[-1, -1], [1, -1], [1, 1], [-1, 1]].forEach(([e, f], k) => {
      const [tu, tv] = [[0, 0], [1, 0], [1, 1], [0, 1]][(k + turn) % 4];
      s.corner([p[0] + (u[0] * e + v[0] * f) * r, p[1] + (u[1] * e + v[1] * f) * r, p[2] + (u[2] * e + v[2] * f) * r], normal, look, tu, tv);
    });
    s.index.push(first, first + 1, first + 2, first, first + 2, first + 3);
  };
  const unit = (x: number, y: number, z: number): Point => {
    const len = Math.hypot(x, y, z) || 1;
    return [x / len, y / len, z / len];
  };
  for (let i = 0; i < cards; i++) {
    const l = twigs[Math.floor((i / cards) * twigs.length)];
    const t = 0.25 + rnd() * 0.85;
    const loose = 0.045 + size * 0.2;
    const p: Point = [0, 1, 2].map((k) => l.a[k] + (l.b[k] - l.a[k]) * t + (rnd() - 0.5) * loose * 2) as unknown as Point;
    const out = unit(p[0] / 0.3, (p[1] - CROWN) / 0.33, p[2] / 0.3);
    const depth = Math.min(1, Math.hypot(p[0] / 0.3, (p[1] - CROWN) / 0.33, p[2] / 0.3));
    const face = unit(out[0] + (rnd() - 0.5) * 1.8, out[1] + (rnd() - 0.2) * 1.4, out[2] + (rnd() - 0.5) * 1.8);
    const u = unit(face[2] + 1e-4, 0, -face[0]);
    const v: Point = [face[1] * u[2] - face[2] * u[1], face[2] * u[0] - face[0] * u[2], face[0] * u[1] - face[1] * u[0]];
    // Lit as one airy crown, darker towards the inside.
    card(p, u, v, size * (0.8 + rnd() * 0.45), unit(out[0], out[1] + 0.35, out[2]), 0.55 + 0.5 * depth);
  }
  for (let i = 0; i < litter; i++) {
    const [a, d] = [rnd() * 6.28, 0.04 + Math.sqrt(rnd()) * 0.17];
    const b = rnd() * 6.28;
    card([Math.cos(a) * d, 0.0025 + i * 0.0002, Math.sin(a) * d], [Math.cos(b), 0, Math.sin(b)], [Math.sin(b), 0, -Math.cos(b)], 0.06 + rnd() * 0.03, [0, 1, 0], 0.62);
  }
  return s;
}

/** Its arm reaches out over the road, which is towards +z. */
function lamp(fine: boolean): Shape {
  const s = new Shape();
  const n = fine ? 10 : 5;
  s.tube([0, 0, 0], [0, 0.9, 0], 0.15, 0.11, n, IRON).tube([0, 0.9, 0], [0, 7.4, 0], 0.075, 0.05, n, IRON);
  const arm: [number, number, number][] = [[0, 7.4, 0], [0, 7.85, 0.25], [0, 8.05, 0.75], [0, 8.05, 1.6]];
  for (let i = 0; i < 3; i++) s.tube(arm[i], arm[i + 1], 0.045, 0.04, fine ? 8 : 4, IRON);
  s.box(-0.16, 7.95, 1.4, 0.16, 8.1, 2.15, IRON, 'lrufb');
  s.quad([-0.13, 7.95, 1.45], [0.13, 7.95, 1.45], [0.13, 7.95, 2.1], [-0.13, 7.95, 2.1], plain([0.9, 0.88, 0.8], 0.3));
  return s;
}

/** Faces +z. */
function bench(fine: boolean): Shape {
  const s = new Shape();
  if (!fine) return s.box(-0.9, 0.4, -0.25, 0.9, 0.46, 0.25, WOOD, 'lrdufb').box(-0.9, 0.55, -0.32, 0.9, 0.9, -0.26, WOOD, 'lrdufb');
  for (let i = 0; i < 5; i++) s.box(-0.9, 0.42, -0.25 + i * 0.1, 0.9, 0.46, -0.17 + i * 0.1, WOOD, 'lrdufb');
  for (let i = 0; i < 3; i++) s.box(-0.9, 0.56 + i * 0.13, -0.31 - i * 0.02, 0.9, 0.66 + i * 0.13, -0.28 - i * 0.02, WOOD, 'lrdufb');
  for (const x of [-0.78, 0.72]) {
    s.box(x, 0, -0.27, x + 0.06, 0.42, -0.21, IRON, 'lrfb').box(x, 0, 0.17, x + 0.06, 0.65, 0.23, IRON, 'lrufb');
    s.box(x, 0.38, -0.27, x + 0.06, 0.42, 0.23, IRON, 'lrdf').box(x, 0.42, -0.38, x + 0.06, 0.95, -0.31, IRON, 'lrufb').box(x, 0.62, -0.33, x + 0.06, 0.66, 0.23, IRON, 'lrduf');
  }
  return s;
}

function bin(): Shape {
  const s = new Shape();
  s.tube([0, 0.05, 0], [0, 0.85, 0], 0.27, 0.3, 14, plain([0.03, 0.09, 0.05], 0.5)).tube([0, 0.85, 0], [0, 0.9, 0], 0.33, 0.33, 14, IRON);
  s.tube([0, 0.9, 0], [0, 1.02, 0], 0.33, 0.16, 14, IRON).tube([0, 1.015, 0], [0, 1.02, 0], 0.16, 0.16, 14, plain([0.005, 0.005, 0.005]), true);
  return s;
}

function hydrant(): Shape {
  const s = new Shape();
  const red = plain([0.5, 0.03, 0.02], 0.45);
  s.tube([0, 0, 0], [0, 0.06, 0], 0.17, 0.17, 12, red, true).tube([0, 0.06, 0], [0, 0.56, 0], 0.11, 0.11, 12, red);
  s.tube([0, 0.56, 0], [0, 0.61, 0], 0.15, 0.15, 12, red, true).tube([0, 0.61, 0], [0, 0.74, 0], 0.125, 0.04, 12, red, true);
  s.tube([0, 0.42, 0], [0.19, 0.42, 0], 0.05, 0.05, 8, STEEL, true).tube([0, 0.42, 0], [-0.19, 0.42, 0], 0.05, 0.05, 8, STEEL, true).tube([0, 0.38, 0], [0, 0.38, 0.2], 0.07, 0.07, 8, STEEL, true);
  return s;
}

function planter(): Shape {
  const s = new Shape();
  s.box(-0.7, 0, -0.3, 0.7, 0.5, 0.3, plain([0.42, 0.4, 0.37]), 'lrufb').box(-0.76, 0.46, -0.36, 0.76, 0.56, 0.36, plain([0.48, 0.46, 0.43]), 'lrdufb');
  let n = 0;
  const rnd = () => hash(n++, 31, 6) / 2 ** 32;
  for (let i = 0; i < 90; i++) {
    const [x, z, a, h] = [(rnd() - 0.5) * 1.3, (rnd() - 0.5) * 0.5, rnd() * 6.3, 0.62 + rnd() * 0.32];
    const [c, d] = [Math.cos(a) * 0.09, Math.sin(a) * 0.09];
    const g = 0.5 + rnd();
    const look: Look = i % 6 ? plain([0.05 * g, 0.14 * g, 0.03 * g]) : { color: [1, 1, 1], painted: true, rough: 0.7 };
    s.quad([x - c, h, z - d], [x + c, h, z + d], [x + c - d, h + 0.12, z + d + c], [x - c - d, h + 0.12, z - d + c], look);
    s.quad([x + c, h, z + d], [x - c, h, z - d], [x - c - d, h + 0.12, z - d + c], [x + c - d, h + 0.12, z + d + c], look);
  }
  return s;
}

function postbox(): Shape {
  const s = new Shape();
  const blue = plain([0.02, 0.06, 0.24], 0.4);
  s.box(-0.28, 0.15, -0.25, 0.28, 1.05, 0.25, blue, 'lrdfb');
  for (let i = 0; i < 8; i++) {
    const [a, b] = [(i / 8) * Math.PI, ((i + 1) / 8) * Math.PI];
    const p = (t: number, x: number): [number, number, number] => [x, 1.05 + Math.sin(t) * 0.25, Math.cos(t) * 0.25];
    s.quad(p(a, -0.28), p(a, 0.28), p(b, 0.28), p(b, -0.28), blue);
    for (const x of [-0.28, 0.28]) {
      const c = s.corner([x, 1.05, 0], [Math.sign(x), 0, 0], blue);
      s.corner(p(a, x), [Math.sign(x), 0, 0], blue);
      s.corner(p(b, x), [Math.sign(x), 0, 0], blue);
      s.index.push(c, ...(x > 0 ? [c + 2, c + 1] : [c + 1, c + 2]));
    }
  }
  for (const x of [-0.26, 0.2]) for (const z of [-0.23, 0.17]) s.box(x, 0, z, x + 0.06, 0.15, z + 0.06, IRON, 'lrfb');
  s.box(-0.2, 0.95, 0.25, 0.2, 1.0, 0.28, IRON);
  return s;
}

function parkingSign(): Shape {
  const s = new Shape().tube([0, 0, 0], [0, 2.7, 0], 0.03, 0.03, 6, STEEL);
  s.box(-0.17, 2.1, 0.03, 0.17, 2.6, 0.045, plain([0.7, 0.7, 0.7], 0.4), 'lrdufb');
  s.box(-0.13, 2.42, 0.045, 0.13, 2.55, 0.05, plain([0.45, 0.02, 0.02], 0.4), 'f').box(-0.13, 2.16, 0.045, 0.13, 2.2, 0.05, plain([0.45, 0.02, 0.02], 0.4), 'f');
  return s;
}

function manhole(): Shape {
  const s = new Shape().tube([0, 0, 0], [0, 0.015, 0], 0.36, 0.34, 20, plain([0.05, 0.05, 0.052], 0.5, 0.4), true);
  for (let i = -2; i <= 2; i++) s.box(-0.24, 0.015, i * 0.1 - 0.02, 0.24, 0.02, i * 0.1 + 0.02, plain([0.1, 0.1, 0.1], 0.5, 0.4), 'lrufb');
  return s;
}

/** For bicycles. */
const stand = () => new Shape().tube([-0.35, 0, 0], [-0.35, 0.72, 0], 0.028, 0.028, 7, STEEL).tube([0.35, 0, 0], [0.35, 0.72, 0], 0.028, 0.028, 7, STEEL)
  .tube([-0.35, 0.72, 0], [-0.22, 0.85, 0], 0.028, 0.028, 7, STEEL).tube([0.35, 0.72, 0], [0.22, 0.85, 0], 0.028, 0.028, 7, STEEL).tube([-0.22, 0.85, 0], [0.22, 0.85, 0], 0.028, 0.028, 7, STEEL);

/** Where wall and window pieces give way to the painted walls. */
export const WALL_REACH = 130;

export function makePieces(): Record<Piece, Level[]> {
  const two = (make: (fine: boolean) => Shape, near: number, far: number, cascades: readonly number[] = [0, 1]): Level[] =>
    [{ shape: make(true), reach: near, cascades }, { shape: make(false), reach: far, cascades: cascades.slice(1) }];
  const one = (shape: Shape, reach: number, cascades: readonly number[] = [0]): Level[] => [{ shape, reach, cascades }];
  const flat = new Shape().quad([-HALF_BAY, 0, DEPTH], [HALF_BAY, 0, DEPTH], [HALF_BAY, FLOOR, DEPTH], [-HALF_BAY, FLOOR, DEPTH], WALL);
  flat.box(-HALF_BAY, 0.11, DEPTH, HALF_BAY, 0.28, DEPTH + 0.04, STONE, 'udf');
  const woods = <T extends 'A' | 'B'>(name: T, seed: number) => ({
    [`trunk${name}`]: [
      { shape: trunk(seed, 3, 9), reach: 24, cascades: [0, 1] },
      { shape: trunk(seed, 1, 6), reach: 70, cascades: [0, 1] },
      { shape: trunk(seed, 0, 5), reach: 700, cascades: [1, 2, 3] },
    ],
    [`leaves${name}`]: [
      { shape: leaves(seed, 400, 0.052, 16), reach: 24, cascades: [0, 1] },
      { shape: leaves(seed, 84, 0.088, 8), reach: 70, cascades: [0, 1] },
      { shape: leaves(seed, 20, 0.15, 0), reach: 700, cascades: [1, 2, 3] },
    ],
  }) as unknown as Record<`trunk${T}` | `leaves${T}`, Level[]>;
  return {
    window: two(wallWindow, 20, WALL_REACH, [0]),
    plainWall: one(flat, WALL_REACH, []),
    shop: two(shop, 26, WALL_REACH, [0]),
    door: two(door, 26, WALL_REACH, [0]),
    // One metre high, stretched to the height of the building.
    corner: one(new Shape().box(-0.3, 0, -0.3, 0.3, 1, 0.3, STONE, 'lrufb'), WALL_REACH),
    cornice: two(cornice, 40, 260, [0]),
    balcony: two(balcony, 24, 200, [0, 1]),
    fireEscape: two(fireEscape, 24, 200, [0, 1]),
    aircon: one(aircon(), 90, []),
    awning: two(awning, 45, 200, [0, 1]),
    parapet: one(new Shape().box(-HALF_BAY, 0, -0.12, HALF_BAY, 0.75, DEPTH, STONE, 'ufb'), 260, []),
    tank: two(tank, 80, 600, [1, 2]),
    cooler: two(cooler, 60, 300, [1]),
    vent: one(vent(), 90, []),
    ...woods('A', 3),
    ...woods('B', 8),
    lamp: two(lamp, 45, 300, [0, 1]),
    bench: two(bench, 35, 120, [0, 1]),
    bin: one(bin(), 70),
    hydrant: one(hydrant(), 60),
    planter: one(planter(), 70),
    postbox: one(postbox(), 80),
    parkingSign: one(parkingSign(), 80),
    manhole: one(manhole(), 60, []),
    stand: one(stand(), 60),
  };
}
