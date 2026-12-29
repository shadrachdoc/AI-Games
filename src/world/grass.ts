import { BLOCK_SEGMENTS, BLOCK_SIZE, SEED } from '../config.ts';
import { grassyRows, roadsAround } from './buildRoads.ts';
import type { MeshData } from './meshBuilder.ts';
import { hash, noise } from './noise.ts';

/** Where grass grows in one 250 m block: a patch for every square metre that has any. */
export interface GrassData {
  /** Height of the ground in each square metre, in steps of `step` above `base`. */
  heights: Uint16Array<ArrayBuffer>;
  /** How tall the grass is there, in centimetres; 0 where none grows. City lawns have the top bit set. */
  tall: Uint8Array<ArrayBuffer>;
  /** Patches along roads, six numbers each: place, slope (x and z), and 1 for those at the edge, 0 for those between lanes. */
  rows: Float32Array<ArrayBuffer>;
  base: number;
  step: number;
}

export const GRASS_CELLS = BLOCK_SIZE;
export const LAWN_BIT = 128;
const LAWN_TALL = 24;
const SQUARE = BLOCK_SIZE / BLOCK_SEGMENTS;

/** What the ground is like at a place in a block: height and colour, exactly as its triangles are drawn. */
export function groundAt(positions: Float32Array, colors: Uint8Array, x: number, z: number, out: { h: number; r: number; g: number; b: number }): void {
  const N = BLOCK_SEGMENTS + 1;
  const i = Math.min(BLOCK_SEGMENTS - 1, Math.max(0, Math.floor(x / SQUARE)));
  const j = Math.min(BLOCK_SEGMENTS - 1, Math.max(0, Math.floor(z / SQUARE)));
  const [u, v] = [x / SQUARE - i, z / SQUARE - j];
  const a = j * N + i;
  const near = u + v < 1;
  const [p, q, r] = near ? [a, a + 1, a + N] : [a + N + 1, a + N, a + 1];
  const [s, t] = near ? [u, v] : [1 - u, 1 - v];
  const mix = (list: ArrayLike<number>, size: number, k: number) => list[p * size + k] * (1 - s - t) + list[q * size + k] * s + list[r * size + k] * t;
  out.h = mix(positions, 3, 1);
  out.r = mix(colors, 4, 0);
  out.g = mix(colors, 4, 1);
  out.b = mix(colors, 4, 2);
}

/** `bare` marks grid corners of the ground that are cut open or under water. */
export function growGrass(ix: number, iz: number, positions: Float32Array, colors: Uint8Array, bare: Uint8Array, city: MeshData | null, lawn: readonly number[]): GrassData | null {
  const n = GRASS_CELLS;
  const height = new Float32Array(n * n);
  const tall = new Uint8Array(n * n);
  const [ox, oz] = [ix * BLOCK_SIZE, iz * BLOCK_SIZE];
  const at = { h: 0, r: 0, g: 0, b: 0 };
  const N = BLOCK_SEGMENTS + 1;
  let any = false;
  let [low, high] = [Infinity, -Infinity];
  const plant = (k: number, h: number, cm: number) => {
    height[k] = h;
    tall[k] = cm;
    any = true;
    low = Math.min(low, h);
    high = Math.max(high, h);
  };
  for (let j = 0; j < n; j++) {
    for (let i = 0; i < n; i++) {
      const [x, z] = [i + 0.5, j + 0.5];
      const c = Math.floor(z / SQUARE) * N + Math.floor(x / SQUARE);
      if (bare[c] || bare[c + 1] || bare[c + N] || bare[c + N + 1]) continue;
      groundAt(positions, colors, x, z, at);
      // The greener the ground, the thicker the grass; sand, rock and snow have none.
      const green = Math.min(at.g / (at.r + 1) - 1.04, at.g / (at.b + 1) - 1.5) * 4;
      if (at.g < 8 || green <= 0 || hash(ox + i, oz + j, SEED + 60) / 2 ** 32 > green) continue;
      const wild = 0.5 + 0.5 * noise((ox + x) / 9, (oz + z) / 9, SEED + 61);
      plant(j * n + i, at.h, Math.round(34 + wild * 34));
    }
  }

  // City parks lie on top of the streets.
  if (city) {
    raster(city, (k, h, v) => {
      if (Math.abs(city.colors[v * 4] - lawn[0]) + Math.abs(city.colors[v * 4 + 1] - lawn[1]) + Math.abs(city.colors[v * 4 + 2] - lawn[2]) < 3) plant(k, h, LAWN_TALL | LAWN_BIT);
    }, 0.5, 0, 0);
  }

  // Nothing grows through roads, rails and walls, though blades may lean a little over the edge.
  const roads = roadsAround(ix, iz);
  if (roads) for (const dx of [-0.22, 0.22]) for (const dz of [-0.22, 0.22]) {
    raster(roads, (k, h, v) => {
      const c = v * 4;
      // The island in a roundabout is green itself, on top of the tarmac.
      if (roads.colors[c + 1] > roads.colors[c] * 1.3) plant(k, h, 40 | LAWN_BIT);
      else if (tall[k] && h > height[k] - 0.25 && h < height[k] + 4) tall[k] = 0;
    }, 0.5, dx, dz);
  }

  const rows = new Float32Array(grassyRows(ix, iz));
  if (!any && !rows.length) return null;
  if (!any) [low, high] = [0, 0];
  const step = Math.max(0.001, (high - low) / 65_535);
  const heights = new Uint16Array(n * n);
  for (let k = 0; k < heights.length; k++) if (tall[k]) heights[k] = Math.round((height[k] - low) / step);
  return { heights, tall, rows, base: low, step };
}

/** Calls `hit` for every square metre whose middle, moved a little, lies under a face that can be seen from above. */
function raster(mesh: MeshData, hit: (cell: number, h: number, vertex: number) => void, half: number, dx: number, dz: number): void {
  const { positions: p, index } = mesh;
  const n = GRASS_CELLS;
  const [mx, mz] = [half + dx, half + dz];
  for (let t = 0; t < index.length; t += 3) {
    const [a, b, c] = [index[t] * 3, index[t + 1] * 3, index[t + 2] * 3];
    const [ax, az, bx, bz, cx, cz] = [p[a], p[a + 2], p[b], p[b + 2], p[c], p[c + 2]];
    const area = (bx - ax) * (cz - az) - (bz - az) * (cx - ax);
    if (Math.abs(area) < 1e-4) continue;
    const i0 = Math.max(0, Math.ceil(Math.min(ax, bx, cx) - mx));
    const i1 = Math.min(n - 1, Math.floor(Math.max(ax, bx, cx) - mx));
    const j0 = Math.max(0, Math.ceil(Math.min(az, bz, cz) - mz));
    const j1 = Math.min(n - 1, Math.floor(Math.max(az, bz, cz) - mz));
    for (let j = j0; j <= j1; j++) {
      for (let i = i0; i <= i1; i++) {
        const [x, z] = [i + mx - ax, j + mz - az];
        const v = (x * (cz - az) - z * (cx - ax)) / area;
        const w = (z * (bx - ax) - x * (bz - az)) / area;
        if (v >= 0 && w >= 0 && v + w <= 1) hit(j * n + i, p[a + 1] + (p[b + 1] - p[a + 1]) * v + (p[c + 1] - p[a + 1]) * w, index[t]);
      }
    }
  }
}
