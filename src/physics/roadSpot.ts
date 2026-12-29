import type { Road } from '../map/types.ts';
import { cityNear } from '../world/land.ts';
import { along, type Line, lines, linesNear } from '../world/lines.ts';
import { SECTIONS } from '../world/roadTypes.ts';
import { isPaved, LOT, surfaceAt } from '../world/terrain.ts';

/** A place to put a car. `heading` turns +Z towards the way it faces. */
export interface Spot { x: number; y: number; z: number; heading: number; /** Which way the tank behind a truck faces, if not the same. */ trailer?: number }

const REACH = 1_500;

/** Middle of the outer lane on one side; traffic keeps right, so the side decides the direction. */
function laneSpot(line: Line, s: number, side: number): Spot {
  const p = along(line, s);
  const section = SECTIONS[line.kind as keyof typeof SECTIONS];
  const oneWay = line.kind === 'ramp';
  const way = oneWay ? 1 : side;
  const off = oneWay ? 0 : side * (section.median / 2 + (section.lanes - 0.5) * section.lane);
  return { x: p.x - p.tz * off, y: p.y, z: p.z + p.tx * off, heading: Math.atan2(p.tx * way, p.tz * way) };
}

/** The nearest lane to a point, on a planned road or an ordinary city street, or open ground if none is close. */
export function roadSpot(x: number, y: number, z: number): Spot {
  let best: Line | null = null;
  let at = 0;
  let score = REACH;
  for (const line of lines) {
    if (line.group === 'rail') continue;
    for (let i = 0; i < line.x.length; i++) {
      // Height counts too, so that a road overhead or in a tunnel below is not picked by mistake.
      const d = Math.hypot(line.x[i] - x, line.z[i] - z) + Math.abs(line.y[i] - y);
      if (d < score) [best, at, score] = [line, i, d];
    }
  }

  if (isPaved(x, z)) {
    const gx = Math.round(x / LOT) * LOT;
    const gz = Math.round(z / LOT) * LOT;
    const [dx, dz] = [x - gx, z - gz];
    const alongZ = Math.abs(dx) < Math.abs(dz);
    // Planned main streets lie on the same grid and have wider lanes.
    if (Math.min(Math.abs(dx), Math.abs(dz)) < score - 15) {
      const level = cityNear(x, z)!.city.level;
      const side = (alongZ ? dx : dz) < 0 ? -1 : 1;
      // Keep clear of the crossing itself.
      const away = (v: number) => (Math.abs(v) < 20 ? 20 * (v < 0 ? -1 : 1) : v);
      return alongZ
        ? { x: gx + side * 3.2, y: level, z: gz + away(dz), heading: side > 0 ? Math.PI : 0 }
        : { x: gx + away(dx), y: level, z: gz + side * 3.2, heading: side > 0 ? Math.PI / 2 : -Math.PI / 2 };
    }
  }
  if (!best) return { x, y: surfaceAt(x, z), z, heading: 0 };
  const [tx, tz] = [best.tx[at], best.tz[at]];
  const ahead = (x - best.x[at]) * tx + (z - best.z[at]) * tz;
  const right = (x - best.x[at]) * -tz + (z - best.z[at]) * tx;
  const end = best.s[best.s.length - 1];
  const s = Math.min(end - Math.min(30, end / 2), Math.max(Math.min(30, end / 2), best.s[at] + Math.min(25, Math.max(-25, ahead))));
  return laneSpot(best, s, right < 0 ? -1 : 1);
}

/** Name and speed limit of the planned road under a point, or null off the road. */
export function roadUnder(roads: Map<string, Road>, x: number, y: number, z: number): { ref: string; kmh: number } | null {
  for (const l of linesNear(x, z, false)) {
    const road = roads.get(l.line.id);
    if (!road || l.dist > l.line.half || Math.abs(l.y - y) > 3) continue;
    const s = l.line.s[l.i];
    const zone = road.speedZones.find((q) => s >= q.fromM && s <= q.toM);
    return { ref: road.ref, kmh: zone?.kmh ?? road.speedKmh };
  }
  return null;
}
