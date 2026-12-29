import * as THREE from 'three';
import type { FloatingOrigin } from '../engine/FloatingOrigin.ts';
import type { Turn } from './Car.ts';
import { CRATE_SIZE, MAX_CRATES, type Point } from './Physics.ts';

/** Draws the loose crates. */
export class CrateView {
  readonly mesh: THREE.InstancedMesh;
  private readonly matrix = new THREE.Matrix4();
  private readonly position = new THREE.Vector3();
  private readonly turn = new THREE.Quaternion();
  private readonly size = new THREE.Vector3(1, 1, 1);

  constructor() {
    this.mesh = new THREE.InstancedMesh(
      new THREE.BoxGeometry(CRATE_SIZE, CRATE_SIZE, CRATE_SIZE),
      new THREE.MeshLambertMaterial({ color: 0xc98b45 }),
      MAX_CRATES,
    );
    this.mesh.count = 0;
    this.mesh.castShadow = true;
    this.mesh.receiveShadow = true;
    this.mesh.frustumCulled = false; // the crates can be anywhere around the camera
  }

  update(physics: { crates: readonly { body: { rotation(): Turn }; before: Point; now: Point }[]; blend: number }, origin: FloatingOrigin): void {
    this.mesh.count = physics.crates.length;
    physics.crates.forEach(({ body, before, now }, i) => {
      const t = physics.blend;
      this.position.set(
        before.x + (now.x - before.x) * t - origin.x,
        before.y + (now.y - before.y) * t,
        before.z + (now.z - before.z) * t - origin.z,
      );
      const q = body.rotation();
      this.turn.set(q.x, q.y, q.z, q.w);
      this.mesh.setMatrixAt(i, this.matrix.compose(this.position, this.turn, this.size));
    });
    this.mesh.instanceMatrix.needsUpdate = true;
  }
}
