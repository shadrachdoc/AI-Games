import RAPIER from '@dimforge/rapier3d-compat';
import { BLOCK_SIZE } from '../config.ts';
import { type Car, RIDE_ABOVE, type Turn } from '../physics/Car.ts';
import type { Physics, Point } from '../physics/Physics.ts';
import type { Spot } from '../physics/roadSpot.ts';
import type { Obstacle, Traffic, TrafficCar } from '../traffic/Traffic.ts';
import { RIG } from '../traffic/rig.ts';
import type { TileData } from '../world/buildTile.ts';
import { CAR_GROUP, Feeler, hull, waistOf } from '../physics/crash.ts';
import { TICK } from '../physics/Physics.ts';
import { Damage } from './damage.ts';
import { CARS, pickCar } from './models.ts';

export interface Parked { key: string; model: number; paint: number; x: number; y: number; z: number; tx: number; tz: number }
/** A car nobody drives that has been knocked away or left behind; it moves by physics alone. */
export interface Loose { model: number; paint: number; damage: Damage; feeler: Feeler; body: RAPIER.RigidBody; before: Point; now: Point; turnBefore: Turn; turnNow: Turn }
interface Kind { model: number; paint: number; damage?: Damage }
type FindTile = (ix: number, iz: number) => Pick<TileData, 'cars'> | undefined;

/** Cars this close to the player are solid. */
const SOLID = 45;
const LOOSE_MOST = 18;
/** Cars thrown about by one explosion, the nearest first. */
const BLOWN = 10;
const LOOSE_RANGE = 350;
/** How near the side of a car has to be to get into it. */
const TAKE = 7;

export const turnOf = (tx: number, tz: number): Turn => {
  const h = Math.atan2(tx, tz) / 2;
  return { x: 0, y: Math.sin(h), z: 0, w: Math.cos(h) };
};
export const forward = (q: Turn): [number, number] => {
  const [x, z] = [2 * (q.x * q.z + q.w * q.y), 1 - 2 * (q.x * q.x + q.y * q.y)];
  const n = Math.hypot(x, z) || 1;
  return [x / n, z / n];
};

/** Spreads whole numbers evenly over 0..2^32; the quick hash used for the land leaves clumps. */
function scramble(n: number): number {
  let h = Math.trunc(n + 0x9e3779b9) | 0;
  h = Math.imul(h ^ (h >>> 16), 0x85ebca6b);
  h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35);
  h = Math.imul(h ^ (h >>> 16), 0x27d4eb2f);
  return (h ^ (h >>> 15)) >>> 0;
}

export interface Outline { x: number; y: number; z: number; tx: number; tz: number; half: number; wide: number; vx: number; vz: number; /** Real shape seen from above, measured from the middle; without it, a rectangle. */ plan?: [z: number, half: number][] }

/** Corners of an outline on the map, all the way round. */
function corners(o: Outline): [number, number][] {
  const plan: [number, number][] = o.plan ?? [[-o.half, o.wide], [o.half, o.wide]];
  const at = ([d, w]: [number, number], side: number): [number, number] => [o.x + o.tx * d + o.tz * w * side, o.z + o.tz * d - o.tx * w * side];
  return [...plan.map((p) => at(p, 1)), ...plan.map((p) => at(p, -1)).reverse()];
}

/** Depth to which two car outlines overlap on the ground; negative when apart. */
export function depth(a: Outline, b: Outline): number {
  const room = Math.hypot(a.half, a.wide) + Math.hypot(b.half, b.wide) - Math.hypot(b.x - a.x, b.z - a.z);
  if (room < -0.5) return room;
  const [p, q] = [corners(a), corners(b)];
  let least = Infinity;
  for (const c of [p, q]) {
    for (let i = 0; i < c.length; i++) {
      const [e, f] = [c[i], c[(i + 1) % c.length]];
      const long = Math.hypot(f[0] - e[0], f[1] - e[1]);
      if (long < 0.01) continue;
      const [nx, nz] = [(f[1] - e[1]) / long, (e[0] - f[0]) / long];
      const span = (list: [number, number][]) => list.reduce(([lo, hi], [x, z]) => { const d = x * nx + z * nz; return [Math.min(lo, d), Math.max(hi, d)]; }, [Infinity, -Infinity]);
      const [[a0, a1], [b0, b1]] = [span(p), span(q)];
      least = Math.min(least, a1 - b0, b1 - a0);
      if (least < -0.5) return least;
    }
  }
  return least;
}

export function outline(model: number, p: Point, tx: number, tz: number, vx: number, vz: number): Outline {
  const { plan } = CARS[model];
  const [back, front] = [plan[0][0], plan[plan.length - 1][0]];
  const mid = (back + front) / 2;
  return { x: p.x + tx * mid, y: p.y, z: p.z + tz * mid, tx, tz, half: (front - back) / 2, wide: Math.max(...plan.map((q) => q[1])), vx, vz, plan: plan.map(([d, w]) => [d - mid, w]) };
}

/** Metres from a person, whose eyes are at `at`, to the side of a car standing on the road. */
export function apart(o: Outline, at: Point): number {
  const [x, z] = [at.x - o.x, at.z - o.z];
  const [ahead, aside] = [Math.abs(x * o.tx + z * o.tz) - o.half, Math.abs(x * o.tz - z * o.tx) - o.wide];
  return Math.hypot(Math.max(0, ahead), Math.max(0, aside), Math.max(0, Math.abs(at.y - 1.6 - o.y) - 1.5));
}

/** Both halves of a tanker truck seen from above. */
export function outlines(car: Pick<TrafficCar, 'x' | 'y' | 'z' | 'tx' | 'tz' | 'v' | 'rig'>): Outline[] {
  const rig = car.rig!;
  const part = (p: Point & { tx: number; tz: number }, z0: number, z1: number): Outline => ({
    x: p.x + (p.tx * (z0 + z1)) / 2, y: p.y, z: p.z + (p.tz * (z0 + z1)) / 2, tx: p.tx, tz: p.tz, half: (z1 - z0) / 2, wide: RIG.half, vx: p.tx * car.v, vz: p.tz * car.v,
  });
  return [part(car, -4, RIG.nose), part(rig, -RIG.back, RIG.front)];
}

/** Whether one is about to run into the other, faster than `least` metres a second. */
export function strikes(h: Outline, o: Outline, least: number): boolean {
  if (Math.abs(h.y - o.y) > 2) return false;
  const [vx, vz] = [h.vx - o.vx, h.vz - o.vz];
  if (Math.hypot(vx, vz) < least) return false;
  const soon = 1 / 30;
  const next = { ...h, x: h.x + vx * soon, z: h.z + vz * soon };
  // Getting closer, not moving apart.
  return depth(next, o) > Math.max(-0.08, depth(h, o));
}

/** Gives a body standing on the road the outline of a car. */
export function carShape(world: RAPIER.World, body: RAPIER.RigidBody, model: number): void {
  const { max, hubs, cabin } = CARS[model];
  const box = (hx: number, y0: number, y1: number, z0: number, z1: number, grip: number) => world.createCollider(
    RAPIER.ColliderDesc.cuboid(hx, (y1 - y0) / 2, (z1 - z0) / 2).setTranslation(0, (y0 + y1) / 2, (z0 + z1) / 2).setDensity(0).setFriction(grip).setCollisionGroups(CAR_GROUP), body);
  const waist = waistOf(model);
  box(hubs[0][0], 0.02, 0.4, hubs[2][2] - 0.25, hubs[0][2] + 0.25, 0.75);
  world.createCollider(hull(model, 0.4, waist).setDensity(0).setFriction(0.3).setCollisionGroups(CAR_GROUP), body);
  box(cabin.half, waist, max[1] - 0.01, cabin.back, cabin.front, 0.3);
}

/** Parked cars, traffic and wrecks as things the player can walk round, crash into and drive away. */
export class StreetCars {
  readonly loose: Loose[] = [];
  /** Told when a parked car leaves its place here: taken, or hit. */
  readonly onGone: ((key: string, hit: boolean) => void)[] = [];
  /** Police cars after the player: driven by themselves, and as solid as the player's. */
  readonly chasers: Car[] = [];
  private readonly physics: Physics;
  private readonly traffic: Traffic;
  private readonly find: FindTile;
  private readonly lists = new WeakMap<object, Parked[]>();
  /** Parked cars that have been taken or knocked away. */
  private readonly gone = new Map<string, number>();
  /** For looking back: only the first so many of them count as gone. */
  goneUntil = Infinity;
  private readonly solid = new Map<Parked | TrafficCar, RAPIER.RigidBody>();

  constructor(physics: Physics, traffic: Traffic, find: FindTile) {
    this.physics = physics;
    this.traffic = traffic;
    this.find = find;
    physics.beforeTick.push(() => this.tick());
  }

  /** Parked cars in the blocks within `reach` of a point. */
  *parked(x: number, z: number, reach: number): Generator<Parked> {
    for (let ix = Math.floor((x - reach) / BLOCK_SIZE); ix <= Math.floor((x + reach) / BLOCK_SIZE); ix++) {
      for (let iz = Math.floor((z - reach) / BLOCK_SIZE); iz <= Math.floor((z + reach) / BLOCK_SIZE); iz++) {
        const tile = this.find(ix, iz);
        if (!tile?.cars) continue;
        let list = this.lists.get(tile);
        if (!list) {
          list = [];
          const c = tile.cars;
          for (let i = 0; i < c.length; i += 6) {
            let r = scramble(c[i + 5] * 2 ** 32 + i);
            let kind = pickCar(r / 2 ** 32);
            // Never two alike in a row.
            const last = list.at(-1);
            while (last && kind.model === last.model && kind.paint === last.paint) kind = pickCar((r = scramble(r + 1)) / 2 ** 32);
            list.push({ key: `${ix}/${iz}/${i}`, ...kind, x: ix * BLOCK_SIZE + c[i], y: c[i + 1], z: iz * BLOCK_SIZE + c[i + 2], tx: c[i + 3], tz: c[i + 4] });
          }
          this.lists.set(tile, list);
        }
        for (const p of list) if ((this.gone.get(p.key) ?? Infinity) >= this.goneUntil) yield p;
      }
    }
  }

  /** How many have left their places. */
  get goneCount(): number {
    return this.gone.size;
  }

  // ---- Getting in
  /** The nearest car within reach that is not the player's own. */
  nearest(at: Point): { car: Parked | TrafficCar | Loose; d: number } | null {
    let best: { car: Parked | TrafficCar | Loose; d: number } | null = null;
    const look = (car: Parked | TrafficCar | Loose, p: Point, [tx, tz]: [number, number]) => {
      const d = apart(outline(car.model, p, tx, tz, 0, 0), at);
      if (d < TAKE && (!best || d < best.d)) best = { car, d };
    };
    for (const p of this.parked(at.x, at.z, TAKE + 3)) look(p, p, [p.tx, p.tz]);
    for (const c of this.traffic.cars) {
      if (!c.rig) look(c, c, [c.tx, c.tz]);
      else {
        const d = Math.min(...outlines(c).map((o) => apart(o, at)));
        if (d < TAKE && (!best || d < best.d)) best = { car: c, d };
      }
    }
    for (const l of this.loose) look(l, l.now, forward(l.turnNow));
    return best;
  }

  /** Takes a car off the street and returns what it is and where it stood. */
  take(car: Parked | TrafficCar | Loose): Kind & { spot: Spot } {
    const { model, paint } = car;
    const p = 'now' in car ? car.now : car;
    const [tx, tz] = 'now' in car ? forward(car.turnNow) : [car.tx, car.tz];
    const spot = { x: p.x, y: p.y, z: p.z, heading: Math.atan2(tx, tz) };
    this.forget(car);
    return { model, paint, spot, damage: 'damage' in car ? car.damage : undefined };
  }

  /** Takes traffic and wrecks out of the way of a car about to be put down. */
  clear(at: Point): void {
    const close = (p: Point) => Math.hypot(p.x - at.x, p.z - at.z) < 9 && Math.abs(p.y - at.y) < 4;
    const trailer = (c: TrafficCar) => c.rig !== null && [0, 3, 6, 9].some((d) => close({ x: c.rig!.x - c.rig!.tx * d, y: c.rig!.y, z: c.rig!.z - c.rig!.tz * d }));
    for (const c of [...this.traffic.cars]) if (close(c) || trailer(c)) this.forget(c);
    for (const l of [...this.loose]) if (close(l.now)) this.forget(l);
  }

  private forget(car: Parked | TrafficCar | Loose, why: 'taken' | 'hit' | 'heard' = 'taken'): void {
    if ('now' in car) {
      this.physics.world.removeRigidBody(car.body);
      this.loose.splice(this.loose.indexOf(car), 1);
      return;
    }
    const body = this.solid.get(car);
    if (body) this.physics.world.removeRigidBody(body);
    this.solid.delete(car);
    if ('key' in car) {
      this.gone.set(car.key, this.gone.size);
      if (why !== 'heard') for (const tell of this.onGone) tell(car.key, why === 'hit');
    } else this.traffic.remove(car);
  }

  /** Another player took a parked car, or hit it: then it breaks free here as well. */
  lose(key: string, hit: boolean): void {
    if (this.gone.has(key)) return;
    const [ix, iz] = key.split('/').map(Number);
    const at = this.physics.focus;
    for (const p of this.parked((ix + 0.5) * BLOCK_SIZE, (iz + 0.5) * BLOCK_SIZE, 1)) {
      if (p.key !== key) continue;
      this.forget(p, 'heard');
      if (hit && this.physics.solidAt(p.x, p.z) && Math.hypot(p.x - at.x, p.z - at.z) < LOOSE_RANGE / 2) this.release(p, { x: p.x, y: p.y + 0.02, z: p.z }, turnOf(p.tx, p.tz), { x: 0, y: 0, z: 0 });
      return;
    }
    this.gone.set(key, this.gone.size);
  }

  /** Leaves the player's old car standing where it is. */
  leave(car: Car): void {
    const q = car.turnNow;
    const drop = RIDE_ABOVE(CARS[car.model]);
    // From the middle of the body down to the road, along the car's own upright.
    const up = { x: 2 * (q.x * q.y - q.w * q.z), y: 1 - 2 * (q.x * q.x + q.z * q.z), z: 2 * (q.y * q.z + q.w * q.x) };
    this.release(car, { x: car.now.x - up.x * drop, y: car.now.y - up.y * drop, z: car.now.z - up.z * drop }, q, { x: 0, y: 0, z: 0 });
  }

  private release({ model, paint, damage = new Damage() }: Kind, at: Point, turn: Turn, speed: Point): void {
    if (this.loose.length >= LOOSE_MOST) this.forget(this.loose[0]);
    const body = this.physics.world.createRigidBody(RAPIER.RigidBodyDesc.dynamic().setCcdEnabled(true).setAngularDamping(0.8).setLinearDamping(0.1)
      .setAdditionalMassProperties(CARS[model].mass, { x: 0, y: 0.45, z: 0 }, { x: 2_100, y: 2_300, z: 650 }, { x: 0, y: 0, z: 0, w: 1 }));
    body.setTranslation(this.physics.local(at), true);
    body.setRotation(turn, true);
    body.setLinvel(speed, true);
    carShape(this.physics.world, body, model);
    this.loose.push({ model, paint, damage, feeler: new Feeler(this.physics, body, 0, false), body, before: at, now: at, turnBefore: turn, turnNow: turn });
  }

  // ---- Every physics tick
  private tick(): void {
    const { physics } = this;
    const at = physics.focus;
    const wanted = new Set<Parked | TrafficCar>();
    const close = (p: Point, reach: number) => Math.hypot(p.x - at.x, p.z - at.z) < reach && Math.abs(p.y - at.y) < 40;
    for (const p of this.parked(at.x, at.z, SOLID)) if (close(p, SOLID)) wanted.add(p);
    // Tanker trucks are looked after in Tankers.ts.
    for (const c of this.traffic.cars) if (!c.rig && close(c, SOLID)) wanted.add(c);
    for (const [car, body] of this.solid) {
      if (wanted.has(car)) continue;
      physics.world.removeRigidBody(body);
      this.solid.delete(car);
    }
    for (const car of wanted) {
      let body = this.solid.get(car);
      const moving = !('key' in car);
      const p = physics.local(car);
      if (!body) {
        body = physics.world.createRigidBody(moving ? RAPIER.RigidBodyDesc.kinematicPositionBased() : RAPIER.RigidBodyDesc.fixed());
        body.setTranslation(p, false);
        body.setRotation(turnOf(car.tx, car.tz), false);
        carShape(physics.world, body, car.model);
        this.solid.set(car, body);
      }
      if (moving) physics.glide(body, p, turnOf(car.tx, car.tz));
    }
    this.crashes();
    for (let i = this.loose.length - 1; i >= 0; i--) {
      const l = this.loose[i];
      const ground = physics.solidAt(l.now.x, l.now.z);
      if (l.body.isEnabled() !== ground) l.body.setEnabled(ground);
      if (!close(l.now, LOOSE_RANGE)) this.forget(l);
    }
  }

  /** Outlines of the player's car and of wrecks on the move: whatever may crash into something. */
  hitters(): Outline[] {
    const hitters: Outline[] = [];
    const { car } = this.physics;
    if (car && car.body.isEnabled()) {
      const v = car.body.linvel();
      hitters.push(outline(car.model, car.now, ...forward(car.turnNow), v.x, v.z));
      if (car.trailer) {
        const [{ x, y, z }, s, [tx, tz]] = [car.trailer.middle, car.trailer.body.linvel(), forward(car.trailer.turnNow)];
        hitters.push({ x, y, z, tx, tz, half: (RIG.front + RIG.back) / 2, wide: 1.2, vx: s.x, vz: s.z });
      }
    }
    for (const c of this.chasers) {
      const v = c.body.linvel();
      if (c.body.isEnabled()) hitters.push(outline(c.model, c.now, ...forward(c.turnNow), v.x, v.z));
    }
    for (const l of this.loose) {
      if (!l.body.isEnabled() || l.body.isSleeping()) continue;
      const v = l.body.linvel();
      if (Math.hypot(v.x, v.z) > 2.5) hitters.push(outline(l.model, l.now, ...forward(l.turnNow), v.x, v.z));
    }
    return hitters;
  }

  /** A standing or passing car that is about to be hit breaks free, so the crash itself is worked out by physics. */
  private crashes(): void {
    const hitters = this.hitters();
    if (!hitters.length) return;
    for (const c of [...this.solid.keys()]) {
      const speed = 'v' in c ? c.v : 0;
      const o = outline(c.model, c, c.tx, c.tz, c.tx * speed, c.tz * speed);
      // After a gentle touch it just stands firm.
      if (!hitters.some((h) => strikes(h, o, 1.5))) continue;
      // From where it is in this very step, or it would jump into what is about to hit it.
      const { x, z } = this.physics.global(this.solid.get(c)!.translation());
      this.forget(c, 'hit');
      this.release(c, { x, y: c.y + 0.02, z }, turnOf(c.tx, c.tz), { x: o.vx, y: 0, z: o.vz });
    }
  }

  /** Throws the cars round an explosion into the air. */
  blast(at: Point, reach: number): void {
    const far = (p: Point) => Math.hypot(p.x - at.x, p.z - at.z);
    const push = (p: Point) => {
      const d = far(p);
      const power = Math.max(0, 1 - d / reach);
      return { x: ((p.x - at.x) / (d || 1)) * 22 * power, y: 3 + 10 * power, z: ((p.z - at.z) / (d || 1)) * 22 * power, power };
    };
    const hit = (p: Point) => far(p) < reach && Math.abs(p.y - at.y) < 10;
    for (const l of this.loose) {
      if (!hit(l.now) || !l.body.isEnabled()) continue;
      const v = push(l.now);
      l.body.setLinvel(v, true);
      l.body.setAngvel({ x: v.z * 0.25, y: v.power * 2, z: -v.x * 0.25 }, true);
      l.feeler.blown(l, l.now, l.turnNow, at, v.power);
    }
    const near: (Parked | TrafficCar)[] = [...this.parked(at.x, at.z, reach), ...this.traffic.cars.filter((c) => !c.rig)].filter(hit);
    for (const c of near.sort((a, b) => far(a) - far(b)).slice(0, BLOWN)) {
      if (!this.physics.solidAt(c.x, c.z)) continue;
      const v = push(c);
      this.forget(c, 'hit');
      this.release(c, { x: c.x, y: c.y + 0.05, z: c.z }, turnOf(c.tx, c.tz), v);
      const l = this.loose.at(-1)!;
      l.body.setAngvel({ x: v.z * 0.25, y: v.power * 2, z: -v.x * 0.25 }, true);
      l.feeler.blown(l, l.now, l.turnNow, at, v.power);
    }
  }

  /** Called after every physics step. */
  afterTick(): void {
    for (const l of this.loose) {
      const q = l.body.rotation();
      l.before = l.now;
      l.turnBefore = l.turnNow;
      l.now = this.physics.global(l.body.translation());
      l.turnNow = { x: q.x, y: q.y, z: q.z, w: q.w };
      if (l.body.isEnabled() && !l.body.isSleeping()) l.feeler.tick(l, l.now, l.turnNow, TICK);
      l.damage.step(TICK, l.feeler.motion);
    }
  }

  /** What traffic has to stop for. */
  obstacles(): Obstacle[] {
    const out: Obstacle[] = [];
    const long = (p: Point, tx: number, tz: number, vx: number, vz: number) => {
      for (const d of [-1.5, 0, 1.5]) out.push({ x: p.x + tx * d, y: p.y, z: p.z + tz * d, vx, vz, radius: 0.95 });
    };
    const { car } = this.physics;
    if (car) {
      const v = car.body.linvel();
      long(car.now, ...forward(car.turnNow), v.x, v.z);
      if (car.trailer) for (const d of [0, 3, 6, 9]) {
        const [tx, tz] = forward(car.trailer.turnNow);
        const { x, y, z } = car.trailer.now;
        out.push({ x: x - tx * d, y, z: z - tz * d, vx: v.x, vz: v.z, radius: 1.2 });
      }
    }
    for (const c of this.chasers) {
      const v = c.body.linvel();
      long(c.now, ...forward(c.turnNow), v.x, v.z);
    }
    const eyes = this.physics.eyes();
    if (eyes) out.push({ x: eyes.x, y: eyes.y - 1.6, z: eyes.z, vx: 0, vz: 0, radius: 0.5 });
    for (const l of this.loose) long(l.now, ...forward(l.turnNow), 0, 0);
    for (const c of this.physics.crates) out.push({ ...c.now, vx: 0, vz: 0, radius: 0.6 });
    return out;
  }
}
