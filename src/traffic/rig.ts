import type { Pose } from './network.ts';

/** Measurements of the tanker truck, in metres. Both halves face +Z; the front one is measured from the middle between its axles, the trailer from its coupling. */
export const RIG = {
  nose: 3.4,
  /** How far behind the middle of the front half the trailer is coupled, and how far behind that its axles are. */
  coupling: 2.75,
  wheelbase: 8.5,
  /** From the coupling to the back bumper, and to the front of the tank. */
  back: 10.3,
  front: 1.2,
  half: 1.25,
  height: 3.5,
  wheel: 0.52,
  steerAxle: 2.3,
  driveAxles: [-2.1, -3.4],
  trailerAxles: [-7.85, -9.15],
} as const;
/** Everything behind the middle of the front half. */
export const RIG_TAIL = RIG.coupling + RIG.back;
export const RIG_PAINTS = 6;

/** The trailer of a tanker truck in traffic. Its wheels follow where the front half has been. */
export interface Rig extends Pose { paint: number; slope: number; trail: { x: number; y: number; z: number }[] }

const STEP = 0.5;

/** `behind` gives places further back along the road, by distance. */
export function makeRig(paint: number, at: Pose, behind: (d: number) => Pose): Rig {
  const trail = [];
  for (let d = RIG.coupling + RIG.wheelbase + 1; d >= STEP; d -= STEP) {
    const { x, y, z } = behind(d);
    trail.push({ x, y, z });
  }
  const rig: Rig = { ...at, paint, slope: 0, trail };
  dragRig(rig, at, 0);
  return rig;
}

/** Pulls a trailer by its coupling, which has moved to `to`: its axles only roll the way they point. For trucks seen on other players' screens. */
export function tow(rig: Omit<Rig, 'paint' | 'trail'>, to: { x: number; y: number; z: number }, slope: number): void {
  const along = (to.x - rig.x) * rig.tx + (to.z - rig.z) * rig.tz;
  const [ax, az] = [rig.x - rig.tx * (RIG.wheelbase - along), rig.z - rig.tz * (RIG.wheelbase - along)];
  const long = Math.hypot(to.x - ax, to.z - az) || 1;
  Object.assign(rig, { ...to, tx: (to.x - ax) / long, tz: (to.z - az) / long, slope });
}

/** Moves the trailer after the front half, which is at `at`, nose up by `slope`. */
export function dragRig(rig: Rig, at: Pose, slope: number): void {
  const { trail } = rig;
  const last = trail[trail.length - 1];
  if (Math.hypot(at.x - last.x, at.z - last.z) >= STEP) trail.push({ x: at.x, y: at.y, z: at.z });
  // Back along the trail as far as the trailer's axles.
  let left = RIG.coupling + RIG.wheelbase;
  let from: { x: number; y: number; z: number } = at;
  let i = trail.length - 1;
  for (; i >= 0; i--) {
    const d = Math.hypot(from.x - trail[i].x, from.z - trail[i].z);
    if (d >= left) break;
    left -= d;
    from = trail[i];
  }
  const to = trail[Math.max(0, i)];
  const d = Math.hypot(from.x - to.x, from.z - to.z) || 1;
  const t = Math.min(1, left / d);
  const axle = { x: from.x + (to.x - from.x) * t, y: from.y + (to.y - from.y) * t, z: from.z + (to.z - from.z) * t };
  if (i > 2) trail.splice(0, i - 2);
  rig.x = at.x - at.tx * RIG.coupling;
  rig.y = at.y - slope * RIG.coupling;
  rig.z = at.z - at.tz * RIG.coupling;
  const [dx, dz] = [rig.x - axle.x, rig.z - axle.z];
  const long = Math.hypot(dx, dz) || 1;
  rig.tx = dx / long;
  rig.tz = dz / long;
  rig.slope = (rig.y - axle.y) / long;
}
