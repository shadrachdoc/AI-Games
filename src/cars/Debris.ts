import RAPIER from '@dimforge/rapier3d-compat';
import * as THREE from 'three';
import type { FloatingOrigin } from '../engine/FloatingOrigin.ts';
import type { Turn } from '../physics/Car.ts';
import { type Crash, PART_GROUP, plus, rotate } from '../physics/crash.ts';
import type { Physics, Point } from '../physics/Physics.ts';
import { WHEEL } from './damage.ts';

const MOST = 36;
/** Seconds a part lies about. */
const LIFE = 90;
const RANGE = 250;

/** The look of one part, and the box it fills in the car's own axes. */
export interface Part { mesh: THREE.Object3D; box: THREE.Box3 }
interface Loose { mesh: THREE.Object3D; body: RAPIER.RigidBody; middle: THREE.Vector3; before: Point; now: Point; turnBefore: Turn; turnNow: Turn; pace: number; age: number; quiet: number }

/** Bumpers, bonnets, doors and wheels that have come off cars: they fly, tumble, clatter and roll. */
export class Debris {
  readonly group = new THREE.Group();
  readonly parts: Loose[] = [];
  /** Told when one hits the ground, with how hard. */
  readonly onClatter: ((at: Point, force: number) => void)[] = [];
  private readonly physics: Physics;
  private readonly find: (car: Crash['car'], part: number) => Part | null;

  constructor(physics: Physics, find: (car: Crash['car'], part: number) => Part | null) {
    this.physics = physics;
    this.find = find;
    physics.afterTick.push(() => this.afterTick());
  }

  /** Throws the parts a car lost in a crash away from it. */
  add({ car, floor, turn, speed, push, force, lost }: Crash): void {
    for (const part of lost) {
      const found = this.physics.solidAt(floor.x, floor.z) ? this.find(car, part) : null;
      if (!found) continue;
      if (this.parts.length >= MOST) this.drop(this.parts[0]);
      const { mesh, box } = found;
      const middle = box.getCenter(new THREE.Vector3());
      const size = box.getSize(new THREE.Vector3());
      const now = plus(floor, rotate(turn, middle));
      const body = this.physics.world.createRigidBody(RAPIER.RigidBodyDesc.dynamic().setCcdEnabled(true).setAngularDamping(0.6).setLinearDamping(0.12));
      const wheel = part >= WHEEL;
      const shape = wheel ? RAPIER.ColliderDesc.cylinder(size.x / 2, size.y / 2).setRotation({ x: 0, y: 0, z: Math.SQRT1_2, w: Math.SQRT1_2 })
        : RAPIER.ColliderDesc.cuboid(...([size.x, size.y, size.z].map((s) => Math.max(0.03, s * 0.42)) as [number, number, number]));
      this.physics.world.createCollider(shape.setMass(wheel ? 20 : 12).setFriction(0.55).setRestitution(wheel ? 0.55 : 0.25).setCollisionGroups(PART_GROUP), body);
      // Up, out to its own side, and on with the speed the car had.
      const out = rotate(turn, { x: middle.x, y: 0, z: middle.z });
      const far = Math.hypot(out.x, out.z) || 1;
      const kick = 1.5 + Math.min(7, force * 0.45);
      const r = () => Math.random() - 0.5;
      const back = Math.hypot(push.x, push.y, push.z) || 1;
      body.setTranslation(this.physics.local(now), true);
      body.setRotation(turn, true);
      body.setLinvel({
        x: speed.x * 0.9 + (out.x / far) * kick * 0.6 - (push.x / back) * kick * 0.4 + r() * 2, y: Math.max(0, speed.y) + 1.8 + kick * 0.55 + r(), z: speed.z * 0.9 + (out.z / far) * kick * 0.6 - (push.z / back) * kick * 0.4 + r() * 2,
      }, true);
      body.setAngvel({ x: r() * kick * 2.5, y: r() * kick * 2, z: r() * kick * 2.5 }, true);
      this.group.add(mesh);
      this.parts.push({ mesh, body, middle, before: now, now, turnBefore: turn, turnNow: turn, pace: 0, age: 0, quiet: 0.1 });
    }
  }

  private drop(p: Loose): void {
    this.physics.world.removeRigidBody(p.body);
    this.group.remove(p.mesh);
    this.parts.splice(this.parts.indexOf(p), 1);
  }

  private afterTick(): void {
    const at = this.physics.focus;
    for (let i = this.parts.length - 1; i >= 0; i--) {
      const p = this.parts[i];
      const ground = this.physics.solidAt(p.now.x, p.now.z);
      if (p.body.isEnabled() !== ground) p.body.setEnabled(ground);
      const [q, v] = [p.body.rotation(), p.body.linvel()];
      p.before = p.now;
      p.turnBefore = p.turnNow;
      p.now = this.physics.global(p.body.translation());
      p.turnNow = { x: q.x, y: q.y, z: q.z, w: q.w };
      p.quiet -= 1 / 60;
      const hit = v.y - p.pace;
      p.pace = v.y;
      if (hit > 1.2 && p.quiet <= 0) {
        p.quiet = 0.12;
        for (const tell of this.onClatter) tell(p.now, hit);
      }
      p.age += 1 / 60;
      if (p.age > LIFE || Math.hypot(p.now.x - at.x, p.now.z - at.z) > RANGE || p.now.y < at.y - 300) this.drop(p);
    }
  }

  /** Shows parts from another time instead of the ones lying about now, or goes back to those. */
  show(meshes: THREE.Object3D[] | null): void {
    this.group.clear();
    for (const mesh of meshes ?? this.parts.map((p) => p.mesh)) this.group.add(mesh);
  }

  update(origin: FloatingOrigin, t: number, parts: readonly Pick<Loose, 'mesh' | 'middle' | 'before' | 'now' | 'turnBefore' | 'turnNow'>[] = this.parts): void {
    const [a, b] = [new THREE.Quaternion(), new THREE.Quaternion()];
    for (const { mesh, middle, before, now, turnBefore, turnNow } of parts) {
      mesh.quaternion.slerpQuaternions(a.copy(turnBefore as THREE.Quaternion), b.copy(turnNow as THREE.Quaternion), t);
      // The mesh keeps the car's axes, so its middle has to be taken off again.
      mesh.position.copy(middle).negate().applyQuaternion(mesh.quaternion);
      mesh.position.x += before.x + (now.x - before.x) * t - origin.x;
      mesh.position.y += before.y + (now.y - before.y) * t;
      mesh.position.z += before.z + (now.z - before.z) * t - origin.z;
    }
  }
}
