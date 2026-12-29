import { SEA_LEVEL, SEED } from '../config.ts';
import type { City } from '../map/types.ts';
import { cityNear, landAt, waterAt } from './land.ts';
import { BRIDGE, linesNear, padsNear, TUNNEL } from './lines.ts';
import { fbm, noise, smoothstep } from './noise.ts';
import { type NearRiver, riversNear } from './plan.ts';

/** Streets are centred on multiples of this, two lots to each side of a 250 m block. */
export const LOT = 125;

/** Ground sits this far under a road surface, so the two never flicker through each other. */
const ROAD_BED = 0.25;

/**
 * Ground height in metres, with cuttings and embankments for roads and railways. `spacing` is
 * the distance between samples: coarse terrain gets wider road beds, so roads stay on top.
 */
export function heightAt(x: number, z: number, rivers: NearRiver[] = riversNear(x, z), spacing = 0): number {
  const land = landAt(x, z, rivers);
  if (spacing > 130) return land;
  const lines = linesNear(x, z, spacing > 16);
  const pads = spacing > 16 ? [] : padsNear(x, z);
  if (lines.length === 0 && pads.length === 0) return land;
  let h = land;
  const slack = spacing > 4 ? spacing : 0;
  const sink = ROAD_BED + slack * 0.03;
  const most = slack > 16 ? 200 : 75;
  // Highest first, so where one passes over another the lower one gets the final say.
  for (const l of lines.sort((a, b) => b.y - a.y || a.line.index - b.line.index)) {
    if (l.fill <= 0) continue;
    const edge = l.line.half + 1.5 + slack;
    const slope = Math.min(most, 8 + Math.abs(h - l.y) * 1.6 + slack * 0.5);
    h += (l.y - sink - h) * l.fill * (1 - smoothstep(edge, edge + slope, l.dist));
  }
  for (const p of pads) {
    const slope = Math.min(most, 8 + Math.abs(h - p.pad.y) * 1.6);
    h += (p.pad.y - sink - h) * (1 - smoothstep(p.pad.r + 1.5, p.pad.r + 1.5 + slope, p.dist));
  }
  // Nothing may poke up through a road or bridge deck, and nothing may dam a river.
  for (const l of lines) {
    if (l.kind !== TUNNEL && l.dist < l.line.half + 1.5 + slack) h = Math.min(h, l.y - (l.kind === BRIDGE ? 2 : sink));
  }
  for (const r of rivers) if (r.dist < r.half + 8) h = Math.min(h, land);
  return h;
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
      level = Math.abs(landAt((gx + i / 2) * LOT, (gz + j / 2) * LOT) - city.level) < 1e-6;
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
const GRASS: Rgb = [0.185, 0.235, 0.036];
const DRY: Rgb = [0.27, 0.23, 0.09];
const FOREST: Rgb = [0.075, 0.125, 0.026];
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
  const top = Number.isNaN(water) ? 0 : water;
  if (h < top - 14) {
    // Deep under water nothing shows through.
    [out[0], out[1], out[2]] = BED;
    return;
  }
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
