import RAPIER from '@dimforge/rapier3d-compat';
import { BLOCK_SEGMENTS, BLOCK_SIZE, HALF_MAP } from '../config.ts';
import type { FloatingOrigin } from '../engine/FloatingOrigin.ts';
import type { TileData } from '../world/buildTile.ts';
import { waterAt } from '../world/land.ts';
import { tunnelAt } from '../world/lines.ts';
import { surfaceAt } from '../world/terrain.ts';
import type { Damage } from '../cars/damage.ts';
import { Car, type Drive, type Turn } from './Car.ts';
import { type Crash, NO_PARTS } from './crash.ts';
import type { Spot } from './roadSpot.ts';

export const TICK = 1 / 60;
/** At most this many ticks a frame: a slow computer gets slow motion, not a growing backlog. */
const MAX_TICKS = 4;
const GRAVITY = 9.81;
const TERMINAL = 55;
/** Blocks this close to the player are solid, and dropped again a little further out. */
const SOLID_RANGE = 200;
const KEEP_RANGE = 400;
const CRATE_RANGE = 1_000;
export const CRATE_SIZE = 1;
export const MAX_CRATES = 40;

const RADIUS = 0.3;
const HALF_HEIGHT = 0.6;
/** From the middle of the player's capsule down to the feet, and up to the eyes. */
const FEET = RADIUS + HALF_HEIGHT;
const EYES = 0.75;
const WALK = 3;
const RUN = 8;
const JUMP = 4.6;
/** Water comes up to here on a floating player, measured from the feet. */
const FLOAT = 1.3;

export type SolidTile = Pick<TileData, 'positions' | 'index' | 'boxes' | 'roads'>;
/** Finds the finest tile for a block, if it has been generated. */
export type FindTile = (ix: number, iz: number) => SolidTile | undefined;
/** Wanted walking direction in world X and Z, no longer than 1. */
export interface Wish { x: number; z: number; run: boolean; jump: boolean }

export interface Point { x: number; y: number; z: number }
interface Block { ix: number; iz: number; body: RAPIER.RigidBody }
export interface Crate { body: RAPIER.RigidBody; before: Point; now: Point }

/** Ground triangles without the skirt, which only hides gaps and is not a real surface. */
function groundTriangles(index: ArrayLike<number>): Uint32Array {
  const inner = (BLOCK_SEGMENTS + 1) ** 2;
  const out: number[] = [];
  for (let i = 0; i < index.length; i += 3) {
    if (index[i] < inner && index[i + 1] < inner && index[i + 2] < inner) out.push(index[i], index[i + 1], index[i + 2]);
  }
  return new Uint32Array(out);
}

/** Water level that applies at a point; tunnels are dry however deep they run. */
export function waterOver(x: number, y: number, z: number): number {
  return Number.isNaN(tunnelAt(x, y + 0.5, z)) ? Math.max(0, waterAt(x, z) || 0) : -Infinity;
}

const mix = (a: number, b: number, t: number) => a + (b - a) * t;

/**
 * Rapier works in 32-bit floats, so like the scene it runs relative to the floating origin:
 * whenever the origin moves, every body moves the other way by the same whole number of blocks.
 */
export class Physics {
  readonly crates: Crate[] = [];
  readonly blocks = new Map<string, Block>();
  car: Car | null = null;
  /** Run before every step, for things that move by their own rules. */
  readonly beforeTick: (() => void)[] = [];
  readonly afterTick: (() => void)[] = [];
  /** Run at the very end of every step, when everything is in its new place. */
  readonly ticked: (() => void)[] = [];
  /** Told about every blow a car gets, and about scraping. */
  readonly onCrash: ((c: Crash) => void)[] = [];
  /** Where the player is; the world is solid around here. */
  focus: Point = { x: 0, y: 0, z: 0 };
  walking = false;
  grounded = false;
  /** Goes up on every tick in which a crate or the car moved. */
  moves = 0;
  /** Steps still to come in this picture, with the present one. */
  private left = 1;
  /** How far the drawn moment lies between the last two ticks. */
  blend = 0;

  readonly world: RAPIER.World;
  private readonly origin: FloatingOrigin;
  private readonly flat: Uint32Array;
  private readonly body: RAPIER.RigidBody;
  private readonly capsule: RAPIER.Collider;
  private readonly controller: RAPIER.KinematicCharacterController;
  private before: Point = { x: 0, y: 0, z: 0 };
  private now: Point = { x: 0, y: 0, z: 0 };
  private landing: Point | null = null;
  private fall = 0;
  private pace = { x: 0, z: 0 };
  private time = 0;
  private originX: number;
  private originZ: number;

  static async create(origin: FloatingOrigin, groundIndex: ArrayLike<number>): Promise<Physics> {
    await RAPIER.init();
    return new Physics(origin, groundIndex);
  }

  private constructor(origin: FloatingOrigin, groundIndex: ArrayLike<number>) {
    this.origin = origin;
    this.originX = origin.x;
    this.originZ = origin.z;
    this.flat = groundTriangles(groundIndex);
    this.world = new RAPIER.World({ x: 0, y: -GRAVITY, z: 0 });
    this.world.timestep = TICK;
    this.body = this.world.createRigidBody(RAPIER.RigidBodyDesc.kinematicPositionBased());
    this.capsule = this.world.createCollider(RAPIER.ColliderDesc.capsule(HALF_HEIGHT, RADIUS), this.body);
    this.body.setEnabled(false);
    this.controller = this.world.createCharacterController(0.02);
    this.controller.enableAutostep(0.45, 0.2, false);
    this.controller.enableSnapToGround(0.4);
    this.controller.setMaxSlopeClimbAngle((50 * Math.PI) / 180);
    this.controller.setMinSlopeSlideAngle((55 * Math.PI) / 180);
    this.controller.setApplyImpulsesToDynamicBodies(true);
    this.controller.setCharacterMass(80);
    origin.onShift(() => this.shift());
  }

  private shift(): void {
    const dx = this.originX - this.origin.x;
    const dz = this.originZ - this.origin.z;
    this.originX = this.origin.x;
    this.originZ = this.origin.z;
    this.world.forEachRigidBody((b) => {
      if (b === this.body) return;
      const p = b.translation();
      b.setTranslation({ x: p.x + dx, y: p.y, z: p.z + dz }, false);
    });
    this.settle();
  }

  /** Puts the player's body exactly where the player is, without sweeping it there. */
  private settle(): void {
    const p = this.local(this.now);
    this.body.setTranslation(p, false);
    this.body.setNextKinematicTranslation(p);
  }

  local(p: Point): Point {
    return { x: p.x - this.originX, y: p.y, z: p.z - this.originZ };
  }

  global(p: Point): Point {
    return { x: p.x + this.originX, y: p.y, z: p.z + this.originZ };
  }

  /**
   * Moves a thing that goes its own way towards where it is by the end of this picture, evenly over the steps left.
   * All in one step it would hit whatever it touches many times too fast.
   */
  glide(body: RAPIER.RigidBody, to: Point, turn: Turn): void {
    const p = body.translation();
    const share = Math.hypot(to.x - p.x, to.y - p.y, to.z - p.z) > 12 ? 1 : 1 / this.left;
    body.setNextKinematicTranslation({ x: p.x + (to.x - p.x) * share, y: p.y + (to.y - p.y) * share, z: p.z + (to.z - p.z) * share });
    const q = body.rotation();
    const same = q.x * turn.x + q.y * turn.y + q.z * turn.z + q.w * turn.w < 0 ? -1 : 1;
    const [x, y, z, w] = (['x', 'y', 'z', 'w'] as const).map((k) => q[k] + (turn[k] * same - q[k]) * share);
    const n = Math.hypot(x, y, z, w) || 1;
    body.setNextKinematicRotation({ x: x / n, y: y / n, z: z / n, w: w / n });
  }

  isPlayer(c: RAPIER.Collider): boolean {
    return c.handle === this.capsule.handle;
  }

  solidAt(x: number, z: number): boolean {
    return this.blocks.has(`${Math.floor(x / BLOCK_SIZE)}/${Math.floor(z / BLOCK_SIZE)}`);
  }

  /** Starts walking: the player lands on whatever is below this point once it is solid. */
  land(x: number, y: number, z: number): void {
    this.walking = true;
    this.grounded = false;
    this.landing = { x, y, z };
    this.fall = 0;
    this.pace = { x: 0, z: 0 };
    this.body.setEnabled(false);
  }

  stop(): void {
    this.walking = false;
    this.landing = null;
    this.body.setEnabled(false);
  }

  get waiting(): boolean {
    return this.landing !== null;
  }

  /** The player's eyes at the drawn moment, in world coordinates, or null when not on foot yet. */
  eyes(): Point | null {
    if (!this.walking || this.landing) return null;
    const [a, b, t] = [this.before, this.now, this.blend];
    return { x: mix(a.x, b.x, t), y: mix(a.y, b.y, t) + EYES, z: mix(a.z, b.z, t) };
  }

  /** Gets in the car, first bringing it to `spot` if one is given. Another model takes the place of the old car. */
  getIn(spot: Spot | null, kind: { model: number; paint: number; damage?: Damage } = this.car ?? { model: 0, paint: 0 }): void {
    this.stop();
    if (this.car && this.car.model !== kind.model) {
      this.car.dispose();
      this.car = null;
    }
    if (!this.car) this.car = new Car(this, spot!, kind);
    else if (spot) this.car.place(spot);
    this.car.paint = kind.paint;
    // A car brought to a new place comes repaired; one taken over is as it was.
    if (kind !== this.car && kind.damage) this.car.damage = kind.damage;
    this.car.driven = true;
  }

  /** The player's car is no more. */
  dropCar(): void {
    this.car?.dispose();
    this.car = null;
  }

  /** Gets out beside the car, on whichever side is free, or on its roof if neither is. Returns where. */
  getOut(): Point {
    const car = this.car!;
    car.driven = false;
    const { x, y, z } = car.now;
    const left = { x: Math.cos(car.heading), y: 0, z: -Math.sin(car.heading) };
    for (const side of [1, -1]) {
      const way = { x: left.x * side, y: 0, z: left.z * side };
      if (this.reach({ x, y: y + 0.6, z }, way, 2.8) >= 2.8) return { x: x + way.x * 2.2, y: y + 0.9, z: z + way.z * 2.2 };
    }
    return { x, y: y + 2, z };
  }

  /** How far one can go in a direction, up to `max`, before something other than the car is in the way. */
  reach(from: Point, way: Point, max: number): number {
    const hit = this.world.castRay(new RAPIER.Ray(this.local(from), way), max, true, undefined, NO_PARTS, undefined, this.car?.body);
    return hit ? hit.timeOfImpact : max;
  }

  throwCrate(from: Point, velocity: Point): void {
    if (this.crates.length >= MAX_CRATES) this.world.removeRigidBody(this.crates.shift()!.body);
    const p = this.local(from);
    const body = this.world.createRigidBody(
      RAPIER.RigidBodyDesc.dynamic().setTranslation(p.x, p.y, p.z).setLinvel(velocity.x, velocity.y, velocity.z).setCcdEnabled(true),
    );
    const half = CRATE_SIZE / 2;
    this.world.createCollider(RAPIER.ColliderDesc.cuboid(half, half, half).setDensity(60).setFriction(0.7).setRestitution(0.1), body);
    this.crates.push({ body, before: { ...from }, now: { ...from } });
  }

  /** The pressure wave of an explosion: throws the player, the player's car and crates away from it. */
  blast(at: Point, reach: number): void {
    const push = (p: Point) => {
      const [dx, dz] = [p.x - at.x, p.z - at.z];
      const d = Math.hypot(dx, dz);
      const power = Math.abs(p.y - at.y) < 15 ? Math.max(0, 1 - d / reach) : 0;
      return { power, x: (dx / (d || 1)) * power, z: (dz / (d || 1)) * power };
    };
    const bodies = this.crates.map((c) => ({ body: c.body, now: c.now, light: 1.5 }));
    if (this.car) bodies.push({ body: this.car.body, now: this.car.now, light: 1 });
    for (const { body, now, light } of bodies) {
      const { power, x, z } = push(now);
      if (!power || !body.isEnabled()) continue;
      const v = body.linvel();
      body.setLinvel({ x: v.x * 0.3 + x * 20 * light, y: 2 + 9 * power * light, z: v.z * 0.3 + z * 20 * light }, true);
      body.setAngvel({ x: z * 5, y: power * 1.5, z: -x * 5 }, true);
      if (body === this.car?.body) this.car.blown(at, power);
    }
    const { power, x, z } = push(this.now);
    if (this.walking && !this.landing && power) {
      this.fall = 2 + 7 * power;
      this.grounded = false;
      this.pace = { x: x * 24, z: z * 24 };
    }
  }

  /** `at` is the viewer; blocks around it are kept solid. */
  update(dt: number, at: Point, find: FindTile, wish: Wish, drive: Drive = { throttle: 0, steer: 0, handbrake: false }): void {
    this.focus = { x: at.x, y: at.y, z: at.z };
    this.stream(at, find);
    this.time += Math.min(dt, MAX_TICKS * TICK);
    // Never carry over more than one frame's worth, whatever happened before.
    this.left = Math.max(1, Math.floor(this.time / TICK));
    while (this.time >= TICK) {
      this.time -= TICK;
      this.tick(wish, drive);
      this.left = Math.max(1, this.left - 1);
    }
    this.blend = this.time / TICK;
  }

  private stream(at: Point, find: FindTile): void {
    const gap = (ix: number, iz: number) => Math.hypot(
      Math.max(ix * BLOCK_SIZE - at.x, 0, at.x - (ix + 1) * BLOCK_SIZE),
      Math.max(iz * BLOCK_SIZE - at.z, 0, at.z - (iz + 1) * BLOCK_SIZE),
    );
    for (const [key, b] of this.blocks) {
      if (gap(b.ix, b.iz) <= KEEP_RANGE) continue;
      this.world.removeRigidBody(b.body);
      this.blocks.delete(key);
    }
    // Nearest first and only one a frame, to keep the frame rate even.
    const cx = Math.floor(at.x / BLOCK_SIZE);
    const cz = Math.floor(at.z / BLOCK_SIZE);
    let best: { ix: number; iz: number; tile: SolidTile; gap: number } | null = null;
    for (let iz = cz - 1; iz <= cz + 1; iz++) {
      for (let ix = cx - 1; ix <= cx + 1; ix++) {
        const d = gap(ix, iz);
        if (d > SOLID_RANGE || (best && best.gap <= d) || this.blocks.has(`${ix}/${iz}`)) continue;
        const tile = find(ix, iz);
        if (tile) best = { ix, iz, tile, gap: d };
      }
    }
    if (best) this.addBlock(best.ix, best.iz, best.tile);
  }

  private addBlock(ix: number, iz: number, tile: SolidTile): void {
    const body = this.world.createRigidBody(
      RAPIER.RigidBodyDesc.fixed().setTranslation(ix * BLOCK_SIZE - this.originX, 0, iz * BLOCK_SIZE - this.originZ),
    );
    const add = (desc: RAPIER.ColliderDesc) => this.world.createCollider(desc.setFriction(0.8), body);
    add(RAPIER.ColliderDesc.trimesh(tile.positions, tile.index ? groundTriangles(tile.index) : this.flat));
    if (tile.roads) add(RAPIER.ColliderDesc.trimesh(tile.roads.positions, tile.roads.index));
    const b = tile.boxes;
    for (let i = 0; b && i < b.length; i += 6) {
      add(RAPIER.ColliderDesc.cuboid((b[i + 3] - b[i]) / 2, (b[i + 4] - b[i + 1]) / 2, (b[i + 5] - b[i + 2]) / 2)
        .setTranslation((b[i] + b[i + 3]) / 2, (b[i + 1] + b[i + 4]) / 2, (b[i + 2] + b[i + 5]) / 2));
    }
    this.blocks.set(`${ix}/${iz}`, { ix, iz, body });
  }

  private tick(wish: Wish, drive: Drive): void {
    // Rapier learns about new, removed and shifted bodies in step(), so the player moves after it.
    this.move(wish, drive);
    for (const run of this.ticked) run();
  }

  private move(wish: Wish, drive: Drive): void {
    for (const run of this.beforeTick) run();
    this.world.step();
    for (const run of this.afterTick) run();
    this.moveCrates();
    this.car?.tick(drive);
    if (this.car?.moved) this.moves++;
    if (!this.walking) return;
    if (this.landing) this.tryLanding(this.landing);
    else this.movePlayer(wish);
  }

  private tryLanding(at: Point): void {
    if (!this.solidAt(at.x, at.z)) return;
    const drop = (y: number) => this.world.castRay(new RAPIER.Ray(this.local({ ...at, y }), { x: 0, y: -1, z: 0 }), 5_000, true, undefined, NO_PARTS);
    let from = at.y;
    let hit = drop(from);
    // Inside a building, or already below ground: come down from above instead.
    if (!hit || hit.timeOfImpact === 0) {
      from = surfaceAt(at.x, at.z) + 500;
      hit = drop(from);
    }
    if (!hit) return;
    const ground = from - hit.timeOfImpact;
    // Over water, start at the surface rather than on the bed.
    this.now = { x: at.x, y: Math.max(ground + 0.05, waterOver(at.x, ground, at.z) - FLOAT) + FEET, z: at.z };
    this.before = { ...this.now };
    this.landing = null;
    this.settle();
    this.body.setEnabled(true);
  }

  private movePlayer(wish: Wish): void {
    this.before = this.now;
    // The world ahead may still be loading: wait rather than fall through it.
    if (!this.solidAt(this.now.x, this.now.z)) return;

    const speed = wish.run ? RUN : WALK;
    const grip = this.grounded ? 0.25 : 0.05;
    this.pace.x += (wish.x * speed - this.pace.x) * grip;
    this.pace.z += (wish.z * speed - this.pace.z) * grip;

    const feet = this.now.y - FEET;
    const depth = waterOver(this.now.x, feet, this.now.z) - feet;
    if (depth > FLOAT - 0.1) {
      // Afloat: bob gently at the surface, and let a jump reach a low bank.
      this.fall = wish.jump && depth < FLOAT + 0.2 ? JUMP * 0.7 : mix(this.fall, Math.min(2, (depth - FLOAT) * 3), 0.15);
    } else if (this.grounded) this.fall = wish.jump ? JUMP : 0;
    this.fall = Math.max(-TERMINAL, this.fall - (depth > FLOAT - 0.1 ? 0 : GRAVITY * TICK));

    // On the ground, snapping holds the player down; pushing into the floor as well makes Rapier catch on it.
    const resting = this.grounded && this.fall <= 0;
    const want = { x: this.pace.x * TICK, y: resting ? 0 : this.fall * TICK, z: this.pace.z * TICK };
    if (this.fall > 0) this.controller.disableSnapToGround();
    else this.controller.enableSnapToGround(0.4);
    this.controller.computeColliderMovement(this.capsule, want, undefined, NO_PARTS);
    let got = this.controller.computedMovement();
    let grounded = this.controller.computedGrounded();
    const along = (m: Point) => m.x * want.x + m.z * want.z;
    const full = along(want);
    if (resting && full > 1e-6 && along(got) < full * 0.95) {
      // Rapier sometimes catches on flat ground. Lifted a little it does not, while a real wall still blocks.
      this.controller.computeColliderMovement(this.capsule, { ...want, y: 0.01 }, undefined, NO_PARTS);
      const again = this.controller.computedMovement();
      if (along(again) > along(got) + full * 0.02) {
        got = again;
        grounded = true;
      }
    }
    this.grounded = grounded && this.fall <= 0;
    if (this.fall > 0 && got.y < want.y * 0.5) this.fall = 0; // hit a ceiling

    const edge = HALF_MAP - 1;
    this.now = {
      x: Math.min(edge, Math.max(-edge, this.now.x + got.x)),
      y: this.now.y + got.y,
      z: Math.min(edge, Math.max(-edge, this.now.z + got.z)),
    };
    this.body.setNextKinematicTranslation(this.local(this.now));
  }

  private moveCrates(): void {
    let moved = false;
    for (let i = this.crates.length - 1; i >= 0; i--) {
      const crate = this.crates[i];
      const { body } = crate;
      const p = body.translation();
      crate.before = crate.now;
      crate.now = { x: p.x + this.originX, y: p.y, z: p.z + this.originZ };
      const solid = this.solidAt(crate.now.x, crate.now.z);
      if (body.isEnabled() !== solid) body.setEnabled(solid);
      if (!solid) continue;
      if (body.isSleeping()) continue;
      moved = true;
      const deep = Math.min(1, waterOver(crate.now.x, p.y, crate.now.z) - p.y + CRATE_SIZE / 2);
      body.setGravityScale(deep > 0 ? 1 - deep * 1.6 : 1, false);
      body.setLinearDamping(deep > 0 ? 1.5 : 0);
      body.setAngularDamping(deep > 0 ? 1.5 : 0.2);
    }
    if (moved) this.moves++;
  }

  /** Forgets crates left far behind. */
  tidy(at: Point): void {
    for (let i = this.crates.length - 1; i >= 0; i--) {
      const { now, body } = this.crates[i];
      if (Math.hypot(now.x - at.x, now.z - at.z) < CRATE_RANGE) continue;
      this.world.removeRigidBody(body);
      this.crates.splice(i, 1);
    }
  }
}
