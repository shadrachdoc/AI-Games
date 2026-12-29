import RAPIER from '@dimforge/rapier3d-compat';
import { CARS } from '../cars/models.ts';
import { carShape, depth, forward, type Outline, outline, outlines, strikes } from '../cars/StreetCars.ts';

import { RIDE_ABOVE } from '../physics/Car.ts';
import { plus, rotate } from '../physics/crash.ts';
import { type Physics, type Point, TICK } from '../physics/Physics.ts';
import type { Obstacle, Traffic } from '../traffic/Traffic.ts';
import { BUMP_MOST } from './protocol.ts';
import type { Player, Players, ShownCar } from './Players.ts';

/** Other players' cars this close are solid. */
const SOLID = 80;
/** Two cars this deep in one another have been put there, not driven: they stay loose until apart. */
const STUCK = 0.7;

/** The spot on the road under a car, along its own upright. */
export function under(car: Pick<ShownCar, 'model' | 'p' | 'q'>): Point {
  const { p, q } = car;
  const drop = RIDE_ABOVE(CARS[car.model]);
  return { x: p.x - 2 * (q.x * q.y - q.w * q.z) * drop, y: p.y - (1 - 2 * (q.x * q.x + q.z * q.z)) * drop, z: p.z - 2 * (q.y * q.z + q.w * q.x) * drop };
}

/** Share of its speed a car passes on when it hits another. */
const PASSED_ON = 0.6;
const BUMP_EVERY = 400;

interface Solid { body: RAPIER.RigidBody; model: number; at: Point; bumped: number }

/** Other players' cars as solid things here. They follow what is heard about them, and nothing moves them from their way. */
export class PlayerCars {
  /** Told when this player's car runs into another's, with the speed that one gets. */
  readonly onBump: ((to: number, v: [number, number]) => void)[] = [];
  private readonly physics: Physics;
  private readonly traffic: Traffic;
  private readonly players: Players;
  private readonly solid = new Map<Player, Solid>();
  /** The moment shown in the present tick. */
  private clock = 0;

  constructor(physics: Physics, traffic: Traffic, players: Players) {
    this.physics = physics;
    this.traffic = traffic;
    this.players = players;
    physics.beforeTick.push(() => this.tick());
  }

  /** Called before the ticks of every frame, which then run on evenly from one to the next. */
  begin(now: number): void {
    if (Math.abs(this.clock - now) > 60) this.clock = now;
    else this.clock += (now - this.clock) * 0.1;
  }

  /** Takes over how battered the others' cars are, and lets what breaks fly here as well. To be called every frame. */
  harm(now: number, dt: number): void {
    for (const player of this.players.all.values()) {
      const car = player.shown(now)?.car;
      if (!car) continue;
      const { damage } = player;
      const zones = car.harm.slice(0, 7).map((z) => z / 100);
      const lost = car.harm[7];
      const worse = Math.max(...zones.map((z, i) => z - damage.zones[i]));
      if (player.damaged !== car.model || zones.some((z, i) => z < damage.zones[i] - 0.02)) {
        // Another car, or repaired: nothing broke just now.
        damage.set(zones, lost);
        player.damaged = car.model;
        continue;
      }
      const off = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10].filter((p) => lost & (1 << p) && !(damage.lost & (1 << p)));
      if (worse > 0.004 || off.length) {
        const most = zones.reduce((best, z, i) => (z - damage.zones[i] > zones[best] - damage.zones[best] ? i : best), 0);
        const { min, max } = CARS[car.model];
        const [x, y, z] = [[max[0] * 0.6, 0.5, max[2]], [-max[0] * 0.6, 0.5, max[2]], [max[0] * 0.6, 0.5, min[2]], [-max[0] * 0.6, 0.5, min[2]], [max[0], 0.6, 0], [-max[0], 0.6, 0], [0, max[1], 0]][most];
        const floor = under(car);
        const at = plus(floor, rotate(car.q, { x, y, z }));
        damage.bend(zones, lost);
        const crash = { at, push: { x: floor.x - at.x, y: 0, z: floor.z - at.z }, force: worse > 0.03 ? worse * 14 + 1 : Math.hypot(car.v.x, car.v.z), rubbing: worse <= 0.03 && !off.length, car: { model: car.model, paint: car.paint, damage }, floor, turn: car.q, speed: car.v, lost: off, mine: false };
        for (const tell of this.physics.onCrash) tell(crash);
      }
      damage.step(Math.min(dt, 0.03));
    }
  }

  private outline(car: ShownCar): Outline {
    return outline(car.model, under(car), ...forward(car.q), car.v.x, car.v.z);
  }

  private tick(): void {
    this.clock += TICK * 1000;
    const { physics } = this;
    const at = physics.focus;
    const seen = new Set<Player>();
    const speed = physics.car?.body.linvel() ?? { x: 0, z: 0 };
    const mine = physics.car?.body.isEnabled() ? outline(physics.car.model, { ...physics.car.now, y: physics.car.now.y - physics.car.ride }, ...forward(physics.car.turnNow), speed.x, speed.z) : null;
    const eyes = physics.eyes();
    const me: Outline | null = eyes && { x: eyes.x, y: eyes.y - 1.6, z: eyes.z, tx: 0, tz: 1, half: 0.3, wide: 0.3, vx: 0, vz: 0 };
    for (const player of this.players.all.values()) {
      const car = player.shown(this.clock)?.car;
      if (!car || Math.hypot(car.p.x - at.x, car.p.y - at.y, car.p.z - at.z) > SOLID) continue;
      seen.add(player);
      let s = this.solid.get(player);
      if (s && s.model !== car.model) {
        this.drop(player, s);
        s = undefined;
      }
      const floor = under(car);
      const o = this.outline(car);
      const p = physics.local(floor);
      const leap = !s || Math.hypot(s.at.x - floor.x, s.at.y - floor.y, s.at.z - floor.z) > 6;
      if (!s) {
        const body = physics.world.createRigidBody(RAPIER.RigidBodyDesc.kinematicPositionBased());
        carShape(physics.world, body, car.model);
        body.setEnabled(false);
        s = { body, model: car.model, at: floor, bumped: -Infinity };
        this.solid.set(player, s);
      }
      // Never swept along while it is not solid, or it would strike with the speed of the whole leap.
      if (leap || !s.body.isEnabled()) {
        s.body.setTranslation(p, false);
        s.body.setRotation(car.q, false);
      }
      s.body.setNextKinematicTranslation(p);
      s.body.setNextKinematicRotation(car.q);
      s.at = floor;
      const into = Math.max(...[mine, me].map((m) => (m && Math.abs(m.y - o.y) < 1.8 ? depth(m, o) : -Infinity)));
      if (into > (s.body.isEnabled() ? STUCK : -0.1)) s.body.setEnabled(false);
      else if (!s.body.isEnabled()) s.body.setEnabled(true);
      if (mine && s.body.isEnabled() && this.clock - s.bumped > BUMP_EVERY && strikes(mine, o, 1)) this.bump(player, s, mine, o);
      // Traffic is different on every computer. What the other player cannot see must not be driven through.
      for (const c of [...this.traffic.cars]) {
        const parts = c.rig ? outlines(c) : [outline(c.model, c, c.tx, c.tz, 0, 0)];
        if (parts.some((q) => Math.abs(q.y - o.y) < 2.5 && depth(q, o) > 0)) this.traffic.remove(c);
      }
    }
    for (const [player, s] of this.solid) if (!seen.has(player)) this.drop(player, s);
  }

  /** Here the other car stands like a rock; on its own computer it gets its share of the blow. */
  private bump(player: Player, s: Solid, mine: Outline, o: Outline): void {
    const [dx, dz] = [o.x - mine.x, o.z - mine.z];
    const d = Math.hypot(dx, dz) || 1;
    // Only this car's own part: the other one reports its own.
    const push = Math.min(BUMP_MOST, ((mine.vx * dx + mine.vz * dz) / d) * PASSED_ON);
    if (push < 0.3) return;
    s.bumped = this.clock;
    for (const tell of this.onBump) tell(player.id, [(dx / d) * push, (dz / d) * push]);
  }

  /** Player `id` ran into this player's car. */
  bumped(id: number, [x, z]: [number, number]): void {
    const { car } = this.physics;
    const from = this.players.all.get(id)?.last?.car?.p;
    if (!car?.body.isEnabled() || !from) return;
    const [v, w] = [car.body.linvel(), car.body.angvel()];
    car.body.setLinvel({ x: v.x + x, y: v.y, z: v.z + z }, true);
    car.struck({ x: (from[0] + car.now.x) / 2, y: car.now.y, z: (from[2] + car.now.z) / 2 }, { x, y: 0, z });
    // Hit off the middle, it turns as well.
    const [rx, rz] = [(from[0] - car.now.x) / 2, (from[2] - car.now.z) / 2];
    const [fx, fz] = forward(car.turnNow);
    const side = rx * fz - rz * fx;
    const along = rx * fx + rz * fz;
    const [push, across] = [x * fx + z * fz, x * fz - z * fx];
    car.body.setAngvel({ x: w.x, y: w.y + Math.max(-2.5, Math.min(2.5, (along * across - side * push) * 0.2)), z: w.z }, true);
  }

  private drop(player: Player, s: Solid): void {
    this.physics.world.removeRigidBody(s.body);
    this.solid.delete(player);
  }

  /** Other players and their cars as things traffic stops for. */
  obstacles(now: number): Obstacle[] {
    const out: Obstacle[] = [];
    for (const player of this.players.all.values()) {
      const s = player.shown(now);
      if (!s) continue;
      if (s.car) {
        const [tx, tz] = forward(s.car.q);
        const { p, v } = s.car;
        for (const d of [-1.5, 0, 1.5]) out.push({ x: p.x + tx * d, y: p.y, z: p.z + tz * d, vx: v.x, vz: v.z, radius: 0.95 });
      }
      if (s.mode === 'walk') out.push({ x: s.p.x, y: s.p.y - 1.6, z: s.p.z, vx: 0, vz: 0, radius: 0.5 });
    }
    return out;
  }
}
