import { type Spot, roadSpot } from '../physics/roadSpot.ts';
import { surfaceAt } from '../world/terrain.ts';

interface Flat { x: number; z: number }

/** A place on the road close to somebody, with nobody else's car on it. Null when there is no road about. */
export function spotNear(at: Flat & { y: number }, taken: Flat[]): Spot | null {
  const y = Math.min(at.y, surfaceAt(at.x, at.z) + 40);
  for (const far of [16, 26, 38, 55, 80, 120]) {
    for (let k = 0; k < 8; k++) {
      const a = (k * Math.PI) / 4 + 0.3;
      const s = roadSpot(at.x + Math.cos(a) * far, y, at.z + Math.sin(a) * far);
      if (Math.hypot(s.x - at.x, s.z - at.z) < 200 && taken.every((t) => Math.hypot(s.x - t.x, s.z - t.z) > 9)) return s;
    }
  }
  return null;
}
