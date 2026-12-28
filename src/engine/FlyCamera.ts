import * as THREE from 'three';
import { HALF_MAP } from '../config.ts';
import { surfaceAt } from '../world/terrain.ts';
import type { FloatingOrigin } from './FloatingOrigin.ts';

const MIN_SPEED = 2;
const MAX_SPEED = 5_000;
const MAX_HEIGHT = 20_000;
const CLEARANCE = 2;
const LOOK = 0.0022;

const clamp = (v: number, a: number, b: number) => Math.min(b, Math.max(a, v));

/** Free-fly camera. `world` is the true 64-bit position; the three.js camera is relative. */
export class FlyCamera {
  readonly world = { x: 0, y: 0, z: 0 };
  yaw = 0;
  pitch = -0.12;
  speed = 60;

  private readonly camera: THREE.PerspectiveCamera;
  private readonly origin: FloatingOrigin;
  private readonly keys = new Set<string>();
  private readonly move = new THREE.Vector3();

  constructor(camera: THREE.PerspectiveCamera, canvas: HTMLCanvasElement, origin: FloatingOrigin) {
    this.camera = camera;
    this.origin = origin;
    camera.rotation.order = 'YXZ';

    canvas.addEventListener('click', async () => {
      try {
        await canvas.requestPointerLock();
      } catch {
        // Browsers refuse for about a second after Esc; the next click works.
      }
    });
    document.addEventListener('mousemove', (e) => {
      if (document.pointerLockElement !== canvas) return;
      this.yaw -= e.movementX * LOOK;
      this.pitch = clamp(this.pitch - e.movementY * LOOK, -1.55, 1.55);
    });
    canvas.addEventListener(
      'wheel',
      (e) => {
        e.preventDefault();
        this.speed = clamp(this.speed * (e.deltaY < 0 ? 1.25 : 0.8), MIN_SPEED, MAX_SPEED);
      },
      { passive: false },
    );
    window.addEventListener('keydown', (e) => {
      if (e.target instanceof HTMLInputElement || e.target instanceof HTMLSelectElement || e.ctrlKey || e.metaKey || e.altKey) return;
      if (e.code === 'Space') e.preventDefault();
      this.keys.add(e.code);
    });
    window.addEventListener('keyup', (e) => this.keys.delete(e.code));
    window.addEventListener('blur', () => this.keys.clear());
  }

  teleport(x: number, z: number, y?: number): void {
    this.world.x = clamp(x, -HALF_MAP, HALF_MAP);
    this.world.z = clamp(z, -HALF_MAP, HALF_MAP);
    this.world.y = y ?? surfaceAt(this.world.x, this.world.z) + 40;
  }

  update(dt: number): void {
    const axis = (plus: string, minus: string) =>
      Number(this.keys.has(plus)) - Number(this.keys.has(minus));
    this.camera.rotation.set(this.pitch, this.yaw, 0);
    this.move.set(axis('KeyD', 'KeyA'), 0, axis('KeyS', 'KeyW'));
    this.move.applyEuler(this.camera.rotation);
    this.move.y += axis('Space', 'KeyC');

    const w = this.world;
    if (this.move.lengthSq() > 0) {
      const fast = this.keys.has('ShiftLeft') || this.keys.has('ShiftRight');
      this.move.normalize().multiplyScalar(this.speed * (fast ? 5 : 1) * dt);
      w.x = clamp(w.x + this.move.x, -HALF_MAP, HALF_MAP);
      w.z = clamp(w.z + this.move.z, -HALF_MAP, HALF_MAP);
      w.y += this.move.y;
    }
    w.y = clamp(w.y, surfaceAt(w.x, w.z) + CLEARANCE, MAX_HEIGHT);

    this.origin.follow(w.x, w.z);
    this.camera.position.set(w.x - this.origin.x, w.y, w.z - this.origin.z);
  }
}
