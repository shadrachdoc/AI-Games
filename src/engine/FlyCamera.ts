import * as THREE from 'three';
import { HALF_MAP } from '../config.ts';
import { tunnelAt } from '../world/lines.ts';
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
  /** When the mouse last turned the view. */
  looked = -Infinity;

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
      this.looked = performance.now();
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

  /** Where the movement keys point on level ground, for walking. */
  wish(): { x: number; z: number; run: boolean; jump: boolean } {
    const x = Number(this.keys.has('KeyD')) - Number(this.keys.has('KeyA'));
    const z = Number(this.keys.has('KeyS')) - Number(this.keys.has('KeyW'));
    const scale = 1 / Math.max(1, Math.hypot(x, z));
    const [sin, cos] = [Math.sin(this.yaw), Math.cos(this.yaw)];
    return {
      x: (x * cos + z * sin) * scale,
      z: (z * cos - x * sin) * scale,
      run: this.keys.has('ShiftLeft') || this.keys.has('ShiftRight'),
      jump: this.keys.has('Space'),
    };
  }

  /** The same keys as pedals and steering wheel. */
  drive(): { throttle: number; steer: number; handbrake: boolean } {
    const has = (a: string, b: string) => Number(this.keys.has(a) || this.keys.has(b));
    return {
      throttle: has('KeyW', 'ArrowUp') - has('KeyS', 'ArrowDown'),
      steer: has('KeyA', 'ArrowLeft') - has('KeyD', 'ArrowRight'),
      handbrake: this.keys.has('Space'),
    };
  }

  /** Which way the camera looks, as a unit vector. */
  direction(): { x: number; y: number; z: number } {
    const flat = Math.cos(this.pitch);
    return { x: -Math.sin(this.yaw) * flat, y: Math.sin(this.pitch), z: -Math.cos(this.yaw) * flat };
  }

  teleport(x: number, z: number, y?: number): void {
    this.world.x = clamp(x, -HALF_MAP, HALF_MAP);
    this.world.z = clamp(z, -HALF_MAP, HALF_MAP);
    this.world.y = y ?? surfaceAt(this.world.x, this.world.z) + 40;
  }

  /** Moves by the keys, or stands exactly where `held` says. */
  update(dt: number, held: { x: number; y: number; z: number } | null = null): void {
    if (held) Object.assign(this.world, held);
    else this.steer(dt);
    this.camera.rotation.set(this.pitch, this.yaw, 0);
    this.origin.follow(this.world.x, this.world.z);
    this.camera.position.set(this.world.x - this.origin.x, this.world.y, this.world.z - this.origin.z);
  }

  private steer(dt: number): void {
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
    // Inside a tunnel the floor is the road, not the mountain above it.
    const road = tunnelAt(w.x, w.y, w.z);
    const inside = !Number.isNaN(road);
    w.y = clamp(w.y, (inside ? road : surfaceAt(w.x, w.z)) + CLEARANCE, inside ? road + 6 : MAX_HEIGHT);
  }
}
