import * as THREE from 'three';
import { CARS } from '../cars/models.ts';
import type { FloatingOrigin } from '../engine/FloatingOrigin.ts';
import type { Turn } from '../physics/Car.ts';
import { plus, rotate } from '../physics/crash.ts';
import type { Point } from '../physics/Physics.ts';

const MOST = 6_000;
/** A new piece every so many metres. */
const PIECE = 0.3;
/** How hard a tyre has to scrape to leave a mark. */
const LEAVES = 0.45;
const REBASE = 1_500;

export interface Skidding { model: number; ride: number; p: Point; q: Turn; scrub: readonly number[]; grounded: boolean }
interface Edge { a: Point; b: Point; at: Point; dark: number }

/** Black lines that sliding tyres leave on the road. The oldest go when there are too many. */
export class SkidMarks {
  readonly mesh: THREE.Mesh<THREE.BufferGeometry, THREE.MeshBasicMaterial>;
  private readonly pos = new THREE.BufferAttribute(new Float32Array(MOST * 12), 3).setUsage(THREE.DynamicDrawUsage) as THREE.BufferAttribute;
  private readonly col = new THREE.BufferAttribute(new Float32Array(MOST * 16), 4).setUsage(THREE.DynamicDrawUsage) as THREE.BufferAttribute;
  private readonly last = new WeakMap<object, (Edge | null)[]>();
  private base: Point = { x: 0, y: 0, z: 0 };
  private next = 0;
  private count = 0;

  constructor() {
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', this.pos);
    geometry.setAttribute('color', this.col);
    geometry.setIndex(new THREE.BufferAttribute(Uint32Array.from({ length: MOST * 6 }, (_, i) => Math.floor(i / 6) * 4 + [0, 1, 2, 0, 2, 3][i % 6]), 1));
    this.mesh = new THREE.Mesh(geometry, new THREE.MeshBasicMaterial({ color: 0x080808, vertexColors: true, transparent: true, depthWrite: false, side: THREE.DoubleSide, polygonOffset: true, polygonOffsetFactor: -3, polygonOffsetUnits: -3 }));
    this.mesh.frustumCulled = false;
    this.mesh.visible = false;
  }

  dispose(): void {
    this.mesh.geometry.dispose();
    this.mesh.material.dispose();
  }

  /** After every step, for each car; `of` tells them apart. */
  track(of: object, { model, ride, p, q, scrub, grounded }: Skidding): void {
    let last = this.last.get(of);
    if (!last) this.last.set(of, (last = [null, null, null, null]));
    CARS[model].hubs.forEach(([x, , z], i) => {
      if (!grounded || scrub[i] < LEAVES) {
        last[i] = null;
        return;
      }
      const at = plus(p, rotate(q, { x, y: 0.025 - ride, z }));
      const old = last[i];
      const [dx, dz] = old ? [at.x - old.at.x, at.z - old.at.z] : [0, 0];
      const far = Math.hypot(dx, dz);
      if (old && far < PIECE) return;
      const dark = Math.min(1, scrub[i]) * 0.72;
      // Across the way it goes.
      const wide = model > 5 ? 0.24 : 0.11;
      const [ax, az] = far > 0 ? [(-dz / far) * wide, (dx / far) * wide] : [0, 0];
      const edge: Edge = { at, dark, a: { x: at.x + ax, y: at.y, z: at.z + az }, b: { x: at.x - ax, y: at.y, z: at.z - az } };
      if (old && far < 4) this.piece(old.dark === 0 || (old.a.x === old.b.x && old.a.z === old.b.z) ? { ...old, dark: 0, a: { x: old.at.x + ax, y: old.at.y, z: old.at.z + az }, b: { x: old.at.x - ax, y: old.at.y, z: old.at.z - az } } : old, edge);
      last[i] = edge;
    });
  }

  private piece(from: Edge, to: Edge): void {
    if (Math.hypot(to.at.x - this.base.x, to.at.z - this.base.z) > REBASE) {
      this.base = { ...to.at };
      this.next = this.count = 0;
    }
    const n = this.next;
    [from.a, from.b, to.b, to.a].forEach((v, k) => {
      this.pos.setXYZ(n * 4 + k, v.x - this.base.x, v.y - this.base.y, v.z - this.base.z);
      this.col.setXYZW(n * 4 + k, 1, 1, 1, k < 2 ? from.dark : to.dark);
    });
    for (const a of [this.pos, this.col]) {
      a.addUpdateRange(n * 4 * a.itemSize, 4 * a.itemSize);
      a.needsUpdate = true;
    }
    this.next = (n + 1) % MOST;
    this.count = Math.min(MOST, Math.max(this.count, n + 1));
  }

  update(origin: FloatingOrigin): void {
    this.mesh.visible = this.count > 0;
    this.mesh.geometry.setDrawRange(0, this.count * 6);
    this.mesh.position.set(this.base.x - origin.x, this.base.y, this.base.z - origin.z);
  }

  /** Once drawn, what was sent to the graphics card need not be sent again. */
  drawn(): void {
    this.pos.clearUpdateRanges();
    this.col.clearUpdateRanges();
  }
}
