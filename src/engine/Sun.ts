import * as THREE from 'three';
import type { FloatingOrigin } from './FloatingOrigin.ts';
import { CASCADES } from './shading.ts';

interface Cascade {
  /** Half the width of the square it covers, and how far ahead of the camera its middle lies. */
  half: number;
  ahead: number;
  /** Softness of shadow edges, in metres. */
  soft: number;
  /** Redrawn every so many frames; 0 means only when it moves, or a while after the land has changed. */
  every: number;
  /** Moves in steps this long; 0 means one shadow pixel. */
  step: number;
  size: number;
}
/** Sharp round the player, coarse in the distance. Each one takes over where the one before ends. */
const SETTINGS: Cascade[] = [
  { half: 24, ahead: 15, soft: 0.05, every: 1, step: 0, size: 2048 },
  { half: 95, ahead: 60, soft: 0.13, every: 2, step: 0, size: 2048 },
  { half: 430, ahead: 0, soft: 0.5, every: 5, step: 20, size: 2048 },
  { half: 2_300, ahead: 0, soft: 2, every: 0, step: 200, size: 2048 },
];
/** Shadows are cast by things up to this far towards the sun, and on ground this much lower. */
const TOWARDS = 1_200;
const BELOW = 900;

/** Warm sunlight with soft shadows in four cascades. */
export class Sun {
  readonly lights: THREE.DirectionalLight[] = [];
  private readonly origin: FloatingOrigin;
  private readonly direction: THREE.Vector3;
  private readonly right: THREE.Vector3;
  private readonly up: THREE.Vector3;
  private readonly states: string[] = [];
  private frame = 0;
  private land = 0;

  constructor(renderer: THREE.WebGLRenderer, scene: THREE.Scene, origin: FloatingOrigin, direction: THREE.Vector3, color: THREE.Color) {
    this.origin = origin;
    this.direction = direction;
    renderer.shadowMap.enabled = true;
    renderer.shadowMap.type = THREE.PCFShadowMap;
    // The axes the shadow camera will have, which looks along the light with +Y up.
    this.right = new THREE.Vector3(0, 1, 0).cross(direction).normalize();
    this.up = direction.clone().cross(this.right);
    for (let i = 0; i < CASCADES; i++) {
      const light = new THREE.DirectionalLight(color, 1);
      light.castShadow = true;
      light.shadow.autoUpdate = false;
      light.shadow.camera.userData.cascade = i;
      light.shadow.mapSize.setScalar(SETTINGS[i].size);
      scene.add(light, light.target);
      this.lights.push(light);
    }
  }

  /**
   * Places the cascades, and marks those to be redrawn. `view` is where the camera looks, `height` how far it is above the ground.
   * `still` changes when the land does.
   */
  update(eye: { x: number; y: number; z: number }, view: { x: number; z: number }, height: number, still: number): void {
    this.frame++;
    // New land arrives in bursts: the widest cascade takes it in now and then, the others get redrawn all the time anyway.
    if (this.frame % 24 === 0) this.land = still;
    const flat = Math.hypot(view.x, view.z) || 1;
    const ground = eye.y - height;
    this.lights.forEach((light, i) => {
      const { half: least, ahead, soft, step, size } = SETTINGS[i];
      // High up, everything that moves is small and far away, while each shadow map holds a great deal of city.
      const every = SETTINGS[i].every && (height > 60 ? 5 + i * 6 : SETTINGS[i].every);
      // From the air one sees more of the ground at once. Grows in steps, as each change shifts the shadow pixels.
      const grow = 1.25 ** Math.ceil(Math.log(1 + (Math.max(0, height - 12) * (i === 3 ? 2 : 1.6)) / least) / Math.log(1.25));
      const half = least * grow;
      const pixel = (2 * half) / size;
      const snap = Math.max(pixel, Math.round((step * grow) / pixel) * pixel);
      // World coordinates, so that shadow pixels stay put on the ground wherever the origin is.
      const at = new THREE.Vector3(eye.x + (view.x / flat) * ahead * grow, ground, eye.z + (view.z / flat) * ahead * grow);
      const a = Math.round(at.dot(this.right) / snap) * snap;
      const b = Math.round(at.dot(this.up) / snap) * snap;
      const c = Math.round(at.dot(this.direction) / 50) * 50;
      const state = [a, b, c, half, this.origin.x, this.origin.z, every ? 0 : this.land].join();
      // Their turns are spread out, so that no frame has to draw them all.
      const due = every > 0 && this.frame % every === (i === 2 ? every - 1 : i % every);
      // Cascades that follow the view move only when redrawn, so that map and place always match.
      if (!due && (state === this.states[i] || (every > 0 && !this.shifted(i, state)))) return;
      this.states[i] = state;

      at.copy(this.right).multiplyScalar(a).addScaledVector(this.up, b).addScaledVector(this.direction, c);
      light.target.position.set(at.x - this.origin.x, at.y, at.z - this.origin.z);
      const back = TOWARDS + half;
      light.position.copy(light.target.position).addScaledVector(this.direction, back);
      light.updateMatrixWorld();
      light.target.updateMatrixWorld();
      const { shadow } = light;
      const camera = shadow.camera;
      camera.left = camera.bottom = -half;
      camera.right = camera.top = half;
      camera.near = 1;
      camera.far = back + BELOW + half;
      camera.updateProjectionMatrix();
      shadow.radius = Math.max(soft, pixel * 1.5) / (2 * half);
      shadow.normalBias = pixel * 1.4 + soft * 0.3;
      shadow.bias = -(pixel * 0.6 + 0.01) / camera.far;
      shadow.needsUpdate = true;
    });
  }

  /** Whether the origin has moved or the cascade was never drawn, which cannot wait for its next turn. */
  private shifted(i: number, state: string): boolean {
    const tail = (s = '') => s.split(',').slice(4, 6).join();
    return tail(state) !== tail(this.states[i]);
  }
}
