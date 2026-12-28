import { BLOCK_SEGMENTS, BLOCK_SIZE, FAR_SEGMENTS } from '../config.ts';
import { buildCity, type CityData } from './buildCity.ts';
import { riversNear } from './plan.ts';
import { colorAt, heightAt, isPaved, waterAt } from './terrain.ts';

export interface TileData {
  level: number;
  ix: number;
  iz: number;
  /** Relative to the tile's own corner, so values stay small and precise. */
  positions: Float32Array<ArrayBuffer>;
  normals: Float32Array<ArrayBuffer>;
  colors: Uint8Array<ArrayBuffer>;
  /** Lowest and highest point of everything in the tile: ground, water and buildings. */
  minY: number;
  maxY: number;
  water: { positions: Float32Array<ArrayBuffer>; index: Uint16Array<ArrayBuffer> } | null;
  city: CityData | null;
}

export const tileSize = (level: number) => BLOCK_SIZE * 2 ** level;
export const segmentsOf = (level: number) => (level === 0 ? BLOCK_SEGMENTS : FAR_SEGMENTS);

/** Cities are drawn out to tiles of this level, simplifying as they get further away. */
const CITY_LEVELS = 5;

/** Grid vertices round the edge, in order, each once. */
function rim(seg: number): number[] {
  const n = seg + 1;
  const out: number[] = [];
  for (let i = 0; i < seg; i++) out.push(i);
  for (let j = 0; j < seg; j++) out.push(j * n + seg);
  for (let i = seg; i > 0; i--) out.push(seg * n + i);
  for (let j = seg; j > 0; j--) out.push(j * n);
  return out;
}

export function buildTile(level: number, ix: number, iz: number): TileData {
  const size = tileSize(level);
  const seg = segmentsOf(level);
  const step = size / seg;
  const N = seg + 1;
  const P = N + 2; // one extra sample on every side, for normals that match across edges
  const ox = ix * size;
  const oz = iz * size;

  const heights = new Float64Array(P * P);
  const rivers = [];
  for (let j = 0; j < P; j++) {
    for (let i = 0; i < P; i++) {
      const x = ox + (i - 1) * step;
      const z = oz + (j - 1) * step;
      const near = riversNear(x, z);
      rivers.push(near);
      heights[j * P + i] = heightAt(x, z, near);
    }
  }

  const edge = rim(seg);
  const count = N * N + edge.length;
  const positions = new Float32Array(count * 3);
  const normals = new Float32Array(count * 3);
  const colors = new Uint8Array(count * 4);
  const levels = new Float64Array(N * N);
  const rgb: [number, number, number] = [0, 0, 0];
  let minY = Infinity;
  let maxY = -Infinity;
  let wet = false;
  const city = level <= CITY_LEVELS ? buildCity(level, ix, iz) : null;

  for (let j = 0; j < N; j++) {
    for (let i = 0; i < N; i++) {
      const p = (j + 1) * P + i + 1;
      const v = j * N + i;
      const x = ox + i * step;
      const z = oz + j * step;
      const h = heights[p];
      const dx = (heights[p + 1] - heights[p - 1]) / (2 * step);
      const dz = (heights[p + P] - heights[p - P]) / (2 * step);
      const up = 1 / Math.sqrt(dx * dx + dz * dz + 1);
      // Rivers need several samples across to be modelled; beyond that they are painted on.
      const water = waterAt(x, z, step < 16 ? rivers[p] : []);
      levels[v] = water;
      if (h < water) {
        wet = true;
        maxY = Math.max(maxY, water);
      }

      positions[v * 3] = i * step;
      // Sink the ground under streets, or the two surfaces would flicker through each other.
      positions[v * 3 + 1] = city !== null && isPaved(x, z) ? h - 3 - step * 0.05 : h;
      positions[v * 3 + 2] = j * step;
      normals[v * 3] = -dx * up;
      normals[v * 3 + 1] = up;
      normals[v * 3 + 2] = -dz * up;
      colorAt(x, z, h, up, water, rivers[p], step, rgb);
      for (let c = 0; c < 3; c++) colors[v * 4 + c] = Math.round(Math.min(1, Math.max(0, rgb[c])) * 255);
      colors[v * 4 + 3] = 255;
      if (h < minY) minY = h;
      if (h > maxY) maxY = h;
    }
  }

  // A skirt hangs from the edge to hide gaps beside tiles of a different detail level.
  const drop = 2 + step * 1.5;
  edge.forEach((v, k) => {
    const s = N * N + k;
    for (let c = 0; c < 3; c++) {
      positions[s * 3 + c] = positions[v * 3 + c] - (c === 1 ? drop : 0);
      normals[s * 3 + c] = normals[v * 3 + c];
    }
    for (let c = 0; c < 4; c++) colors[s * 4 + c] = colors[v * 4 + c];
  });

  return {
    level, ix, iz, positions, normals, colors, minY: minY - drop - 3 - step * 0.05, maxY: Math.max(maxY, city?.maxY ?? -Infinity), city,
    water: wet ? buildWater(positions, levels, seg) : null,
  };
}

/** Lake and river surface: every grid square with water in it, reaching just under the bank. */
function buildWater(ground: Float32Array, levels: Float64Array, seg: number): TileData['water'] {
  const N = seg + 1;
  const ids = new Int32Array(N * N).fill(-1);
  const pos: number[] = [];
  const index: number[] = [];
  const id = (v: number) => {
    if (ids[v] < 0) {
      ids[v] = pos.length / 3;
      pos.push(ground[v * 3], levels[v], ground[v * 3 + 2]);
    }
    return ids[v];
  };
  for (let j = 0; j < seg; j++) {
    for (let i = 0; i < seg; i++) {
      const a = j * N + i;
      const quad = [a, a + 1, a + N, a + N + 1];
      if (quad.some((v) => Number.isNaN(levels[v])) || !quad.some((v) => ground[v * 3 + 1] < levels[v])) continue;
      index.push(id(a), id(a + N), id(a + 1), id(a + 1), id(a + N), id(a + N + 1));
    }
  }
  return index.length ? { positions: new Float32Array(pos), index: new Uint16Array(index) } : null;
}

/** Triangle list shared by every tile with this many segments, skirt included. */
export function buildTileIndex(seg: number): Uint16Array<ArrayBuffer> {
  const N = seg + 1;
  const index: number[] = [];
  for (let j = 0; j < seg; j++) {
    for (let i = 0; i < seg; i++) {
      const a = j * N + i;
      const c = a + N;
      index.push(a, c, a + 1, a + 1, c, c + 1);
    }
  }
  const edge = rim(seg);
  edge.forEach((v, k) => {
    const m = (k + 1) % edge.length;
    const s = N * N;
    index.push(v, edge[m], s + k, edge[m], s + m, s + k);
  });
  return new Uint16Array(index);
}
