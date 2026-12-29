import RAPIER from '@dimforge/rapier3d-compat';
import type { Car, Turn } from '../physics/Car.ts';
import { type Crash, plus, rotate } from '../physics/crash.ts';
import type { HalfPose } from '../net/protocol.ts';
import type { Physics, Point } from '../physics/Physics.ts';
import { TANKER } from './models.ts';
import { rigShape } from '../physics/Trailer.ts';
import { RIG } from '../traffic/rig.ts';
import type { Obstacle, Traffic, TrafficCar } from '../traffic/Traffic.ts';
import { apart, forward, outlines, type StreetCars, strikes, turnOf } from './StreetCars.ts';

/** One burnt half of a tanker truck. */
export interface Wreck { half: 'front' | 'trailer'; body: RAPIER.RigidBody; before: Point; now: Point; turnBefore: Turn; turnNow: Turn }

const SOLID = 60;
/** Anything that hits a tanker faster than this, in m/s, sets it off. */
export const SETS_OFF = 3.5;
/** How far the pressure wave throws things, and how near another tanker goes up as well. */
export const BLAST = 48;
const CHAIN = 38;
const WRECKS_MOST = 6;
const WRECK_RANGE = 350;

/** The driver's own truck takes a harder blow than others do, or no drive would last. */
const OWN = 6;

const middle = (RIG.front - RIG.back) / 2;

/** Tanker trucks as solid things that blow up when something crashes into them. */
export class Tankers {
  readonly wrecks: Wreck[] = [];
  /** Trucks somebody has left standing. */
  readonly standing: TrafficCar[] = [];
  /** Told about every explosion: where on the road, and how the trailer lay. */
  readonly onBlast: ((at: Point, tx: number, tz: number) => void)[] = [];
  /** Told about the ones that went off here, not those heard about from other players. */
  /** Told just before the truck the player drives goes up: the driver has to get out of it. */
  readonly onOwn: ((at: HalfPose) => void)[] = [];
  private ownDue = false;
  readonly onExplode: ((front: HalfPose, rig: HalfPose) => void)[] = [];
  private readonly physics: Physics;
  private readonly traffic: Traffic;
  private readonly street: StreetCars;
  private readonly solid = new Map<TrafficCar, [RAPIER.RigidBody, RAPIER.RigidBody]>();
  /** Tankers about to be set off by another one, with the seconds left. */
  private readonly fuses = new Map<TrafficCar, number>();

  constructor(physics: Physics, traffic: Traffic, street: StreetCars) {
    this.physics = physics;
    this.traffic = traffic;
    this.street = street;
    physics.beforeTick.push(() => this.tick());
    physics.afterTick.push(() => this.afterTick());
    physics.onCrash.push((c) => this.own(c));
    // Never in the middle of a step, for the truck is gone after it.
    physics.ticked.push(() => { if (this.ownDue) this.explodeOwn(); });
  }

  private tick(): void {
    const { physics } = this;
    const at = physics.focus;
    const close = (p: Point) => Math.hypot(p.x - at.x, p.z - at.z) < SOLID && Math.abs(p.y - at.y) < 40;
    const wanted = new Set([...this.traffic.cars, ...this.standing].filter((c) => c.rig && (close(c) || close(c.rig))));
    for (const [car, bodies] of this.solid) {
      if (wanted.has(car)) continue;
      for (const b of bodies) physics.world.removeRigidBody(b);
      this.solid.delete(car);
    }
    for (const car of wanted) {
      const halves = [car, car.rig!] as const;
      const old = this.solid.get(car);
      const bodies = old ?? (halves.map((_, i) => {
        const body = physics.world.createRigidBody(RAPIER.RigidBodyDesc.kinematicPositionBased());
        rigShape(physics.world, body, i ? 'trailer' : 'front');
        return body;
      }) as [RAPIER.RigidBody, RAPIER.RigidBody]);
      if (!old) this.solid.set(car, bodies);
      halves.forEach((h, i) => {
        const [p, turn] = [physics.local(h), leaning(h.tx, h.tz, h.slope)];
        if (!old) {
          bodies[i].setTranslation(p, false);
          bodies[i].setRotation(turn, false);
        }
        physics.glide(bodies[i], p, turn);
      });
    }
    const hitters = wanted.size ? this.street.hitters() : [];
    for (const car of wanted) if (hitters.some((h) => outlines(car).some((o) => strikes(h, o, SETS_OFF)))) this.explode(car);
    for (const [car, left] of this.fuses) {
      if (left > 1 / 60) this.fuses.set(car, left - 1 / 60);
      else if (this.traffic.cars.includes(car) || this.standing.includes(car)) this.explode(car);
      else this.fuses.delete(car);
    }
    for (const w of [...this.wrecks]) {
      const ground = physics.solidAt(w.now.x, w.now.z);
      if (w.body.isEnabled() !== ground) w.body.setEnabled(ground);
      if (Math.hypot(w.now.x - at.x, w.now.z - at.z) > WRECK_RANGE) this.drop(w);
    }
    for (const c of [...this.standing]) if (Math.hypot(c.x - at.x, c.z - at.z) > WRECK_RANGE) this.forget(c);
  }

  private drop(w: Wreck): void {
    this.physics.world.removeRigidBody(w.body);
    this.wrecks.splice(this.wrecks.indexOf(w), 1);
  }

  /** Takes a truck off the road. */
  forget(car: TrafficCar): void {
    for (const b of this.solid.get(car) ?? []) this.physics.world.removeRigidBody(b);
    this.solid.delete(car);
    if (this.standing.includes(car)) this.standing.splice(this.standing.indexOf(car), 1);
    this.traffic.remove(car);
  }

  /** The player gets out of a truck for good: it stays where it is. */
  leave(car: Car): void {
    const { front, rig } = halves(car);
    const { paint } = car;
    // Nothing that has to do with driving along a road is ever asked of it.
    this.standing.push({ ...front, model: 0, paint: 0, v: 0, braking: false, spin: 0, steer: car.wheels[0].steer, rig: { ...rig, paint, trail: [] }, clearing: [], route: [] } as unknown as TrafficCar);
    if (this.standing.length > 4) this.forget(this.standing[0]);
  }

  /** The nearest standing truck within reach, like StreetCars.nearest(). */
  nearest(at: Point, reach: number): { car: TrafficCar; d: number } | null {
    return this.standing.map((car) => ({ car, d: Math.min(...outlines(car).map((o) => apart(o, at))) })).filter(({ d }) => d < reach).sort((a, b) => a.d - b.d)[0] ?? null;
  }

  /** The truck the player drives has hit something, or another explosion got to it. */
  private own({ car, mine, rubbing, push, force }: Crash): void {
    const truck = this.physics.car;
    if (!mine || rubbing || truck?.model !== TANKER || car.damage !== truck.damage || force < OWN * 0.8 || Math.hypot(push.x, push.z) < OWN) return;
    this.ownDue = true;
  }

  private explodeOwn(): void {
    this.ownDue = false;
    const truck = this.physics.car;
    if (truck?.model !== TANKER) return;
    const { front, rig } = halves(truck);
    for (const tell of this.onOwn) tell(front);
    this.burst(front, rig);
    for (const tell of this.onExplode) tell(front, rig);
  }

  /** Blows a tanker up, with everything that follows. */
  explode(car: TrafficCar): void {
    this.fuses.delete(car);
    this.forget(car);
    const pose = ({ x, y, z, tx, tz, slope }: HalfPose): HalfPose => ({ x, y, z, tx, tz, slope });
    const [front, rig] = [pose(car), pose(car.rig!)];
    this.burst(front, rig);
    for (const tell of this.onExplode) tell(front, rig);
  }

  /** The explosion itself, of a tanker here or on another player's screen. */
  burst(car: HalfPose, rig: HalfPose): void {
    const { physics } = this;
    const at = { x: rig.x + rig.tx * middle, y: rig.y - rig.slope * -middle, z: rig.z + rig.tz * middle };
    // Everything else first, so that the wreck itself is not thrown twice.
    this.street.blast(at, BLAST);
    physics.blast(at, BLAST);
    for (const w of this.wrecks) if (Math.hypot(w.now.x - at.x, w.now.z - at.z) < 25) w.body.applyImpulse({ x: 0, y: 20_000, z: 0 }, true);
    this.wreck('front', car, car.slope, { x: car.tx * 7, y: 5.5, z: car.tz * 7 }, { x: -1.1, y: 0.5, z: 0.4 });
    this.wreck('trailer', rig, rig.slope, { x: -rig.tz * 1.5, y: 8, z: rig.tx * 1.5 }, { x: 0.35, y: -0.45, z: 0.5 });
    for (const other of [...this.traffic.cars, ...this.standing]) {
      if (!other.rig || this.fuses.has(other)) continue;
      const d = Math.min(...outlines(other).map((o) => Math.hypot(o.x - at.x, o.z - at.z)));
      if (d < CHAIN) this.fuses.set(other, 0.35 + d * 0.02);
    }
    for (const tell of this.onBlast) tell(at, rig.tx, rig.tz);
  }

  private wreck(half: Wreck['half'], p: Point & { tx: number; tz: number }, slope: number, speed: Point, spin: Point): void {
    if (!this.physics.solidAt(p.x, p.z)) return;
    while (this.wrecks.length >= WRECKS_MOST) this.drop(this.wrecks[0]);
    const mid = half === 'front' ? -0.3 : middle;
    const body = this.physics.world.createRigidBody(RAPIER.RigidBodyDesc.dynamic().setCcdEnabled(true).setAngularDamping(0.7).setLinearDamping(0.1)
      .setAdditionalMassProperties(half === 'front' ? 6_000 : 5_000, { x: 0, y: 1.1, z: mid }, half === 'front' ? { x: 26_000, y: 27_000, z: 6_000 } : { x: 60_000, y: 61_000, z: 8_000 }, { x: 0, y: 0, z: 0, w: 1 }));
    rigShape(this.physics.world, body, half);
    const now = { x: p.x, y: p.y + 0.15, z: p.z };
    const turn = leaning(p.tx, p.tz, slope);
    body.setTranslation(this.physics.local(now), true);
    body.setRotation(turn, true);
    body.setLinvel(speed, true);
    body.setAngvel(spin, true);
    this.wrecks.push({ half, body, before: now, now, turnBefore: turn, turnNow: turn });
  }

  private afterTick(): void {
    for (const w of this.wrecks) {
      const q = w.body.rotation();
      w.before = w.now;
      w.turnBefore = w.turnNow;
      w.now = this.physics.global(w.body.translation());
      w.turnNow = { x: q.x, y: q.y, z: q.z, w: q.w };
    }
  }

  /** Wreckage that traffic has to stop for. */
  obstacles(): Obstacle[] {
    const standing = this.standing.flatMap((c) => [[c, 2], [c, -2], [c.rig!, -1], [c.rig!, -4], [c.rig!, -7], [c.rig!, -9.5]] as const)
      .map(([p, d]) => ({ x: p.x + p.tx * d, y: p.y, z: p.z + p.tz * d, vx: 0, vz: 0, radius: 1.3 }));
    return standing.concat(this.wrecks.flatMap(({ half, now, turnNow }) => {
      const [tx, tz] = forward(turnNow);
      return (half === 'front' ? [2, 0, -2.5] : [0, -3, -6, -9]).map((d) => ({ x: now.x + tx * d, y: now.y, z: now.z + tz * d, vx: 0, vz: 0, radius: 1.4 }));
    }));
  }
}

/** Facing (tx, tz), nose up by `slope`. */
export function leaning(tx: number, tz: number, slope: number): Turn {
  const a = turnOf(tx, tz);
  const half = -Math.atan(slope) / 2;
  const [s, c] = [Math.sin(half), Math.cos(half)];
  return { x: a.w * s, y: a.y * c, z: -a.y * s, w: a.w * c };
}

/** A place on the road and the way it lies, from the turn of a body. */
export function lying(p: Point, q: Turn): HalfPose {
  const f = rotate(q, { x: 0, y: 0, z: 1 });
  const flat = Math.hypot(f.x, f.z) || 1;
  return { x: p.x, y: p.y, z: p.z, tx: f.x / flat, tz: f.z / flat, slope: Math.max(-2, Math.min(2, f.y / flat)) };
}
/** Both halves of the truck somebody drives. */
export function halves(car: Pick<Car, 'now' | 'turnNow' | 'ride' | 'trailer'>): { front: HalfPose; rig: HalfPose } {
  const t = car.trailer!;
  return { front: lying(plus(car.now, rotate(car.turnNow, { x: 0, y: -car.ride, z: 0 })), car.turnNow), rig: lying(t.now, t.turnNow) };
}
