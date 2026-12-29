import * as THREE from 'three';
import type { FloatingOrigin } from '../engine/FloatingOrigin.ts';
import { along, type Line, padsNear } from '../world/lines.ts';
import { amberAt, lightAt, shiftAt } from './network.ts';

const MOST = 200;
const REACH = 400;
const COLORS = [new THREE.Color(2.2, 0.08, 0.04), new THREE.Color(2, 0.9, 0.05), new THREE.Color(0.08, 1.9, 0.45)];

interface Lamp { x: number; y: number; z: number; turn: number; axis: number; node: { shift: number } }

/** Lights up the right lamp on the traffic lights that are part of the road model. */
export class SignalView {
  readonly mesh: THREE.InstancedMesh;
  private lamps: Lamp[] = [];
  private at = { x: Infinity, z: Infinity };
  private readonly matrix = new THREE.Matrix4();

  constructor() {
    this.mesh = new THREE.InstancedMesh(new THREE.BoxGeometry(0.27, 0.27, 0.5), new THREE.MeshBasicMaterial(), MOST);
    this.mesh.frustumCulled = false;
    this.mesh.count = 0;
  }

  update(eye: { x: number; z: number }, origin: FloatingOrigin, time: number): void {
    if (Math.hypot(eye.x - this.at.x, eye.z - this.at.z) > 50) this.collect(eye.x, eye.z);
    let n = 0;
    for (const { x, y, z, turn, axis, node } of this.lamps) {
      if (n >= MOST) break;
      const light = lightAt(node, time) === axis ? 2 : amberAt(node, time) === axis ? 1 : 0;
      this.matrix.makeRotationY(turn).setPosition(x - origin.x, y - (light * 0.36), z - origin.z);
      this.mesh.setMatrixAt(n, this.matrix);
      this.mesh.setColorAt(n++, COLORS[light]);
    }
    this.mesh.count = n;
    this.mesh.instanceMatrix.needsUpdate = true;
    if (this.mesh.instanceColor) this.mesh.instanceColor.needsUpdate = true;
  }

  private collect(x: number, z: number): void {
    this.at = { x, z };
    this.lamps = [];
    const seen = new Set<string>();
    for (let dx = -REACH; dx <= REACH; dx += 100) {
      for (let dz = -REACH; dz <= REACH; dz += 100) {
        for (const { pad } of padsNear(x + dx, z + dz)) {
          if (pad.kind !== 'signals' || seen.has(pad.id)) continue;
          seen.add(pad.id);
          const node = { shift: shiftAt(pad.x, pad.z) };
          for (const { line, end, cut } of pad.arms) this.arm(line, end, cut, node);
        }
      }
    }
  }

  /** The two heads on one arm; the same places as in buildRoads. */
  private arm(line: Line, end: 0 | 1, cut: number, node: { shift: number }): void {
    const p = along(line, end ? line.s[line.s.length - 1] - cut : cut);
    const v = Math.hypot(p.tx, p.tz) || 1;
    const sign = end ? -1 : 1;
    const [rx, rz] = [(-p.tz / v) * sign, (p.tx / v) * sign];
    const side = -(line.half + 0.7);
    for (const d of [side, side + 3]) {
      this.lamps.push({ x: p.x + rx * d, y: p.y + 5.16, z: p.z + rz * d, turn: Math.atan2(p.tx, p.tz), axis: Math.abs(p.tx) > Math.abs(p.tz) ? 0 : 1, node });
    }
  }
}
