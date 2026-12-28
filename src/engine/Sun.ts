import * as THREE from 'three';
import type { FloatingOrigin } from './FloatingOrigin.ts';

const REACH = 650;
const STEP = 50;
const DIRECTION = new THREE.Vector3(0.6, 0.7, 0.35).normalize();

/** Sunlight with shadows around the camera, redrawn only when something has changed. */
export class Sun {
  readonly light = new THREE.DirectionalLight(0xfff0d8, 2.4);
  private readonly origin: FloatingOrigin;
  private readonly shadowMap: THREE.WebGLRenderer['shadowMap'];
  private state = '';

  constructor(renderer: THREE.WebGLRenderer, scene: THREE.Scene, origin: FloatingOrigin) {
    this.origin = origin;
    this.shadowMap = renderer.shadowMap;
    this.shadowMap.enabled = true;
    this.shadowMap.autoUpdate = false;
    const { shadow } = this.light;
    this.light.castShadow = true;
    shadow.mapSize.set(2048, 2048);
    shadow.camera = new THREE.OrthographicCamera(-REACH, REACH, REACH, -REACH, 10, 3_000);
    shadow.normalBias = 0.8;
    shadow.bias = -0.0004;
    scene.add(this.light, this.light.target);
  }

  update(worldX: number, ground: number, worldZ: number, blocksVersion: number): void {
    // Snapped to a world grid, so shadows depend on the place and not on the path taken there.
    const x = Math.round(worldX / STEP) * STEP;
    const z = Math.round(worldZ / STEP) * STEP;
    const y = Math.round(ground / STEP) * STEP;
    const state = [x, y, z, this.origin.x, this.origin.z, blocksVersion].join();
    if (state === this.state) return;
    this.state = state;
    this.light.target.position.set(x - this.origin.x, y, z - this.origin.z);
    this.light.position.copy(this.light.target.position).addScaledVector(DIRECTION, 1_500);
    this.shadowMap.needsUpdate = true;
  }
}
