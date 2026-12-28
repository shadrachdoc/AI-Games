import { SEA_LEVEL, SEED } from '../config.ts';
import type { Airport, City, P2 } from '../map/types.ts';
import { fbm, noise, ridged, smoothstep } from './noise.ts';
import { calmAt, lakeAt, type NearRiver, plan, plannedHeight, RIVER_REACH, riversNear, warp } from './plan.ts';

/** Streets are centred on multiples of this, two lots to each side of a 250 m block. */
export const LOT = 125;

const w: P2 = [0, 0];

/** Metres outside an airport's rectangle; 0 or less is inside. */
function outside(a: Airport, x: number, z: number): number {
  // Planned headings are multiples of 45 degrees, so no trigonometry is needed.
  const D = 0.7071067811865476;
  const [ux, uz] = a.heading === 0 ? [0, -1] : a.heading === 90 ? [1, 0] : a.heading === 45 ? [D, -D] : [D, D];
  const dx = x - a.at[0];
  const dz = z - a.at[1];
  return Math.max(Math.abs(dx * ux + dz * uz) - a.lengthM / 2, Math.abs(dx * uz - dz * ux) - a.widthM / 2);
}

function cityNear(x: number, z: number): { city: City; dist: number } | null {
  for (const city of plan().cities) {
    const dx = x - city.at[0];
    const dz = z - city.at[1];
    const d2 = dx * dx + dz * dz;
    if (d2 < (city.radius * 1.25) ** 2) return { city, dist: Math.sqrt(d2) };
  }
  return null;
}

/**
 * Ground height in metres. A pure function of position, the map plan and SEED: nothing about
 * load order, player path, detail level or worker can affect it.
 */
export function heightAt(x: number, z: number, rivers: NearRiver[] = riversNear(x, z)): number {
  warp(x, z, w);
  const lake = lakeAt(w[0], w[1]);
  const base = plannedHeight(w[0], w[1]);
  const calm = calmAt(w[0], w[1]);
  let h = base;
  if (base > 1 && calm > 0) {
    const inland = smoothstep(4, 60, base) * calm;
    h += inland * fbm(x, z, 900, 4, SEED + 40) * 14;
    const high = smoothstep(350, 1_300, base) * calm;
    if (high > 0) h += high * (ridged(x, z, 1_900, 6, SEED + 41) - 0.42) * 330;
  }
  h += fbm(x, z, 110, 3, SEED + 42) * 1.6 * smoothstep(1.5, 12, Math.abs(base)) * calm;

  const near = cityNear(x, z);
  if (near) {
    const { city, dist } = near;
    // Level the city, easing down to the planned shore where it meets the sea.
    const flat = base + (city.level - base) * smoothstep(0.1, 0.6, base / city.level);
    h = flat + (h - flat) * smoothstep(city.radius, city.radius * 1.25, dist);
  }

  for (const r of rivers) {
    const bank = r.half + 8;
    const valley = Math.min(RIVER_REACH - 20, 90 + 3 * Math.abs(h - r.level));
    if (r.dist < bank + valley) {
      const shaped = r.level + 1.2 + (h - r.level - 1.2) * smoothstep(bank, bank + valley, r.dist);
      // Cut freely, but do not build banks out into lakes or the sea.
      h = shaped < h ? shaped : h + (shaped - h) * (Number.isNaN(lake) ? smoothstep(0, 4, h) : 0);
    }
  }
  for (const r of rivers) {
    if (r.dist >= r.half + 8) continue;
    const depth = 1.5 + r.half * 0.05;
    h = Math.min(h, r.level - depth + (depth + 1.2) * smoothstep(r.half * 0.5, r.half + 8, r.dist));
  }

  for (const a of plan().airports) {
    if (Math.abs(x - a.at[0]) > 4_000 || Math.abs(z - a.at[1]) > 4_000) continue;
    const d = outside(a, x, z);
    if (d < 300) h = a.level + (h - a.level) * smoothstep(0, 300, d);
  }
  return h;
}

/** Height of the lake or river surface here, or NaN where there can be none. */
export function waterAt(x: number, z: number, rivers: NearRiver[] = riversNear(x, z)): number {
  warp(x, z, w);
  const lake = lakeAt(w[0], w[1]);
  if (!Number.isNaN(lake)) return lake;
  let level = NaN;
  for (const r of rivers) {
    if (r.dist < r.half + 12 && !(level > r.level)) level = r.level;
  }
  return level;
}

/** Whatever is on top: ground, lake, river or sea. */
export function surfaceAt(x: number, z: number): number {
  const ground = heightAt(x, z);
  const water = waterAt(x, z);
  return Math.max(SEA_LEVEL, ground, Number.isNaN(water) ? ground : water);
}

export interface Lot {
  city: City;
  /** 1 at the city centre, falling to 0 at its edge. Above 0.66 is downtown. */
  core: number;
}
const lots = new Map<number, Lot | null>();

/** The city lot at these lot indices, or null where there is no level, dry ground for one. */
export function lotAt(gx: number, gz: number): Lot | null {
  const cx = (gx + 0.5) * LOT;
  const cz = (gz + 0.5) * LOT;
  const near = cityNear(cx, cz);
  // 90 m is just over a lot's half-diagonal: the whole lot must be inside the city.
  if (!near || near.dist > near.city.radius - 90) return null;
  const key = gx * 10_000 + gz;
  let lot = lots.get(key);
  if (lot !== undefined) return lot;
  const { city, dist } = near;
  let level = true;
  for (let j = 0; j <= 2 && level; j++) {
    for (let i = 0; i <= 2 && level; i++) {
      level = Math.abs(heightAt((gx + i / 2) * LOT, (gz + j / 2) * LOT) - city.level) < 1e-6;
    }
  }
  const DOWNTOWN = 1_300;
  const core = dist < DOWNTOWN ? 1 - (dist / DOWNTOWN) * 0.34 : 0.66 * (1 - (dist - DOWNTOWN) / (city.radius - DOWNTOWN));
  lot = level ? { city, core } : null;
  lots.set(key, lot);
  return lot;
}

/** True where streets fully cover the ground, so the terrain there can be tucked out of sight. */
export function isPaved(x: number, z: number): boolean {
  for (const dz of [-1, 1]) {
    for (const dx of [-1, 1]) {
      if (!lotAt(Math.floor((x + dx) / LOT), Math.floor((z + dz) / LOT))) return false;
    }
  }
  return true;
}

type Rgb = [number, number, number];

// Linear colours, as three.js expects for vertex colours.
const BED: Rgb = [0.1, 0.13, 0.11];
const SAND: Rgb = [0.52, 0.42, 0.26];
const GRASS: Rgb = [0.1, 0.18, 0.045];
const DRY: Rgb = [0.27, 0.23, 0.09];
const FOREST: Rgb = [0.035, 0.085, 0.028];
const ROCK: Rgb = [0.17, 0.155, 0.14];
const SNOW: Rgb = [0.62, 0.66, 0.72];
const RIVER: Rgb = [0.03, 0.09, 0.13];

function blend(out: Rgb, c: Rgb, t: number): void {
  out[0] += (c[0] - out[0]) * t;
  out[1] += (c[1] - out[1]) * t;
  out[2] += (c[2] - out[2]) * t;
}

/**
 * Ground colour (linear RGB). `up` is the Y part of the surface normal: 1 flat, 0 vertical.
 * `spacing` is the distance between samples, for painting rivers too narrow to be modelled.
 */
export function colorAt(x: number, z: number, h: number, up: number, water: number, rivers: NearRiver[], spacing: number, out: Rgb): void {
  const patch = noise(x / 37, z / 37, SEED + 20);
  const wet = fbm(x, z, 9_000, 3, SEED + 21) + patch * 0.06;

  out[0] = GRASS[0];
  out[1] = GRASS[1];
  out[2] = GRASS[2];
  blend(out, DRY, smoothstep(0.05, -0.3, wet));
  blend(out, FOREST, smoothstep(0.02, 0.22, wet + smoothstep(150, 600, h) * 0.15) * smoothstep(1_700, 1_300, h + patch * 80));
  blend(out, ROCK, smoothstep(1_500, 2_000, h + patch * 120));
  blend(out, ROCK, smoothstep(0.86, 0.72, up));
  blend(out, SNOW, smoothstep(1_900, 2_300, h + patch * 90) * smoothstep(0.55, 0.78, up));
  blend(out, SAND, smoothstep(3.2, 1.8, h + patch * 0.6));
  const surface = Number.isNaN(water) ? 0 : water;
  if (surface > 0) blend(out, SAND, smoothstep(surface + 1.1, surface + 0.5, h) * 0.6);
  blend(out, BED, smoothstep(surface - 0.3, surface - 3, h));

  const shade = 1 + noise(x / 11, z / 11, SEED + 22) * 0.14 + patch * 0.08;
  out[0] *= shade;
  out[1] *= shade;
  out[2] *= shade;

  if (spacing > 8 && h > 0) {
    for (const r of rivers) if (r.dist < Math.max(r.half, spacing * 0.6)) blend(out, RIVER, Math.min(0.95, (r.half * 2) / spacing));
  }
}
