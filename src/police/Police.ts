import RAPIER from '@dimforge/rapier3d-compat';
import { isPolice, POLICE_CAR, POLICE_VAN } from '../cars/models.ts';
import type { StreetCars } from '../cars/StreetCars.ts';
import { Car, type Drive } from '../physics/Car.ts';
import { type Physics, type Point, TICK } from '../physics/Physics.ts';
import type { Spot } from '../physics/roadSpot.ts';
import type { Network } from '../traffic/network.ts';
import type { Traffic } from '../traffic/Traffic.ts';
import { type Flat, pursue, streetPath } from './streets.ts';

/** One car after the player. */
export interface Unit {
  car: Car;
  drive: Drive;
  /** Which point of the player's way it is heading for. */
  next: number;
  sees: boolean;
  /** Seconds it has been unable to move, reversing out of a corner, and without a way to the player. */
  stuck: number;
  backing: number;
  /** How often that has happened without getting on since. */
  jams: number;
  lost: number;
  turn: number;
}
/** The one being chased: on foot or in a car. */
export interface Quarry extends Point { vx: number; vz: number; onFoot: boolean; /** Direction of the view on the ground. */ dx: number; dz: number }

/** Metres between two points of the player's way, and how many are remembered. */
const PIECE = 4;
const TRAIL = 140;
/** Sight lines run above ordinary cars. */
const EYES = 1.75;
const SIGHT = 110;
/** Patrols this close come at once; others start this far away, out of the player's sight. */
const NOTICES = 170;
const [NEAREST, FURTHEST] = [65, 190];
/** An arrest takes this many seconds beside a car that stands still. */
const ARREST = 2;
/** The search ends after so many seconds without anybody seeing the player. */
const SEARCH = 22;
const GRACE = 5;

const wrap = (a: number) => Math.atan2(Math.sin(a), Math.cos(a));
const clamp = (v: number, most: number) => Math.max(-most, Math.min(most, v));

/** The police: patrols among the traffic of the cities, and what they do about anybody who has an accident. */
export class Police {
  readonly units: Unit[] = [];
  /** Whether they are after the player, and for how long already. */
  wanted = false;
  time = 0;
  /** From 0 to 1: how far an arrest has got. */
  arrest = 0;
  /** Seconds since anybody saw the player. */
  unseen = 0;
  readonly onBusted: (() => void)[] = [];
  readonly onEscaped: (() => void)[] = [];
  private caught = false;
  private grace = GRACE;
  private due = 0;
  private trail: Point[] = [];
  /** Number of the first point still remembered. */
  private first = 0;
  private quarry: Quarry | null = null;
  private count = 0;
  private readonly physics: Physics;
  private readonly traffic: Traffic;
  private readonly street: StreetCars;
  private readonly network: Pick<Network, 'near'>;
  private readonly random: () => number;

  constructor(physics: Physics, traffic: Traffic, street: StreetCars, network: Pick<Network, 'near'>, random: () => number = Math.random) {
    this.physics = physics;
    this.traffic = traffic;
    this.street = street;
    this.network = network;
    this.random = random;
    physics.afterTick.push(() => this.tick());
  }

  /** The player had an accident or did something else the police mind. */
  report(): void {
    if (this.caught || this.grace > 0) return;
    if (!this.wanted) {
      this.time = 0;
      this.due = 2.5;
    }
    this.wanted = true;
    this.unseen = 0;
  }

  /** Everything forgotten, as at the start of the game. */
  reset(): void {
    for (const u of [...this.units]) this.drop(u);
    this.wanted = this.caught = false;
    this.arrest = this.unseen = this.time = 0;
    this.grace = GRACE;
    this.trail = [];
  }

  /** Every frame, before the physics. `quarry` is null while the player flies about. */
  update(dt: number, quarry: Quarry | null): void {
    this.grace = Math.max(0, this.grace - dt);
    this.quarry = quarry;
    if (quarry) this.remember(quarry);
    if (this.caught) return;
    if (this.wanted && !quarry) this.end();
    if (!this.wanted || !quarry) {
      this.retire(quarry);
      return;
    }
    this.time += dt;
    this.unseen = this.units.some((u) => u.sees) ? 0 : this.unseen + dt;
    if (this.unseen > SEARCH) {
      this.end();
      return;
    }
    for (const c of [...this.traffic.cars]) {
      if (this.units.length >= 4 || c.rig || !isPolice(c) || Math.hypot(c.x - quarry.x, c.z - quarry.z) > NOTICES || !this.physics.solidAt(c.x, c.z) || (this.unseen > 5 && !this.clear(c, quarry)) || !this.leads(c, Math.atan2(c.tx, c.tz))) continue;
      const v = c.v;
      const { spot, model, paint } = this.street.take(c);
      this.start(spot, { model, paint }, v);
    }
    // More of them come as long as somebody knows where the player is.
    this.due -= dt;
    const enough = this.time < 20 ? 2 : this.time < 45 ? 3 : 4;
    if (this.units.length < enough && this.due <= 0 && this.unseen < 14) this.due = this.send(quarry) ? 3 : 0.4;
    for (const u of [...this.units]) {
      const [x, z] = [u.car.now.x - quarry.x, u.car.now.z - quarry.z];
      const hidden = !u.sees || x * quarry.dx + z * quarry.dz < 0;
      // Whoever cannot get there makes room for another, best while nobody looks.
      if (u.lost > 4 || Math.hypot(x, z) > 330 || (u.jams > 2 && Math.hypot(x, z) > 15 && (hidden || u.jams > 5))) this.drop(u);
    }

    const speed = Math.hypot(quarry.vx, quarry.vz);
    const beside = this.units.some((u) => u.sees && Math.hypot(u.car.now.x - quarry.x, u.car.now.z - quarry.z) < (quarry.onFoot ? 7 : 9.5));
    if (beside && speed < (quarry.onFoot ? 5 : 1.8)) this.arrest += dt / ARREST;
    else this.arrest = Math.max(0, this.arrest - dt);
    if (this.arrest < 1) return;
    this.caught = true;
    this.wanted = false;
    for (const tell of this.onBusted) tell();
  }

  private end(): void {
    this.wanted = false;
    this.arrest = 0;
    for (const tell of this.onEscaped) tell();
  }

  /** Those no longer needed wait until nobody is looking. */
  private retire(quarry: Quarry | null): void {
    for (const u of [...this.units]) {
      const [x, z] = quarry ? [u.car.now.x - quarry.x, u.car.now.z - quarry.z] : [1e9, 0];
      const far = Math.hypot(x, z);
      if (far > 120 || (far > 30 && quarry && x * quarry.dx + z * quarry.dz < 0)) this.drop(u);
    }
  }

  private remember({ x, y, z }: Point): void {
    const last = this.trail.at(-1);
    const gone = last ? Math.hypot(x - last.x, z - last.z) : Infinity;
    if (gone < PIECE) return;
    if (gone > 60) {
      // Put somewhere else altogether: nobody knows where.
      if (last) this.unseen = Math.max(this.unseen, 14);
      this.first += this.trail.length;
      this.trail = [];
    }
    this.trail.push({ x, y, z });
    if (this.trail.length > TRAIL) {
      this.trail.shift();
      this.first++;
    }
  }

  /** Whether nothing that stands fast is between two places on the road. */
  private clear(a: Point, b: Point, height = EYES): boolean {
    const [dx, dy, dz] = [b.x - a.x, b.y - a.y, b.z - a.z];
    const d = Math.hypot(dx, dy, dz);
    if (d < 1) return true;
    const from = this.physics.local({ x: a.x, y: a.y + height, z: a.z });
    return !this.physics.world.castRay(new RAPIER.Ray(from, { x: dx / d, y: dy / d, z: dz / d }), d, true, RAPIER.QueryFilterFlags.ONLY_FIXED);
  }

  /** Whether a car could drive straight to the player: nothing low in the way over its whole width. */
  private open(car: Car, to: Point, far: number): boolean {
    if (far < 8) return true;
    const h = Math.atan2(to.x - car.now.x, to.z - car.now.z);
    return [-0.9, 0.9].every((side) => this.free(car, h, side, far - 4) >= far - 4);
  }

  /** Whether they know a way from a place to the player. */
  private leads(at: Point, heading: number): boolean {
    const { quarry } = this;
    return quarry !== null && (streetPath([at.x, at.z], heading, [quarry.x, quarry.z]) !== null || this.wayFrom(at) >= 0);
  }

  /** The latest point of the player's way in sight of a place, or -1; the player counts as the one after the last. */
  private wayFrom(at: Point): number {
    const { quarry, trail } = this;
    if (!quarry) return -1;
    if (Math.hypot(quarry.x - at.x, quarry.z - at.z) < SIGHT && this.clear(at, quarry)) return this.first + trail.length;
    for (let i = trail.length - 1; i >= 0; i -= 4) if (Math.hypot(trail[i].x - at.x, trail[i].z - at.z) < SIGHT && this.clear(at, trail[i])) return this.first + i;
    return -1;
  }

  private start(spot: Spot, kind: { model: number; paint: number }, speed: number): void {
    const car = new Car(this.physics, spot, kind, false);
    car.driven = true;
    car.body.setEnabled(true);
    car.body.setLinvel({ x: Math.sin(spot.heading) * speed, y: 0, z: Math.cos(spot.heading) * speed }, true);
    this.units.push({ car, drive: { throttle: 0, steer: 0, handbrake: false }, next: this.wayFrom(spot), sees: false, stuck: 0, backing: 0, jams: 0, lost: 0, turn: 0 });
    this.street.chasers.push(car);
  }

  drop(u: Unit): void {
    this.units.splice(this.units.indexOf(u), 1);
    this.street.chasers.splice(this.street.chasers.indexOf(u.car), 1);
    u.car.dispose();
  }

  /** Puts another car on a road nearby where the player does not see it appear. */
  private send(quarry: Quarry): boolean {
    const places = this.network.near(quarry.x, quarry.z, FURTHEST);
    for (let i = 0; i < 14 && places.length; i++) {
      const { track, at } = places[Math.floor(this.random() * places.length)];
      const p = track.pose(at);
      const [x, z] = [p.x - quarry.x, p.z - quarry.z];
      const d = Math.hypot(x, z);
      const hidden = x * quarry.dx + z * quarry.dz < -20 || !this.clear(p, quarry);
      if (d < NEAREST || d > FURTHEST || !hidden || Math.abs(p.y - quarry.y) > 12 || !this.physics.solidAt(p.x, p.z)) continue;
      if ([...this.traffic.cars, ...this.units.map((u) => u.car.now), ...this.street.loose.map((l) => l.now)].some((c) => Math.hypot(c.x - p.x, c.z - p.z) < 11)) continue;
      if (!this.leads(p, Math.atan2(p.tx, p.tz))) continue;
      const van = this.units.length > 0 && !this.units.some((u) => u.car.model === POLICE_VAN.model);
      this.start({ x: p.x, y: p.y, z: p.z, heading: Math.atan2(p.tx, p.tz) }, van ? POLICE_VAN : POLICE_CAR, Math.min(14, track.limit(at)));
      return true;
    }
    return false;
  }

  /** After every step: where to, and then the driving itself. */
  private tick(): void {
    this.count++;
    this.units.forEach((u, i) => {
      if ((this.count + i * 2) % 6 === 0) this.think(u);
      u.car.tick(u.drive);
    });
  }

  private think(u: Unit): void {
    const { quarry, trail } = this;
    const { car, drive } = u;
    const dt = TICK * 6;
    const stand = () => { Object.assign(drive, { throttle: 0, steer: 0, handbrake: true }); };
    if (!quarry || !this.wanted) {
      stand();
      return;
    }
    const at = { x: car.now.x, y: car.now.y - car.ride, z: car.now.z };
    const far = Math.hypot(quarry.x - at.x, quarry.z - at.z);
    u.sees = far < SIGHT * 1.6 && (this.clear(at, quarry) || (far < 14 && this.clear(at, quarry, 0.9)));
    const q = car.turnNow;
    if (1 - 2 * (q.x * q.x + q.z * q.z) < 0.35) {
      u.lost += dt; // on its side or roof
      stand();
      return;
    }

    const speed = Math.hypot(quarry.vx, quarry.vz);
    const pace = Math.max(0, car.speed);
    let to: Flat;
    let want: number;
    let left = far;
    const streets = far < 28 && u.sees && this.open(car, quarry, far) ? null : streetPath([at.x, at.z], car.heading, [quarry.x, quarry.z]);
    if (streets) {
      // In a city through the streets, like everybody else.
      const way = pursue([...streets, [quarry.x, quarry.z]], 7 + pace * 0.55, 11, 6);
      left = way.length;
      to = way.aim;
      want = Math.min(way.most, 27, speed + clamp((left - 8) * 0.9, 15));
      u.lost = 0;
    } else if (u.sees) {
      // Not at the player but where the player will be; close by, alongside and no faster.
      const lead = Math.min(1.1, far / 30);
      to = [quarry.x + quarry.vx * lead, quarry.z + quarry.vz * lead];
      want = speed + clamp((far - 8) * 0.9, 15);
      u.lost = 0;
    } else {
      // Along the way the player took: that can be driven.
      let i = u.next - this.first;
      if (i < 0 || i >= trail.length) i = this.wayFrom(at) - this.first;
      if (i < 0 || i >= trail.length) {
        u.lost += dt;
        stand();
        return;
      }
      for (let ahead = Math.min(trail.length - 1, i + 5); ahead > i; ahead--) if (this.clear(at, trail[ahead])) { i = ahead; break; }
      while (i < trail.length - 1 && Math.hypot(trail[i].x - at.x, trail[i].z - at.z) < 7) i++;
      u.next = this.first + i;
      to = [trail[i].x, trail[i].z];
      want = Math.max(16, speed + 12);
      u.lost = Math.hypot(to[0] - at.x, to[1] - at.z) > SIGHT || !this.clear(at, trail[i]) ? u.lost + dt : 0;
    }
    if (u.sees) u.next = this.first + trail.length;
    if (speed < 2.5) want = u.sees && far < 7.5 ? 0 : Math.min(want, Math.sqrt(2 * 5 * Math.max(0.5, left - 6.5)));

    let off = wrap(Math.atan2(to[0] - at.x, to[1] - at.z) - car.heading);
    want = Math.min(want, 8 + 52 * Math.exp(-3.4 * Math.abs(off)));
    // Round whatever stands in the way.
    const [free, onLeft, onRight] = [0, 0.24, -0.24].map((a) => this.room(car, a, 7 + pace * 0.9));
    if (want > 0 && free < Math.min(7 + pace * 0.9, far - 4)) {
      if (Math.abs(off) < 0.6) off += onLeft > onRight ? 0.4 : -0.4;
      want = Math.min(want, 4 + free * 1.1);
    }
    if (u.backing > 0) {
      u.backing -= dt;
      Object.assign(drive, { throttle: -1, steer: u.turn, handbrake: false });
      return;
    }
    if (pace > 7) u.jams = 0;
    u.stuck = want > 3 && Math.abs(car.speed) < 0.9 ? u.stuck + dt : 0;
    if (u.stuck > 1.2) {
      u.stuck = 0;
      u.jams++;
      u.backing = 1.9;
      u.turn = off > 0 ? -1 : 1;
    }
    // Nearly behind it: turn on the spot with the handbrake.
    const flick = Math.abs(off) > 1.4 && pace > 9;
    const short = want - car.speed;
    drive.steer = clamp(off * 2.4, 1);
    drive.handbrake = flick || (want < 0.5 && pace < 3);
    drive.throttle = drive.handbrake ? 0 : pace < 1.5 && short < 0 ? 0 : clamp(short * (short < 0 ? 0.3 : 0.5), 1);
  }

  /** Metres free ahead of a car, looking aside by an angle. */
  private room(car: Car, aside: number, most: number): number {
    return this.free(car, car.heading + aside, 0, most);
  }

  /** The same for any direction, from a point that far to the left of the middle of the car. */
  private free(car: Car, h: number, side: number, most: number): number {
    const way = { x: Math.sin(h), y: 0, z: Math.cos(h) };
    const from = this.physics.local({ x: car.now.x + way.x * 2.4 + way.z * side, y: car.now.y + 0.15, z: car.now.z + way.z * 2.4 - way.x * side });
    const own = [car.body.handle, this.physics.car?.body.handle ?? -1, this.physics.car?.trailer?.body.handle ?? -1];
    const hit = this.physics.world.castRay(new RAPIER.Ray(from, way), most, true, undefined, undefined, undefined, undefined, (c) => !own.includes(c.parent()?.handle ?? -2) && !this.physics.isPlayer(c));
    return hit ? hit.timeOfImpact : most;
  }
}
