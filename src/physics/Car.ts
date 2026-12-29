import RAPIER from '@dimforge/rapier3d-compat';
import { type CarModel, CARS, TANKER } from '../cars/models.ts';
import { HALF_MAP } from '../config.ts';
import { CRATE_SIZE, type Physics, type Point, TICK, waterOver } from './Physics.ts';
import { Damage } from '../cars/damage.ts';
import { BEST, HOLD, left, sideways } from './tyres.ts';
import { CAR_GROUP, Feeler, hull, NO_PARTS, plus, rotate, waistOf } from './crash.ts';
import type { Spot } from './roadSpot.ts';
import { Trailer } from './Trailer.ts';

const REVERSE_SPEED = 11;
const HANDBRAKE = 15;
const G = 9.81;
/** The back wheels hold a little better than the front ones, so that a corner alone does not turn a car round. */
const REAR = 1.1;
/** Tyres pull and brake better than they hold sideways. */
const ALONG = 1.3;
/** Brakes bite harder than in the tests of the real cars: at a keyboard one cannot brake early and gently. */
export const STOPS = 1.25;
/** What the engine holds back with the pedals let go, in m/s². */
const COAST = 1.9;
/** Seconds a car stands before a pedal still held down makes it go backwards. */
const WAIT = 0.45;
const REST = 0.32;
/** How far the springs give under the car's weight. */
const SAG = 0.0645;
/** Height of the weight in the car, below its middle. */
const LOW = -0.25;
/** Height of a car's middle above the road when at rest. */
export const RIDE_ABOVE = (spec: CarModel): number => spec.hubs[0][1] + REST - 0.05;

/** Pedals and wheel, each from -1 to 1; steering is positive to the left. */
export interface Drive { throttle: number; steer: number; handbrake: boolean }
export interface Turn { x: number; y: number; z: number; w: number }
export interface Wheel { drop: number; steer: number; spin: number }

export class Car {
  driven = false;
  before: Point;
  now: Point;
  turnBefore: Turn;
  turnNow: Turn;
  /** Forward speed in m/s. */
  speed = 0;
  moved = false;
  readonly wheels: Wheel[] = [0, 1, 2, 3].map(() => ({ drop: REST, steer: 0, spin: 0 }));
  readonly body: RAPIER.RigidBody;

  /** Which of CARS it is, and which of its paints. */
  readonly model: number;
  paint: number;
  /** Height of the car's middle above the road when at rest. */
  readonly ride: number;
  reversing = false;
  /** Whether any wheel touches the ground. */
  grounded = false;
  damage = new Damage();
  private readonly feeler: Feeler;

  private readonly spec: CarModel;
  private readonly physics: Physics;
  private readonly vehicle: RAPIER.DynamicRayCastVehicleController;
  private steer = 0;
  /** How much each tyre is scraping over the road, from 0 to 1. */
  readonly scrub = [0, 0, 0, 0];
  /** Which way it goes against the way it points: positive to the left, in radians. */
  drifting = 0;
  /** The tank behind, if this is the truck. */
  readonly trailer: Trailer | null = null;
  private wet = false;
  /** Left of the wait before reversing. */
  private waits = 0;
  /** How long the wheel has been held to one side, from 0 to 1. */
  private meant = 0;
  /** Speed of each tyre's tread. */
  private readonly turning = [0, 0, 0, 0];

  constructor(physics: Physics, spot: Spot, { model, paint }: { model: number; paint: number }, mine = true) {
    this.physics = physics;
    this.model = model;
    this.paint = paint;
    this.spec = CARS[model];
    this.ride = RIDE_ABOVE(this.spec);
    // The weight sits low, which keeps the car on its wheels, and nearer the axle that carries more of it.
    const { hubs, max, cabin, mass, handling } = this.spec;
    const long = hubs[0][2] - hubs[2][2];
    // Long vehicles turn more slowly.
    const size = max[2] - this.spec.min[2];
    const bulk = mass * (size > 5.3 ? (size / 4.6) ** 2 : 1);
    const heavy = { x: 0, y: LOW, z: hubs[2][2] + long * handling.nose };
    this.body = physics.world.createRigidBody(
      RAPIER.RigidBodyDesc.dynamic()
        .setAdditionalMassProperties(mass, heavy, { x: 1.35 * bulk, y: 1.45 * bulk, z: 0.42 * mass }, { x: 0, y: 0, z: 0, w: 1 })
        .setAngularDamping(0.3)
        .setCcdEnabled(true)
        .setCanSleep(false),
    );
    const shell = (hx: number, hy: number, hz: number, y: number, z: number) =>
      physics.world.createCollider(RAPIER.ColliderDesc.cuboid(hx, hy, hz).setTranslation(0, y, z).setDensity(0).setFriction(0.3).setCollisionGroups(CAR_GROUP), this.body);
    const waist = waistOf(model);
    const block = (hx: number, y0: number, y1: number, z0: number, z1: number) => shell(hx, (y1 - y0) / 2, (z1 - z0) / 2, (y0 + y1) / 2 - this.ride, (z0 + z1) / 2);
    physics.world.createCollider(hull(model, 0.407 - this.ride, waist - this.ride).setDensity(0).setFriction(0.3).setCollisionGroups(CAR_GROUP), this.body);
    block(cabin.half, waist, max[1] - 0.01, cabin.back, cabin.front);

    this.vehicle = physics.world.createVehicleController(this.body);
    this.vehicle.indexUpAxis = 1;
    this.vehicle.setIndexForwardAxis = 2;
    hubs.forEach(([x, y, z], i) => {
      // Bigger wheels sit higher, so that every car rides level.
      this.vehicle.addWheel({ x, y: y - hubs[0][1], z }, { x: 0, y: -1, z: 0 }, { x: -1, y: 0, z: 0 }, REST - SAG + G / 4 / handling.springs, y);
      const share = 2 * (i < 2 ? handling.nose : 1 - handling.nose);
      const damp = Math.sqrt(handling.springs / 38) * share;
      this.vehicle.setWheelSuspensionStiffness(i, handling.springs * share);
      this.vehicle.setWheelSuspensionCompression(i, 3.6 * damp);
      this.vehicle.setWheelSuspensionRelaxation(i, 4.6 * damp);
      this.vehicle.setWheelMaxSuspensionTravel(i, 0.25);
      this.vehicle.setWheelMaxSuspensionForce(i, mass * 40);
      this.vehicle.setWheelFrictionSlip(i, 1.6);
      this.vehicle.setWheelSideFrictionStiffness(i, 1);
    });
    this.feeler = new Feeler(physics, this.body, this.ride, mine, true);
    if (model === TANKER) this.trailer = new Trailer(physics, this.body, this.ride);
    this.before = this.now = { x: 0, y: 0, z: 0 };
    this.turnBefore = this.turnNow = { x: 0, y: 0, z: 0, w: 1 };
    this.place(spot);
  }

  /** Sets the car down upright, at rest and in one piece. It waits there until the ground is solid. */
  place({ x, y, z, heading, trailer = heading }: Spot): void {
    this.now = this.before = { x, y: y + this.ride + 0.15, z };
    this.turnNow = this.turnBefore = { x: 0, y: Math.sin(heading / 2), z: 0, w: Math.cos(heading / 2) };
    this.body.setTranslation(this.physics.local(this.now), true);
    this.body.setRotation(this.turnNow, true);
    this.body.setLinvel({ x: 0, y: 0, z: 0 }, true);
    this.body.setAngvel({ x: 0, y: 0, z: 0 }, true);
    this.trailer?.place({ x, y, z }, heading, trailer);
    for (const b of [this.body, this.trailer?.body]) b?.setEnabled(false);
    this.speed = 0;
    this.steer = this.drifting = 0;
    this.scrub.fill(0);
    this.damage = new Damage();
    this.feeler.forget();
  }

  dispose(): void {
    this.trailer?.dispose();
    this.physics.world.removeVehicleController(this.vehicle);
    this.physics.world.removeRigidBody(this.body);
  }

  /** An explosion at `from` went off. */
  blown(from: Point, power: number): void {
    this.feeler.blown(this, this.now, this.turnNow, from, power);
  }

  /** Another player's car ran into this one; `push` is the speed it gave. */
  struck(at: Point, push: Point): void {
    this.feeler.forget();
    this.feeler.strike(this, plus(this.now, rotate(this.turnNow, { x: 0, y: -this.ride, z: 0 })), this.turnNow, at, push, this.body.linvel());
  }

  /** Position between the last two ticks. */
  at(t: number): Point {
    const [a, b] = [this.before, this.now];
    return { x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t, z: a.z + (b.z - a.z) * t };
  }

  /** Direction the nose points on the map; +Z turned by this. */
  get heading(): number {
    const q = this.turnNow;
    return Math.atan2(2 * (q.x * q.z + q.w * q.y), 1 - 2 * (q.x * q.x + q.y * q.y));
  }

  /** Called after every physics step. */
  tick(drive: Drive): void {
    this.before = this.now;
    this.turnBefore = this.turnNow;
    const solid = this.physics.solidAt(this.now.x, this.now.z);
    if (this.body.isEnabled() !== solid) for (const b of [this.body, this.trailer?.body]) b?.setEnabled(solid);
    this.moved = false;
    if (!solid) return;

    const edge = HALF_MAP - 5;
    const p = this.physics.global(this.body.translation());
    if (Math.abs(p.x) > edge || Math.abs(p.z) > edge) {
      p.x = Math.min(edge, Math.max(-edge, p.x));
      p.z = Math.min(edge, Math.max(-edge, p.z));
      this.body.setTranslation(this.physics.local(p), true);
      this.body.setLinvel({ x: 0, y: 0, z: 0 }, true);
    }
    this.now = p;
    const q = this.body.rotation();
    this.turnNow = { x: q.x, y: q.y, z: q.z, w: q.w };
    this.moved = Math.hypot(p.x - this.before.x, p.y - this.before.y, p.z - this.before.z) > 0.002;

    this.feeler.tick(this, this.now, this.turnNow, TICK);
    this.damage.step(TICK, this.feeler.motion);
    const v = this.body.linvel();
    const forward = { x: 2 * (q.x * q.z + q.w * q.y), y: 2 * (q.y * q.z - q.w * q.x), z: 1 - 2 * (q.x * q.x + q.y * q.y) };
    this.speed = v.x * forward.x + v.y * forward.y + v.z * forward.z;
    const pedals = this.driven ? { ...drive } : { throttle: 0, steer: 0, handbrake: true };
    // First it stops, and only then goes backwards: so one can stop on the spot with the pedal down.
    this.waits = pedals.throttle < 0 ? (this.speed > 0.7 ? WAIT : this.waits - TICK) : 0;
    if (this.waits > 0 && this.speed < 0.7) pedals.throttle = 0;
    const rolling = this.control(pedals);
    this.vehicle.updateVehicle(TICK, undefined, NO_PARTS, (c) => ![this.body.handle, this.trailer?.body.handle ?? -1].includes(c.parent()?.handle ?? -2) && !this.physics.isPlayer(c));
    if (rolling) this.hold(pedals);
    else this.scrub.fill(0);
    const slowing = pedals.throttle * this.speed < 0 || pedals.handbrake || !rolling;
    this.trailer?.tick(slowing ? this.spec.handling.brakes : 0.15, this.body);
    this.grounded = [0, 1, 2, 3].some((i) => this.vehicle.wheelIsInContact(i));
    this.wheels.forEach((w, i) => {
      w.drop = this.vehicle.wheelSuspensionLength(i) ?? REST;
      w.steer = this.vehicle.wheelSteering(i) ?? 0;
      if (!rolling) this.turning[i] = this.speed;
      w.spin = (w.spin + (this.turning[i] * TICK) / this.spec.hubs[i][1]) % (2 * Math.PI);
    });
  }

  /** Sets wheels and water; says whether the tyres are to do the work, rather than the brakes holding a standing car. */
  private control({ throttle, steer, handbrake }: Drive): boolean {
    const pace = Math.abs(this.speed);
    const deep = Math.min(1, waterOver(this.now.x, this.now.y, this.now.z) - this.now.y + CRATE_SIZE / 2);
    this.body.setGravityScale(deep > 0 ? 1 - deep * 1.4 : 1, true);
    this.body.setLinearDamping(deep > 0 ? 1.2 : 0.01);
    this.wet = deep > 0;
    // In reverse gear from the moment the car stops with the pedal still down.
    this.reversing = this.driven && (this.speed < -0.3 || (throttle < 0 && this.speed < 0.7));

    this.aim(steer);
    const v = this.body.linvel();
    const rolling = this.driven && (throttle !== 0 || Math.hypot(v.x, v.z) > 0.8);
    for (let i = 0; i < 4; i++) {
      this.vehicle.setWheelSteering(i, i < 2 ? this.steer : 0);
      this.vehicle.setWheelBrake(i, rolling ? 0 : ((handbrake ? HANDBRAKE : pace < 0.5 ? 4 : 2) * this.spec.mass * TICK) / 4);
      this.vehicle.setWheelFrictionSlip(i, rolling ? 0 : 1.6);
    }
    return rolling;
  }

  /** Turns the front wheels: as far as they hold best in a corner, and into the slide by themselves when the tail comes round. */
  private aim(steer: number): void {
    const { hubs, handling } = this.spec;
    const long = hubs[0][2] - hubs[2][2];
    const [v, w] = [this.body.linvel(), this.body.angvel()];
    const h = this.heading;
    const aside = v.x * Math.cos(h) - v.z * Math.sin(h);
    const pace = Math.hypot(this.speed, aside);
    this.drifting = this.speed > 4 ? Math.atan2(aside, this.speed) : 0;
    // How firmly a corner can be taken at this speed, and the bit of slip that takes.
    const limit = Math.min(handling.lock, Math.atan((long * handling.grip * HOLD * G) / Math.max(1, pace * pace)) + BEST);
    const goes = Math.atan2(aside + w.y * long * (1 - handling.nose), Math.max(4, this.speed));
    const t = this.speed > 4 ? Math.min(1, Math.max(0, (Math.abs(this.drifting) - 0.12) / 0.16)) : 0;
    // A tap turns gently; held down, the wheel goes all the way.
    this.meant = steer === 0 || steer * this.steer < 0 ? 0 : Math.min(1, this.meant + TICK / 0.4);
    const firm = 0.6 + 0.4 * this.meant;
    const want = Math.min(handling.lock, Math.max(-handling.lock, steer * firm * limit * (1 - t) + (goes + steer * BEST * 1.2) * t));
    const rate = (Math.max(limit, Math.abs(want)) / handling.quick) * (Math.abs(want) < Math.abs(this.steer) ? 2.2 : 1) * TICK;
    this.steer += Math.min(rate, Math.max(-rate, want - this.steer));
  }

  /** What the four tyres do to the car. */
  private hold({ throttle, steer, handbrake }: Drive): void {
    const { mass, handling, top, pull, power } = this.spec;
    const [v, w, middle] = [this.body.linvel(), this.body.angvel(), this.body.worldCom()];
    const pace = Math.abs(this.speed);
    const against = throttle * this.speed < 0 && pace > 0.7;
    const fastest = throttle < 0 ? REVERSE_SPEED : top;
    const engine = this.wet || against ? 0 : throttle * mass * Math.min(pull, power / Math.max(1, pace)) * Math.max(0, 1 - (this.speed / fastest) ** 4);
    const slowing = (against ? handling.brakes * STOPS * Math.abs(throttle) : throttle === 0 ? COAST : 0.1) * mass;
    const press = 1 + handling.wing * (pace / 100) ** 2;
    const sliding = Math.abs(this.drifting) > 0.14;
    // On the power and steering on into the slide: the driver wants to keep it.
    const held = sliding && throttle > 0.3 && steer * this.drifting < 0;
    let touching = 0;
    for (let i = 0; i < 4; i++) {
      const load = this.vehicle.wheelIsInContact(i) ? (this.vehicle.wheelSuspensionForce(i) ?? 0) : 0;
      const [at, up] = [this.vehicle.wheelContactPoint(i), this.vehicle.wheelContactNormal(i)];
      if (load <= 0 || !at || !up) {
        this.scrub[i] = 0;
        continue;
      }
      touching++;
      const back = i > 1;
      const h = this.heading + (back ? 0 : this.steer);
      // Along the road and to its left, whichever way the road leans.
      const f = { x: Math.sin(h), y: 0, z: Math.cos(h) };
      const lift = f.x * up.x + f.z * up.z;
      f.x -= up.x * lift; f.y -= up.y * lift; f.z -= up.z * lift;
      const l = { x: up.y * f.z - up.z * f.y, y: up.z * f.x - up.x * f.z, z: up.x * f.y - up.y * f.x };
      const r = { x: at.x - middle.x, y: at.y - middle.y, z: at.z - middle.z };
      const u = { x: v.x + w.y * r.z - w.z * r.y, y: v.y + w.z * r.x - w.x * r.z, z: v.z + w.x * r.y - w.y * r.x };
      const along = u.x * f.x + u.y * f.y + u.z * f.z;
      const aside = u.x * l.x + u.y * l.y + u.z * l.z;
      const most = load * handling.grip * HOLD * press * (back ? handling.tail * (held ? 0.88 : REAR) : 1);
      const grips = most * ALONG;
      // No tyre can do more than bring its share of the car to rest.
      const rest = ((load / G) * 0.7) / TICK;
      let [push, hold, scrub] = [0, 0, 0];
      if (handbrake && back) {
        const speed = Math.hypot(along, aside) || 1;
        if (steer === 0 && !sliding) {
          // Locked and straight on: it just slides to a stop.
          const drag = Math.min(most * 0.9, rest * speed);
          [push, hold] = [(-along / speed) * drag, (-aside / speed) * drag];
        } else {
          // In a bend the tail lets go, but the car keeps its speed; power goes on turning the back wheels.
          push = Math.max(0, engine * 0.4) - Math.sign(along) * Math.min(most * 0.1, rest * Math.abs(along));
          hold = -Math.sign(aside) * Math.min(most * 0.66 * sideways(Math.atan2(aside, Math.abs(along) + 0.6), handling.slide), rest * Math.abs(aside));
        }
        scrub = Math.min(1, speed / 6);
        this.turning[i] = throttle > 0 ? along + 8 : 0;
      } else {
        // With power on all four, most of it goes to the back while drifting.
        const front = handling.front * (held ? 0.25 : 1);
        const share = back ? (1 - front) / 2 : front / 2;
        const pulls = handbrake ? 0 : engine * share;
        const brake = handbrake && steer === 0 && !sliding ? handling.brakes * mass : slowing;
        const stops = Math.min((brake * load) / (mass * G), rest * Math.abs(along)) * Math.sign(along);
        let used = (pulls - stops) / grips;
        // Electronics keep the wheels just short of spinning, unless one is drifting on purpose.
        const cap = against ? 0.95 : sliding ? 0.93 : (handling.aids ? 0.92 : 0.97) * (1 - Math.abs(steer) * (handling.aids ? 0.55 : 0.5));
        const spins = Math.max(0, Math.abs(pulls / grips) - 1) * Number(!handling.aids || sliding);
        used = Math.min(cap, Math.max(-cap, used));
        push = used * grips;
        const slip = Math.atan2(aside, Math.abs(along) + 0.6);
        hold = -Math.sign(aside) * Math.min(most * sideways(slip, back ? handling.slide : 0.92) * left(used), rest * Math.abs(aside));
        scrub = pace > 3 || spins ? Math.min(1, Math.max(0, (Math.abs(slip) - BEST * 1.15) * 3) + Math.min(0.8, spins * 2)) : 0;
        // Pulling away hard and going very fast smoke as well.
        if (back && throttle > 0.9 && !this.trailer) scrub = Math.max(scrub, 0.9 * (1 - pace / 10), Math.min(0.42, (pace - 44) / 30));
        const tread = along + Math.sign(pulls) * Math.min(9, spins * 14);
        this.turning[i] += (tread - this.turning[i]) * 0.3;
      }
      this.scrub[i] = scrub;
      const k = TICK;
      // Pushing sideways nearer the height of the weight keeps the car from leaning too far.
      const high = (middle.y - at.y) * (1 - handling.lean);
      this.body.applyImpulseAtPoint({ x: f.x * push * k, y: f.y * push * k, z: f.z * push * k }, at, true);
      this.body.applyImpulseAtPoint({ x: l.x * hold * k, y: l.y * hold * k, z: l.z * hold * k }, { x: at.x + up.x * high, y: at.y + up.y * high, z: at.z + up.z * high }, true);
    }
    if (touching > 2 && pace > 4) this.steady(steer, handbrake, pace);
  }

  /** Catches the car before a slide becomes a spin, and calms it once the wheel is let go. */
  private steady(steer: number, handbrake: boolean, pace: number): void {
    const w = this.body.angvel();
    const far = Math.abs(this.drifting) - this.spec.handling.drift * (handbrake ? 1.25 : 1);
    // Turning on into the slide makes it worse.
    const worse = w.y * this.drifting < 0;
    if (handbrake && (steer !== 0 || Math.abs(this.drifting) > 0.14) && pace > 6) {
      // The tail is brought round as far as this car drifts best and kept there, for as long as handbrake and wheel are held.
      const { drift, grip } = this.spec.handling;
      const round = (steer * grip * HOLD * G * 0.85) / Math.max(8, pace);
      const want = round + 3.6 * (this.drifting + steer * Math.min(0.68, drift * 0.9));
      this.body.setAngvel({ x: w.x, y: w.y + (want - w.y) * 7 * TICK, z: w.z }, true);
      return;
    }
    let calm = steer === 0 && !handbrake ? 3.5 : 0;
    if (far > -0.2 && worse) calm += Math.min(1, (far + 0.2) / 0.3) * 9;
    if (calm) this.body.setAngvel({ x: w.x, y: w.y * (1 - Math.min(0.5, calm * TICK)), z: w.z }, true);
  }
}
