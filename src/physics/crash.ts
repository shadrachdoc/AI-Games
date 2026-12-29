import RAPIER from '@dimforge/rapier3d-compat';
import { CARS } from '../cars/models.ts';
import type { Damage, Motion } from '../cars/damage.ts';
import type { Turn } from './Car.ts';
import type { Physics, Point } from './Physics.ts';

/** Broken-off parts bounce off the ground and buildings, not off cars, and cars drive over them. */
export const CAR_GROUP = 0x0004_ffff;
export const PART_GROUP = 0x0002_0001;
/** For looking and walking: everything but broken-off parts. */
export const NO_PARTS = 0xffff_fffd;

/** Something hit a car, or rubs along it. */
export interface Crash {
  /** Where, on the map, and which way the car was pushed. */
  at: Point;
  push: Point;
  /** Change of speed in m/s; when rubbing, the speed along the obstacle. */
  force: number;
  rubbing: boolean;
  car: { model: number; paint: number; damage: Damage };
  /** The spot on the road under the car, its turn and its speed. */
  floor: Point;
  turn: Turn;
  speed: Point;
  /** Parts that came off. */
  lost: number[];
  /** Whether it is the car of the player here. */
  mine: boolean;
}

/** Height at which the roof block of a car starts. */
export const waistOf = (model: number): number => CARS[model].waist ?? CARS[model].max[1] * 0.713;
/** The bodywork of a car between two heights, with its corners as round as they are: a plain box would hit things the car does not touch. */
export function hull(model: number, y0: number, y1: number): RAPIER.ColliderDesc {
  const points = CARS[model].plan.flatMap(([z, w]) => [w, -w].flatMap((x) => [x, y0, z, x, y1, z]));
  return RAPIER.ColliderDesc.convexHull(Float32Array.from(points))!;
}

export const rotate = (q: Turn, v: Point): Point => {
  const [tx, ty, tz] = [2 * (q.y * v.z - q.z * v.y), 2 * (q.z * v.x - q.x * v.z), 2 * (q.x * v.y - q.y * v.x)];
  return { x: v.x + q.w * tx + q.y * tz - q.z * ty, y: v.y + q.w * ty + q.z * tx - q.x * tz, z: v.z + q.w * tz + q.x * ty - q.y * tx };
};
export const unrotate = (q: Turn, v: Point): Point => rotate({ x: -q.x, y: -q.y, z: -q.z, w: q.w }, v);
export const plus = (a: Point, b: Point): Point => ({ x: a.x + b.x, y: a.y + b.y, z: a.z + b.z });

/** Speed lost in one step that cannot come from engine, brakes or gravity. */
const FELT = 0.9;
const RUB = 3;

/** Notices when one car hits something, by how suddenly its speed changes while it touches something. */
export class Feeler {
  private readonly physics: Physics;
  private readonly body: RAPIER.RigidBody;
  /** From the middle of the body down to the road. */
  private readonly lift: number;
  private readonly mine: boolean;
  /** Whether the car keeps its wheels whatever happens, because somebody drives it. */
  private readonly keeps: boolean;
  /** What the doors feel. */
  motion: Motion = { ahead: 0, left: 0, speed: 0 };
  private last: Point | null = null;
  private quiet = 0;

  constructor(physics: Physics, body: RAPIER.RigidBody, lift: number, mine: boolean, keeps = mine) {
    this.keeps = keeps;
    this.physics = physics;
    this.body = body;
    this.lift = lift;
    this.mine = mine;
  }

  /** The speed was set by hand, not by a crash. */
  forget(): void {
    this.last = null;
    this.motion = { ahead: 0, left: 0, speed: 0 };
  }

  /** The place where the car touches something, on the map; the middle if there are several places. */
  private touching(floor: Point, turn: Turn, low: number): Point | null {
    let count = 0;
    const sum = { x: 0, y: 0, z: 0 };
    const { world } = this.physics;
    for (let i = 0; i < this.body.numColliders(); i++) {
      const mine = this.body.collider(i);
      world.contactPairsWith(mine, (other) => {
        world.contactPair(mine, other, (m) => {
          for (let k = 0; k < m.numSolverContacts(); k++) {
            const p = m.solverContactPoint(k);
            if (!p || m.solverContactDist(k) > 0.05) continue;
            const at = this.physics.global(p);
            const own = unrotate(turn, { x: at.x - floor.x, y: at.y - floor.y, z: at.z - floor.z });
            if (own.y < low) continue;
            count++;
            sum.x += at.x;
            sum.y += at.y;
            sum.z += at.z;
          }
        });
      });
    }
    return count ? { x: sum.x / count, y: sum.y / count, z: sum.z / count } : null;
  }

  /** After every step. */
  tick(car: Crash['car'], now: Point, turn: Turn, dt: number): void {
    const v = this.body.linvel();
    const speed = { x: v.x, y: v.y, z: v.z };
    const { last } = this;
    this.last = speed;
    this.quiet -= dt;
    if (!last) return;
    const push = { x: speed.x - last.x, y: speed.y - last.y, z: speed.z - last.z };
    const force = Math.hypot(push.x, push.y, push.z);
    const own = unrotate(turn, push);
    this.motion = { ahead: own.z / dt, left: own.x / dt, speed: unrotate(turn, speed).z };
    const pace = Math.hypot(speed.x, speed.z);
    if (force < FELT && pace < RUB) return;
    const floor = plus(now, rotate(turn, { x: 0, y: -this.lift, z: 0 }));
    if (force >= FELT) {
      let at = this.touching(floor, turn, -1);
      if (!at) {
        // Too quick for a contact to be left over: the side that was pushed in. A jump or a kerb is felt through the wheels and does no harm.
        if (force < 2.5 || Math.abs(push.y) > force * 0.7) return;
        const { min, max } = CARS[car.model];
        const far = Math.max(Math.abs(own.x) / max[0], Math.abs(own.z) / max[2], 1e-6);
        at = plus(floor, rotate(turn, { x: -own.x / far, y: max[1] * 0.45, z: Math.max(min[2], -own.z / far) }));
      }
      this.strike(car, floor, turn, at, push, speed);
    } else if (this.quiet <= 0) {
      // Its own floor may slide on the road; doors and roof may not.
      const at = this.touching(floor, turn, 0.36);
      if (!at) return;
      this.quiet = 0.05;
      car.damage.scrape(car.model, unrotate(turn, { x: at.x - floor.x, y: at.y - floor.y, z: at.z - floor.z }), pace, 0.05);
      for (const tell of this.physics.onCrash) tell({ at, push: { x: 0, y: 0, z: 0 }, force: pace, rubbing: true, car, floor, turn, speed, lost: [], mine: this.mine });
    }
  }

  /** A blow of `push` m/s at a place on the map. */
  strike(car: Crash['car'], floor: Point, turn: Turn, at: Point, push: Point, speed: Point): void {
    const own = unrotate(turn, { x: at.x - floor.x, y: at.y - floor.y, z: at.z - floor.z });
    const lost = car.damage.hit(car.model, own, unrotate(turn, push), !this.keeps);
    for (const tell of this.physics.onCrash) tell({ at, push, force: Math.hypot(push.x, push.y, push.z), rubbing: false, car, floor, turn, speed, lost, mine: this.mine });
  }

  /** The pressure wave of an explosion at `from`. */
  blown(car: Crash['car'], now: Point, turn: Turn, from: Point, power: number): void {
    const v = this.body.linvel();
    const speed = { x: v.x, y: v.y, z: v.z };
    this.forget();
    const floor = plus(now, rotate(turn, { x: 0, y: -this.lift, z: 0 }));
    const own = unrotate(turn, { x: from.x - now.x, y: 0, z: from.z - now.z });
    const lost = car.damage.blast(own.x, own.z, power).filter((p) => !this.keeps || p < 7);
    if (this.keeps) car.damage.lost &= 0x7f;
    const push = { x: now.x - from.x, y: 2, z: now.z - from.z };
    for (const tell of this.physics.onCrash) tell({ at: plus(now, { x: 0, y: 0.3, z: 0 }), push, force: power * 14, rubbing: false, car, floor, turn, speed, lost, mine: this.mine });
  }
}
