import * as THREE from 'three';
import { CARS, VAN } from './models.ts';

const MOST = 12;
/** Where the lights sit on the roof, as the car sees it. */
const spot = (model: number): [y: number, z: number, wide: number] => (model === VAN ? [CARS[VAN].max[1] - 0.03, 0.75, 1.25] : [CARS[model].max[1] - 0.015, -0.3, 1]);

/** The bar of red and blue lights on every police car, flashing when it is after somebody. */
export class Beacons {
  readonly group = new THREE.Group();
  /** Moment of the flashing, in seconds. */
  readonly time = { value: 0 };
  private readonly bars: THREE.InstancedMesh;
  private readonly on: THREE.InstancedBufferAttribute;
  private readonly glows: THREE.InstancedMesh;
  private count = 0;
  private lit = 0;
  private readonly m = new THREE.Matrix4();
  private readonly local = new THREE.Matrix4();

  constructor(soft: THREE.Texture) {
    const [pos, nor, side, index]: number[][] = [[], [], [], []];
    const box = (x0: number, x1: number, y0: number, y1: number, half: number, kind: number) => {
      const g = new THREE.BoxGeometry(x1 - x0, y1 - y0, half * 2).translate((x0 + x1) / 2, (y0 + y1) / 2, 0);
      const first = pos.length / 3;
      pos.push(...g.getAttribute('position').array);
      nor.push(...g.getAttribute('normal').array);
      for (let i = 0; i < g.getAttribute('position').count; i++) side.push(kind);
      index.push(...Array.from(g.index!.array, (i) => i + first));
    };
    box(-0.52, 0.52, 0, 0.035, 0.12, 0);
    box(-0.09, 0.09, 0.035, 0.1, 0.105, 0);
    // Red on the left, blue on the right.
    for (const s of [1, -1]) for (const [a, b] of [[0.1, 0.29], [0.3, 0.5]]) box(Math.min(s * a, s * b), Math.max(s * a, s * b), 0.035, 0.11, 0.11, s);
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    geometry.setAttribute('normal', new THREE.Float32BufferAttribute(nor, 3));
    geometry.setAttribute('side', new THREE.Float32BufferAttribute(side, 1));
    this.on = new THREE.InstancedBufferAttribute(new Float32Array(MOST), 1).setUsage(THREE.DynamicDrawUsage);
    geometry.setAttribute('on', this.on);
    geometry.setIndex(index);
    const material = new THREE.MeshStandardMaterial({ roughness: 0.25 });
    const { time } = this;
    /** Three quick flashes on one side, then on the other. */
    const flash = /* glsl */ `
      uniform float time;
      float flash(float side) {
        float t = fract(time * 1.7 + (side > 0.0 ? 0.0 : 0.5));
        return t < 0.45 ? step(0.35, fract(t * 6.7)) : 0.0;
      }`;
    material.onBeforeCompile = (shader) => {
      shader.uniforms.time = time;
      shader.vertexShader = shader.vertexShader
        .replace('#include <common>', `#include <common>\nattribute float side;\nattribute float on;\nvarying vec4 vLamp;\n${flash}`)
        .replace('#include <begin_vertex>', `#include <begin_vertex>
          vec3 lamp = side > 0.5 ? vec3(1.0, 0.02, 0.01) : side < -0.5 ? vec3(0.015, 0.08, 1.0) : vec3(0.0);
          vLamp = vec4(lamp, on * flash(side));`);
      shader.fragmentShader = shader.fragmentShader
        .replace('#include <common>', '#include <common>\nvarying vec4 vLamp;')
        .replace('#include <color_fragment>', 'diffuseColor.rgb = dot(vLamp.rgb, vec3(1.0)) > 0.1 ? vLamp.rgb * 0.35 : vec3(0.02);')
        .replace('#include <emissivemap_fragment>', 'totalEmissiveRadiance += vLamp.rgb * vLamp.a * 9.0;');
    };
    this.bars = new THREE.InstancedMesh(geometry, material, MOST);
    // Light thrown on the road, and a shine round the lamps.
    const plane = new THREE.PlaneGeometry(1, 1).rotateX(-Math.PI / 2);
    const shine = new THREE.PlaneGeometry(1, 1);
    const glow = new THREE.BufferGeometry();
    const both = [plane, shine].map((g) => g.toNonIndexed());
    for (const name of ['position', 'uv']) glow.setAttribute(name, new THREE.Float32BufferAttribute(both.flatMap((g) => [...g.getAttribute(name).array]), name === 'uv' ? 2 : 3));
    glow.setAttribute('stands', new THREE.Float32BufferAttribute(both.flatMap((g, i) => Array(g.getAttribute('position').count).fill(i)), 1));
    this.glows = new THREE.InstancedMesh(glow, new THREE.ShaderMaterial({
      uniforms: { time, soft: { value: soft } }, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, side: THREE.DoubleSide,
      polygonOffset: true, polygonOffsetFactor: -4, polygonOffsetUnits: -4,
      vertexShader: `${flash}
        attribute float stands;
        varying vec2 vAt;
        varying vec3 vColour;
        void main() {
          vAt = uv;
          float side = instanceMatrix[3].w > 1.5 ? 1.0 : -1.0;
          mat4 m = instanceMatrix;
          m[3].w = 1.0;
          vec4 p;
          vec3 red = vec3(1.0, 0.03, 0.02), blue = vec3(0.03, 0.12, 1.0);
          vColour = (side > 0.0 ? red : blue) * flash(side);
          if (stands < 0.5) {
            p = viewMatrix * modelMatrix * m * vec4(position, 1.0);
            vColour *= 0.55;
          } else {
            // Turned to the viewer, at the lamp above the pool.
            p = viewMatrix * modelMatrix * vec4(m[3].xyz + normalize(m[1].xyz) * length(m[1].xyz), 1.0);
            p.xy += position.xy * 1.5;
            p.z += 0.4;
          }
          gl_Position = projectionMatrix * p;
        }`,
      fragmentShader: 'uniform sampler2D soft;\nvarying vec2 vAt;\nvarying vec3 vColour;\nvoid main() { float a = texture2D(soft, vAt).a; gl_FragColor = vec4(vColour * a * a, 1.0); }',
    }), MOST * 2);
    for (const mesh of [this.bars, this.glows]) {
      mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
      mesh.frustumCulled = false;
      mesh.visible = false;
      this.group.add(mesh);
    }
  }

  begin(): void {
    this.count = this.lit = 0;
  }

  /** `m` is the matrix of the car, standing on the road. */
  add(model: number, m: ArrayLike<number>, siren: boolean): void {
    if (this.count >= MOST) return;
    const [y, z, wide] = spot(model);
    this.m.fromArray(m as number[]);
    this.on.setX(this.count, Number(siren));
    this.bars.setMatrixAt(this.count++, this.local.makeScale(wide, 1, 1).setPosition(0, y, z).premultiply(this.m));
    if (!siren) return;
    for (const side of [1, -1]) {
      // The height of the lamps goes along as the length of the upright.
      this.local.makeScale(5.5, y + 0.08, 5.5).setPosition(side * 1.9, 0.07, z).premultiply(this.m);
      this.local.elements[15] = side > 0 ? 2 : 1;
      this.glows.setMatrixAt(this.lit++, this.local);
    }
  }

  end(): void {
    this.bars.count = this.count;
    this.glows.count = this.lit;
    this.bars.visible = this.count > 0;
    this.glows.visible = this.lit > 0;
    if (this.count) this.bars.instanceMatrix.needsUpdate = this.on.needsUpdate = true;
    if (this.lit) this.glows.instanceMatrix.needsUpdate = true;
  }
}
