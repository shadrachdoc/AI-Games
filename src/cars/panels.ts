import * as THREE from 'three';
import { DOOR_L, DOOR_R, FRONT, HOOD, REAR, TRUNK, WHEEL } from './damage.ts';
import { CARS } from './models.ts';

/** Where the panels of each model meet, in metres from the middle of the car on the road; read off the models. */
interface Joints {
  /** Bonnet: from the windscreen to near the nose, above a height. */
  hood: [back: number, front: number, y: number];
  /** Bumpers: beyond this, below that height. */
  front: [z: number, y: number];
  rear: [z: number, y: number];
  trunk: [back: number, front: number, y: number];
  door: [back: number, front: number];
  /** Which end the engine is in. */
  engine: 'front' | 'rear';
}
export const JOINTS: Joints[] = [
  { hood: [0.82, 1.98, 0.66], front: [1.72, 0.6], rear: [-1.98, 0.74], trunk: [-2.4, -1.78, 0.84], door: [-0.58, 0.78], engine: 'front' },
  { hood: [1.3, 2.3, 0.42], front: [1.92, 0.43], rear: [-1.78, 0.56], trunk: [-2.05, -1.2, 0.76], door: [-0.5, 0.95], engine: 'rear' },
  { hood: [0.84, 2.24, 0.88], front: [1.9, 0.56], rear: [-2.3, 0.62], trunk: [-2.72, -1.7, 0.9], door: [-0.56, 0.74], engine: 'front' },
  { hood: [0.74, 2.3, 0.72], front: [2.02, 0.6], rear: [-2.05, 0.6], trunk: [-2.45, -1.5, 0.86], door: [-0.68, 0.7], engine: 'front' },
  { hood: [1.34, 2.1, 0.5], front: [1.82, 0.5], rear: [-1.88, 0.58], trunk: [-2.15, -1.05, 0.78], door: [-0.72, 0.8], engine: 'rear' },
  { hood: [2.02, 2.66, 0.98], front: [2.4, 0.72], rear: [-2.62, 0.7], trunk: [-2.76, -2.7, 3], door: [0.42, 1.42], engine: 'front' },
  { hood: [1.3, 3, 1.5], front: [3, 0.95], rear: [-9, 0], trunk: [-9, -9, 9], door: [-0.6, 1], engine: 'front' },
];
/** What lies behind the panels; only there once the car is damaged. */
export const BAY_FRONT = 12;
export const BAY_REAR = 13;

/** Which panel a small triangle belongs to, by its middle and the way it faces. */
export function panelAt(model: number, x: number, y: number, z: number, ny: number): number {
  const j = JOINTS[model];
  const { max } = CARS[model];
  if (z > j.front[0] && y < j.front[1]) return FRONT;
  if (z < j.rear[0] && y < j.rear[1]) return REAR;
  if (z > j.hood[0] && z < j.hood[1] && y > j.hood[2] && ny > 0.45 && Math.abs(x) < max[0] * 0.84) return HOOD;
  if (z > j.trunk[0] && z < j.trunk[1] && y > j.trunk[2] && ny > 0.45 && Math.abs(x) < max[0] * 0.84) return TRUNK;
  if (z > j.door[0] && z < j.door[1] && Math.abs(x) > max[0] * 0.66 && y > 0.27 && y < max[1] - 0.1 && ny < 0.8) return x > 0 ? DOOR_L : DOOR_R;
  return 0;
}

type Numbers = Float32Array | Uint8Array | Int8Array | Uint16Array | Int16Array;

/**
 * The same shape with its body cut into panels: every corner gets the number of its panel in `panel`, and no two panels share one.
 * Long triangles are split up first, or there would be nothing to bend. Wheels, marked in `_tag`, stay as they are.
 */
export function panelled(geometry: THREE.BufferGeometry, model: number, longest: number): THREE.BufferGeometry {
  const names = Object.keys(geometry.attributes);
  const from = names.map((n) => geometry.getAttribute(n) as THREE.BufferAttribute);
  const data = from.map((a) => Array.from(a.array));
  const size = from.map((a) => a.itemSize);
  const p = data[names.indexOf('position')];
  const tag = names.includes('_tag') ? data[names.indexOf('_tag')] : null;
  let index = geometry.index ? Array.from(geometry.index.array) : Array.from({ length: p.length / 3 }, (_, i) => i);
  const isWheel = (v: number) => tag !== null && tag[v * 4 + 3] > 0;

  for (let round = 0; round < 5; round++) {
    const middles = new Map<number, number>();
    const next: number[] = [];
    const split = (a: number, b: number): number => {
      // Both sides of an edge come to the same answer, so no gaps open up.
      if (Math.hypot(p[a * 3] - p[b * 3], p[a * 3 + 1] - p[b * 3 + 1], p[a * 3 + 2] - p[b * 3 + 2]) <= longest) return -1;
      const key = Math.min(a, b) * 2 ** 26 + Math.max(a, b);
      let m = middles.get(key);
      if (m === undefined) {
        m = p.length / 3;
        data.forEach((d, k) => { for (let i = 0; i < size[k]; i++) d.push((d[a * size[k] + i] + d[b * size[k] + i]) / 2); });
        middles.set(key, m);
      }
      return m;
    };
    for (let i = 0; i < index.length; i += 3) {
      const t = [index[i], index[i + 1], index[i + 2]];
      const m = isWheel(t[0]) ? [-1, -1, -1] : [split(t[0], t[1]), split(t[1], t[2]), split(t[2], t[0])];
      const cut = m.filter((v) => v >= 0).length;
      if (cut === 0) next.push(...t);
      else if (cut === 3) next.push(t[0], m[0], m[2], m[0], t[1], m[1], m[2], m[1], t[2], m[0], m[1], m[2]);
      else if (cut === 1) {
        const k = m.findIndex((v) => v >= 0);
        next.push(t[k], m[k], t[(k + 2) % 3], m[k], t[(k + 1) % 3], t[(k + 2) % 3]);
      } else {
        const k = m.findIndex((v) => v < 0); // the whole edge, from t[k] to t[k + 1]
        const [a, b, c] = [t[k], t[(k + 1) % 3], t[(k + 2) % 3]];
        const [bc, ca] = [m[(k + 1) % 3], m[(k + 2) % 3]];
        next.push(a, b, bc, a, bc, ca, ca, bc, c);
      }
    }
    index = next;
    if (!middles.size) break;
  }

  const kept: number[] = [];
  const panel: number[] = [];
  const own = new Map<number, number>();
  index = index.map((v, i) => {
    const [a, b, c] = [0, 1, 2].map((k) => index[i - (i % 3) + k]);
    let which = 0;
    if (!isWheel(a)) {
      const [u, w] = [[0, 1, 2].map((k) => p[b * 3 + k] - p[a * 3 + k]), [0, 1, 2].map((k) => p[c * 3 + k] - p[a * 3 + k])];
      const n = [u[1] * w[2] - u[2] * w[1], u[2] * w[0] - u[0] * w[2], u[0] * w[1] - u[1] * w[0]];
      const mid = [0, 1, 2].map((k) => (p[a * 3 + k] + p[b * 3 + k] + p[c * 3 + k]) / 3);
      which = panelAt(model, mid[0], mid[1], mid[2], Math.abs(n[1]) / (Math.hypot(...n) || 1));
    }
    const key = v * 16 + which;
    let at = own.get(key);
    if (at === undefined) {
      at = kept.length;
      own.set(key, at);
      kept.push(v);
      panel.push(which);
    }
    return at;
  });
  const out = new THREE.BufferGeometry();
  names.forEach((name, k) => {
    const array = new (from[k].array.constructor as new (n: number) => Numbers)(kept.length * size[k]);
    kept.forEach((v, i) => { for (let j = 0; j < size[k]; j++) array[i * size[k] + j] = data[k][v * size[k] + j]; });
    out.setAttribute(name, new THREE.BufferAttribute(array, size[k], from[k].normalized));
  });
  out.setAttribute('panel', new THREE.BufferAttribute(Float32Array.from(panel), 1));
  out.setIndex(new THREE.BufferAttribute(kept.length > 65_535 ? Uint32Array.from(index) : Uint16Array.from(index), 1));
  return out;
}

/** What shows where bonnet and bumpers were: engine, radiator, beams and a dark bay. In the format of the light models. */
export function innards(model: number): THREE.BufferGeometry {
  const { max, min, hubs } = CARS[model];
  const j = JOINTS[model];
  const [half, nose, tail] = [max[0], max[2], min[2]];
  const top = j.hood[2];
  const parts: { box: [number, number, number, number, number, number]; rgb: number[]; rough: number; metal: number; panel: number }[] = [];
  const box = (x: number, y0: number, y1: number, z0: number, z1: number, rgb: number[], rough: number, metal: number, panel: number, dx = 0) =>
    parts.push({ box: [dx - x, y0, z0, dx + x, y1, z1], rgb, rough, metal, panel });
  const [black, iron, steel, bright] = [[5, 5, 6], [30, 29, 28], [62, 63, 65], [92, 94, 97]];
  const z = hubs[0][2];
  const deck = top - 0.1;
  const bay = Math.max(j.hood[0] + 0.12, z - 0.45);
  box(half * 0.6, 0.18, deck - 0.16, bay, nose - 0.42, black, 0.9, 0, BAY_FRONT);
  if (j.engine === 'front') {
    box(0.2, deck - 0.2, deck, bay + 0.1, nose - 0.62, iron, 0.55, 0.8, BAY_FRONT);
    for (const s of [-1, 1]) box(0.07, deck - 0.18, deck - 0.02, bay + 0.14, nose - 0.66, steel, 0.35, 0.9, BAY_FRONT, s * 0.29);
    box(0.13, deck - 0.24, deck - 0.04, bay + 0.1, bay + 0.3, black, 0.6, 0, BAY_FRONT, half * 0.5);
  } else box(half * 0.42, deck - 0.2, deck - 0.05, bay + 0.05, nose - 0.62, [22, 22, 24], 0.8, 0, BAY_FRONT);
  // Radiator with its frame, and the beam in front of it.
  const low = Math.min(j.front[1], 0.56);
  box(half * 0.58, 0.24, low, nose - 0.4, nose - 0.36, steel, 0.5, 0.8, BAY_FRONT);
  // Without a floor, whatever stands under the car would show through the holes.
  box(half * 0.56, 0.15, 0.19, tail + 0.4, nose - 0.4, black, 0.95, 0, BAY_FRONT);
  for (let i = 0; i < 9; i++) box(half * 0.54, 0.27 + (i * (low - 0.31)) / 8, 0.28 + (i * (low - 0.31)) / 8, nose - 0.36, nose - 0.35, black, 0.9, 0, BAY_FRONT);
  box(half * 0.6, low * 0.66, low * 0.66 + 0.09, nose - 0.34, nose - 0.27, bright, 0.35, 0.95, BAY_FRONT);
  const back = Math.min(j.rear[1], 0.6);
  box(half * 0.66, 0.24, back - 0.04, tail + 0.3, tail + 0.36, black, 0.9, 0, BAY_REAR);
  box(half * 0.68, back * 0.62, back * 0.62 + 0.09, tail + 0.22, tail + 0.29, bright, 0.35, 0.95, BAY_REAR);
  for (const s of [-1, 1]) box(0.05, back * 0.62, back * 0.62 + 0.08, tail + 0.28, tail + 0.42, steel, 0.4, 0.9, BAY_REAR, s * half * 0.45);

  const [pos, nor, col, tag, pan, index]: number[][] = [[], [], [], [], [], []];
  for (const { box: b, rgb, rough, metal, panel } of parts) {
    for (let axis = 0; axis < 3; axis++) {
      for (const sign of [0, 1]) {
        const first = pos.length / 3;
        const [u, v] = [(axis + 1) % 3, (axis + 2) % 3];
        for (const [du, dv] of [[0, 0], [1, 0], [1, 1], [0, 1]]) {
          const q = [0, 0, 0];
          q[axis] = b[axis + sign * 3];
          q[u] = b[u + du * 3];
          q[v] = b[v + dv * 3];
          pos.push(...q);
          nor.push(...[0, 1, 2].map((k) => (k === axis ? sign * 2 - 1 : 0)));
          col.push(...rgb, 255);
          tag.push(0, rough * 255, metal * 255, 0);
          pan.push(panel);
        }
        index.push(...(sign ? [0, 1, 2, 0, 2, 3] : [0, 2, 1, 0, 3, 2]).map((k) => first + k));
      }
    }
  }
  const out = new THREE.BufferGeometry();
  out.setAttribute('position', new THREE.BufferAttribute(Float32Array.from(pos), 3));
  out.setAttribute('normal', new THREE.BufferAttribute(Float32Array.from(nor), 3));
  out.setAttribute('color', new THREE.BufferAttribute(Uint8Array.from(col), 4, true));
  out.setAttribute('_tag', new THREE.BufferAttribute(Uint8Array.from(tag), 4));
  out.setAttribute('panel', new THREE.BufferAttribute(Float32Array.from(pan), 1));
  out.setIndex(new THREE.BufferAttribute(Uint16Array.from(index), 1));
  return out;
}

/** One panel or wheel by itself: the same corners, only its own triangles, and the box it fills. Null if the model has none. */
export function pieceOf(whole: THREE.BufferGeometry, part: number): { geometry: THREE.BufferGeometry; box: THREE.Box3 } | null {
  const [panel, tag, position] = ['panel', '_tag', 'position'].map((n) => whole.getAttribute(n));
  const index: number[] = [];
  const box = new THREE.Box3();
  const v = new THREE.Vector3();
  const all = whole.index!;
  for (let i = 0; i < all.count; i += 3) {
    const a = all.getX(i);
    if (part >= WHEEL ? tag.getW(a) !== part - WHEEL + 1 : panel.getX(a) !== part) continue;
    for (let k = 0; k < 3; k++) {
      index.push(all.getX(i + k));
      box.expandByPoint(v.fromBufferAttribute(position, all.getX(i + k)));
    }
  }
  if (!index.length) return null;
  const geometry = new THREE.BufferGeometry();
  for (const n of ['position', 'normal', 'color', '_tag', 'panel']) geometry.setAttribute(n, whole.getAttribute(n));
  geometry.setIndex(new THREE.BufferAttribute(Uint32Array.from(index), 1));
  return { geometry, box };
}
