import { SEED } from '../config.ts';
import type { Airport, City, P2 } from '../map/types.ts';
import { fbm, ridged, smoothstep } from './noise.ts';
import { calmAt, lakeAt, type NearRiver, plan, plannedHeight, RIVER_REACH, riversNear, warp } from './plan.ts';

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

export function cityNear(x: number, z: number): { city: City; dist: number } | null {
  for (const city of plan().cities) {
    const dx = x - city.at[0];
    const dz = z - city.at[1];
    const d2 = dx * dx + dz * dz;
    if (d2 < (city.radius * 1.25) ** 2) return { city, dist: Math.sqrt(d2) };
  }
  return null;
}

/**
 * Height of the land before roads and railways are cut into it. A pure function of position, the map plan and SEED: nothing about
 * load order, player path, detail level or worker can affect it.
 */
export function landAt(x: number, z: number, rivers: NearRiver[] = riversNear(x, z)): number {
  warp(x, z, w);
  const lake = lakeAt(w[0], w[1]);
  const base = plannedHeight(w[0], w[1]);
  const calm = calmAt(w[0], w[1]);
  let h = base;
  const near = cityNear(x, z);
  // City ground is dead level, so its bumps need not be worked out at all.
  const level = near !== null && near.dist <= near.city.radius;
  if (!level) {
    if (base > 1 && calm > 0) {
      const inland = smoothstep(4, 60, base) * calm;
      h += inland * fbm(x, z, 900, 4, SEED + 40) * 14;
      const high = smoothstep(350, 1_300, base) * calm;
      if (high > 0) h += high * (ridged(x, z, 1_900, 6, SEED + 41) - 0.42) * 330;
    }
    h += fbm(x, z, 110, 3, SEED + 42) * 1.6 * smoothstep(1.5, 12, Math.abs(base)) * calm;
  }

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
