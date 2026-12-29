import RAPIER from '@dimforge/rapier3d-compat';
import { RIG } from '../traffic/rig.ts';
import type { Turn } from './Car.ts';
import { NO_PARTS, plus, rotate } from './crash.ts';
import { type Physics, type Point, TICK } from './Physics.ts';
import { HOLD, left, sideways } from './tyres.ts';

const G = 9.81;
/** In kg, with a full tank. */
export const TRAILER_MASS = 11_000;
const GRIP = 0.62;
const SPRINGS = 34;
const REST = 0.3;
/** Height of the coupling above the road. */
const COUPLED = 1.1;
const MIDDLE = (RIG.front - RIG.back) / 2;

/** Gives a body the outline of one half of a tanker truck. `clear` is the height left free above the road. */
export function rigShape(world: RAPIER.World, body: RAPIER.RigidBody, half: 'front' | 'trailer', clear = 0.05): void {
  const box = (hx: number, y0: number, y1: number, z0: number, z1: number) => world.createCollider(
    RAPIER.ColliderDesc.cuboid(hx, (y1 - y0) / 2, (z1 - z0) / 2).setTranslation(0, (y0 + y1) / 2, (z0 + z1) / 2).setDensity(0).setFriction(0.5), body);
  if (half === 'front') {
    box(1.15, clear, 1.9, -0.8, RIG.nose);
    box(1.05, 1.9, 3, -0.8, 0.9);
    box(1.15, clear, 1.05, -4, -0.8);
  } else {
    box(1.2, 1.2, 3.4, -RIG.back + 0.2, RIG.front);
    box(1.2, clear, 1.2, -RIG.back + 0.2, -7);
  }
}

/** The tank behind the truck the player drives: hung on by its coupling, on wheels of its own. Its place is that of the coupling, on the road. */
export class Trailer {
  before: Point = { x: 0, y: 0, z: 0 };
  now: Point = { x: 0, y: 0, z: 0 };
  turnBefore: Turn = { x: 0, y: 0, z: 0, w: 1 };
  turnNow: Turn = { x: 0, y: 0, z: 0, w: 1 };
  readonly body: RAPIER.RigidBody;
  private readonly physics: Physics;
  private readonly vehicle: RAPIER.DynamicRayCastVehicleController;

  constructor(physics: Physics, front: RAPIER.RigidBody, ride: number) {
    this.physics = physics;
    const m = TRAILER_MASS;
    this.body = physics.world.createRigidBody(RAPIER.RigidBodyDesc.dynamic()
      .setAdditionalMassProperties(m, { x: 0, y: 0.95, z: MIDDLE - 0.6 }, { x: m * 9, y: m * 9, z: m * 1 }, { x: 0, y: 0, z: 0, w: 1 })
      .setAngularDamping(0.5).setCcdEnabled(true).setCanSleep(false));
    rigShape(physics.world, this.body, 'trailer', 0.45);
    this.vehicle = physics.world.createVehicleController(this.body);
    this.vehicle.indexUpAxis = 1;
    this.vehicle.setIndexForwardAxis = 2;
    [...RIG.trailerAxles].flatMap((z) => [1, -1].map((s) => [s, z])).forEach(([s, z], i) => {
      this.vehicle.addWheel({ x: s * 0.95, y: RIG.wheel + REST, z }, { x: 0, y: -1, z: 0 }, { x: -1, y: 0, z: 0 }, REST + (G * 0.7) / 4 / SPRINGS, RIG.wheel);
      this.vehicle.setWheelSuspensionStiffness(i, SPRINGS);
      this.vehicle.setWheelSuspensionCompression(i, 3.6);
      this.vehicle.setWheelSuspensionRelaxation(i, 4.6);
      this.vehicle.setWheelMaxSuspensionTravel(i, 0.25);
      this.vehicle.setWheelMaxSuspensionForce(i, m * 40);
      this.vehicle.setWheelFrictionSlip(i, 0);
    });
    const joint = physics.world.createImpulseJoint(RAPIER.JointData.spherical({ x: 0, y: COUPLED - ride, z: -RIG.coupling }, { x: 0, y: COUPLED, z: 0 }), front, this.body, true);
    joint.setContactsEnabled(false);
  }

  /** Puts it behind the front half, which stands on the road at `at` and faces `ahead`. */
  place(at: Point, ahead: number, heading: number): void {
    this.now = this.before = { x: at.x - Math.sin(ahead) * RIG.coupling, y: at.y + 0.15, z: at.z - Math.cos(ahead) * RIG.coupling };
    this.turnNow = this.turnBefore = { x: 0, y: Math.sin(heading / 2), z: 0, w: Math.cos(heading / 2) };
    this.body.setTranslation(this.physics.local(this.now), true);
    this.body.setRotation(this.turnNow, true);
    this.body.setLinvel({ x: 0, y: 0, z: 0 }, true);
    this.body.setAngvel({ x: 0, y: 0, z: 0 }, true);
  }

  dispose(): void {
    this.physics.world.removeVehicleController(this.vehicle);
    this.physics.world.removeRigidBody(this.body);
  }

  /** After every step. `brake` is in m/s². */
  tick(brake: number, front: RAPIER.RigidBody): void {
    this.before = this.now;
    this.turnBefore = this.turnNow;
    this.now = this.physics.global(this.body.translation());
    const q = this.body.rotation();
    this.turnNow = { x: q.x, y: q.y, z: q.z, w: q.w };
    this.vehicle.updateVehicle(TICK, undefined, NO_PARTS, (c) => ![this.body.handle, front.handle].includes(c.parent()?.handle ?? -2) && !this.physics.isPlayer(c));
    const [v, w, middle] = [this.body.linvel(), this.body.angvel(), this.body.worldCom()];
    const ahead = rotate(this.turnNow, { x: 0, y: 0, z: 1 });
    const flat = Math.hypot(ahead.x, ahead.z) || 1;
    const f = { x: ahead.x / flat, z: ahead.z / flat };
    for (let i = 0; i < 4; i++) {
      const load = this.vehicle.wheelIsInContact(i) ? (this.vehicle.wheelSuspensionForce(i) ?? 0) : 0;
      const at = this.vehicle.wheelContactPoint(i);
      if (load <= 0 || !at) continue;
      const r = { x: at.x - middle.x, y: at.y - middle.y, z: at.z - middle.z };
      const u = { x: v.x + w.y * r.z - w.z * r.y, z: v.z + w.x * r.y - w.y * r.x };
      const [along, aside] = [u.x * f.x + u.z * f.z, u.x * f.z - u.z * f.x];
      const most = load * GRIP * HOLD;
      // No tyre can do more than bring its share of the trailer to rest.
      const rest = ((load / G) * 0.6) / TICK;
      const used = Math.min(0.85, (brake * load) / G / most);
      const push = -Math.sign(along) * Math.min(used * most, rest * Math.abs(along));
      const hold = -Math.sign(aside) * Math.min(most * sideways(Math.atan2(aside, Math.abs(along) + 0.6), 0.8) * left(used), rest * Math.abs(aside));
      const high = { x: at.x, y: at.y + (middle.y - at.y) * 0.5, z: at.z };
      this.body.applyImpulseAtPoint({ x: (f.x * push + f.z * hold) * TICK, y: 0, z: (f.z * push - f.x * hold) * TICK }, high, true);
    }
  }

  get heading(): number {
    const { x, z } = rotate(this.turnNow, { x: 0, y: 0, z: 1 });
    return Math.atan2(x, z);
  }

  /** The middle of the tank, on the road. */
  get middle(): Point {
    return plus(this.now, rotate(this.turnNow, { x: 0, y: 0, z: MIDDLE }));
  }
}
