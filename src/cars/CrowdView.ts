import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { type Damage, packed } from './damage.ts';
import { CARS, isPolice, TANKER, VAN } from './models.ts';
import { Beacons } from './Beacons.ts';
import { vanShape } from './vanShape.ts';
import { innards, panelled, pieceOf } from './panels.ts';
import { badge, liveryOf, shellOf, wearProgram, wornShadow } from './wornMaterial.ts';

const urls = import.meta.glob<string>('../../assets/cars/*/*-crowd.glb', { query: '?url', import: 'default', eager: true });

/** Detail levels, the distance each is used up to, how many of each model can be drawn, and which shadow cascades they show up in. */
const LEVELS = [
  { name: 'near', reach: 22, most: 24, cascades: [0, 1], longest: 0.2 },
  { name: 'middle', reach: 65, most: 120, cascades: [0, 1, 2], longest: 0.4 },
  { name: 'far', reach: 430, most: 500, cascades: [1, 2], longest: 1 },
] as const;
const SHADOW_REACH = 130;
const SHADOWS = 300;

interface Layer { mesh: THREE.InstancedMesh; tint: THREE.InstancedBufferAttribute; state: THREE.InstancedBufferAttribute; harmA: THREE.InstancedBufferAttribute; harmB: THREE.InstancedBufferAttribute }

/** One material for whole cars: paint, glass, rubber and lamps are told apart by numbers stored in each corner. */
function crowdMaterial(hubs: THREE.Vector3[], shell: THREE.Vector4[], livery: THREE.Vector4, envMap: THREE.Texture): THREE.MeshStandardMaterial {
  const material = new THREE.MeshStandardMaterial({ vertexColors: true, envMap, side: THREE.DoubleSide });
  material.onBeforeCompile = (shader) => {
    shader.uniforms.hubs = { value: hubs };
    shader.uniforms.shell = { value: shell };
    shader.uniforms.livery = { value: livery };
    shader.uniforms.badge = { value: badge() };
    wearProgram(shader, 'attribute', '_tag.w', 'vKind');
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', `#include <common>
        attribute vec4 _tag; // kind of surface, roughness, metalness, wheel number
        attribute vec3 tint;
        attribute vec4 state; // braking, reversing, wheel turn, steering
        uniform vec3 hubs[4];
        varying vec2 vFinish;
        varying vec3 vGlow;
        varying float vKind;
        vec3 wheelTurn(vec3 p) {
          float c = cos(state.z), s = sin(state.z);
          p = vec3(p.x, c * p.y - s * p.z, s * p.y + c * p.z);
          if (_tag.w < 2.5) { c = cos(state.w); s = sin(state.w); p = vec3(c * p.x + s * p.z, p.y, c * p.z - s * p.x); }
          return p;
        }`)
      .replace('#include <beginnormal_vertex>', '#include <beginnormal_vertex>\nif (_tag.w > 0.5) objectNormal = wheelTurn(objectNormal);')
      .replace('#include <begin_vertex>', `#include <begin_vertex>
        if (_tag.w > 0.5) { vec3 hub = hubs[int(_tag.w + 0.5) - 1]; transformed = hub + wheelTurn(transformed - hub); }
        vFinish = _tag.yz / 255.0;
        vGlow = vec3(0.0);
        // Glass is the smoothest thing on a car and no metal.
        vKind = _tag.x > 0.5 && _tag.x < 1.5 ? 1.0 : _tag.x < 0.5 && _tag.y < 15.0 && _tag.z < 1.0 ? 2.0 : 0.0;
        if (_tag.x > 0.5 && _tag.x < 1.5) vColor.rgb *= tint;
        else if (_tag.x > 1.5 && _tag.x < 2.5) vGlow = vec3(0.45, 0.004, 0.003) * (0.4 + 2.6 * state.x);
        else if (_tag.x > 2.5 && _tag.x < 3.5) vGlow = vec3(1.6 * state.y);
        else if (_tag.x > 3.5) vGlow = vec3(0.35);`);
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', '#include <common>\nvarying vec2 vFinish;\nvarying vec3 vGlow;\nvarying float vKind;')
      .replace('#include <roughnessmap_fragment>', 'float roughnessFactor = vFinish.x;')
      .replace('#include <metalnessmap_fragment>', 'float metalnessFactor = vFinish.y;')
      .replace('#include <emissivemap_fragment>', 'if (vHarm < 0.35) totalEmissiveRadiance += vGlow;');
  };
  return material;
}

/** Soft dark patch, or a pool of light, to lay on the road. */
export function softSpot(): THREE.Texture {
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = 64;
  const g = canvas.getContext('2d')!;
  const fade = g.createRadialGradient(32, 32, 0, 32, 32, 32);
  fade.addColorStop(0, 'rgb(255 255 255 / 100%)');
  fade.addColorStop(0.55, 'rgb(255 255 255 / 75%)');
  fade.addColorStop(1, 'rgb(255 255 255 / 0%)');
  g.fillStyle = fade;
  g.fillRect(0, 0, 64, 64);
  return new THREE.CanvasTexture(canvas);
}

/** Draws every car but the one being driven: a handful of draw calls however many there are. */
export class CrowdView {
  readonly group = new THREE.Group();
  /** Lights on the roofs of police cars. */
  readonly beacons = new Beacons(softSpot());
  readonly ready: Promise<unknown>;
  /** Reversing lamps for models that were made without. */
  readonly lamps: (THREE.BufferGeometry | null)[] = CARS.map(() => null);
  drawn = 0;
  /** Unseen light cars that cast the shadow of the detailed one being driven. */
  private readonly casters: (THREE.Mesh | null)[] = CARS.map(() => null);
  private readonly casterHarm = CARS.map(() => ({ harmA: { value: new THREE.Vector4() }, harmB: { value: new THREE.Vector4() } }));
  private readonly materials: THREE.Material[] = [];
  private readonly depths: THREE.Material[] = [];
  private readonly pieces = new Map<string, ReturnType<typeof pieceOf>>();
  private readonly layers: (Layer[] | null)[] = CARS.map(() => null);
  private readonly counts = CARS.map(() => [0, 0, 0]);
  private readonly shadows: THREE.InstancedMesh;
  private readonly frustum = new THREE.Frustum();
  /** Wide enough to keep cars whose shadow alone is in view. */
  private readonly sphere = new THREE.Sphere(new THREE.Vector3(), 5);
  private readonly eye = new THREE.Vector3();
  private readonly m = new Float32Array(16);

  constructor(envMap: THREE.Texture) {
    const plane = new THREE.PlaneGeometry(2.7, 5.9).rotateX(-Math.PI / 2).translate(0, 0.035, 0);
    this.shadows = new THREE.InstancedMesh(plane, new THREE.MeshBasicMaterial({
      map: softSpot(), color: 0x000000, transparent: true, opacity: 0.45, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2,
    }), SHADOWS);
    this.shadows.count = 0;
    this.shadows.frustumCulled = false;
    this.group.add(this.shadows, this.beacons.group);
    this.ready = Promise.all(CARS.map((_, i) => this.load(i, envMap))).catch((e) => console.error('The traffic models did not load:', e));
  }

  private async load(model: number, envMap: THREE.Texture): Promise<void> {
    if (model === TANKER) return; // drawn by TankerView
    const { id, hubs } = CARS[model];
    const scene = model === VAN ? null : (await new GLTFLoader().loadAsync(urls[`../../assets/cars/${id}/${id}-crowd.glb`])).scene;
    const shell = shellOf(model);
    const material = crowdMaterial(hubs.map((h) => new THREE.Vector3(...h)), shell, liveryOf(model), envMap);
    this.materials[model] = material;
    const depth = (this.depths[model] = wornShadow('attribute', { shell: { value: shell } }));
    const inside = innards(model);
    const part = (name: string) => (scene ? (scene.getObjectByName(name) as THREE.Mesh | undefined)?.geometry : name === 'reverse_lights' ? undefined : vanShape(name === 'near'));
    this.lamps[model] = part('reverse_lights') ?? null;
    const shapes = LEVELS.map(({ name, longest }, level) => {
      let geometry = part(name)!;
      const extra = part('reverse_lights');
      if (extra && level < 2) geometry = joined(geometry, extra);
      geometry = panelled(geometry, model, longest);
      return level < 2 ? joined(geometry, inside) : geometry;
    });
    const caster = new THREE.Mesh(shapes[0], new THREE.MeshBasicMaterial({ colorWrite: false, depthWrite: false }));
    caster.castShadow = true;
    caster.customDepthMaterial = wornShadow('uniform', { shell: { value: shell }, ...this.casterHarm[model] });
    caster.visible = caster.matrixAutoUpdate = false;
    this.casters[model] = caster;
    this.group.add(caster);
    this.layers[model] = LEVELS.map(({ most, cascades }, level) => {
      // The caster shares the shape but not what differs from copy to copy.
      const geometry = new THREE.BufferGeometry().copy(shapes[level]);
      const mesh = new THREE.InstancedMesh(geometry, material, most);
      const tint = new THREE.InstancedBufferAttribute(new Float32Array(most * 3), 3);
      const state = new THREE.InstancedBufferAttribute(new Float32Array(most * 4), 4);
      const [harmA, harmB] = [0, 1].map(() => new THREE.InstancedBufferAttribute(new Float32Array(most * 4), 4));
      for (const a of [mesh.instanceMatrix, tint, state, harmA, harmB]) a.setUsage(THREE.DynamicDrawUsage);
      geometry.setAttribute('tint', tint);
      geometry.setAttribute('state', state);
      geometry.setAttribute('harmA', harmA);
      geometry.setAttribute('harmB', harmB);
      mesh.customDepthMaterial = depth;
      mesh.count = 0;
      mesh.frustumCulled = false;
      mesh.castShadow = true;
      // Leave out the cars that are nowhere near the area of a cascade.
      const seen: readonly number[] = cascades;
      let all = 0;
      mesh.onBeforeShadow = (_r, _o, _c, light) => {
        all = mesh.count;
        if (!seen.includes(light.userData.cascade as number)) mesh.count = 0;
      };
      mesh.onAfterShadow = () => { mesh.count = all; };
      mesh.receiveShadow = true;
      this.group.add(mesh);
      return { mesh, tint, state, harmA, harmB };
    });
  }

  begin(camera: THREE.PerspectiveCamera): void {
    camera.updateMatrixWorld();
    this.frustum.setFromProjectionMatrix(new THREE.Matrix4().multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse));
    this.eye.copy(camera.position);
    for (const c of this.counts) c.fill(0);
    this.shadows.count = 0;
    this.beacons.begin();
    this.drawn = 0;
    for (const c of this.casters) if (c) c.visible = false;
  }

  /** A car standing on the road at a point in the scene, facing (tx, tz), nose up by `slope`. */
  add(model: number, paint: number, x: number, y: number, z: number, tx: number, tz: number, slope = 0, brake = 0, reverse = 0, spin = 0, steer = 0): void {
    const c = 1 / Math.sqrt(1 + slope * slope);
    const [fx, fy, fz] = [tx * c, slope * c, tz * c];
    const m = this.m;
    // Columns: left, up, forward, place.
    m[0] = tz; m[1] = 0; m[2] = -tx; m[3] = 0;
    m[4] = -tx * fy; m[5] = fz * tz + fx * tx; m[6] = -tz * fy; m[7] = 0;
    m[8] = fx; m[9] = fy; m[10] = fz; m[11] = 0;
    m[12] = x; m[13] = y; m[14] = z; m[15] = 1;
    this.put(model, paint, m, brake, reverse, spin, steer);
  }

  put(model: number, paint: number, m: ArrayLike<number>, brake = 0, reverse = 0, spin = 0, steer = 0, damage: Damage | null = null, siren = false): void {
    const d = Math.hypot(m[12] - this.eye.x, m[13] - this.eye.y, m[14] - this.eye.z);
    this.sphere.center.set(m[12], m[13] + 0.7, m[14]);
    const layers = this.layers[model];
    if (!layers || d > LEVELS[2].reach || !this.frustum.intersectsSphere(this.sphere)) return;
    const counts = this.counts[model];
    let level = d < LEVELS[0].reach ? 0 : d < LEVELS[1].reach ? 1 : 2;
    while (level < 2 && counts[level] >= LEVELS[level].most) level++;
    const n = counts[level];
    if (n >= LEVELS[level].most) return;
    counts[level]++;
    this.drawn++;
    if (isPolice({ model, paint })) this.beacons.add(model, m, siren);
    const { mesh, tint, state, harmA, harmB } = layers[level];
    (mesh.instanceMatrix.array as Float32Array).set(m, n * 16);
    const rgb = CARS[model].paints[paint];
    tint.setXYZ(n, rgb[0], rgb[1], rgb[2]);
    state.setXYZW(n, brake, reverse, spin, steer);
    const h = damage?.shown;
    if (h) {
      harmA.setXYZW(n, h[0], h[1], h[2], h[3]);
      harmB.setXYZW(n, h[4], h[5], h[6], packed(damage));
    } else {
      harmA.setXYZW(n, 0, 0, 0, 0);
      harmB.setXYZW(n, 0, 0, 0, 0);
    }
    if (d < SHADOW_REACH && this.shadows.count < SHADOWS) (this.shadows.instanceMatrix.array as Float32Array).set(m, this.shadows.count++ * 16);
  }

  /** Only the shadow of a car, which something else draws. */
  shade(model: number, paint: number, m: ArrayLike<number>, damage: Damage, siren = false): void {
    if (isPolice({ model, paint })) this.beacons.add(model, m, siren);
    const caster = this.casters[model];
    if (!caster) return;
    caster.visible = true;
    setHarm(this.casterHarm[model], damage);
    caster.matrix.fromArray(m as number[]);
    caster.matrixWorldNeedsUpdate = true;
    if (this.shadows.count < SHADOWS) (this.shadows.instanceMatrix.array as Float32Array).set(m, this.shadows.count++ * 16);
  }

  /** One part of a car by itself, bent as it is on the car, in the car's own axes; null if the model has no such part. */
  piece(model: number, paint: number, part: number, damage: Damage): { mesh: THREE.Object3D; box: THREE.Box3 } | null {
    const layer = this.layers[model]?.[0];
    if (!layer) return null;
    const key = `${model}/${part}`;
    if (!this.pieces.has(key)) this.pieces.set(key, pieceOf(layer.mesh.geometry, part));
    const found = this.pieces.get(key);
    if (!found) return null;
    const geometry = new THREE.BufferGeometry();
    for (const [name, a] of Object.entries(found.geometry.attributes)) geometry.setAttribute(name, a);
    geometry.setIndex(found.geometry.index);
    const z = damage.zones;
    const own: [string, number[], number][] = [['tint', CARS[model].paints[paint], 3], ['state', [0, 0, 0, 0], 4], ['harmA', [z[0], z[1], z[2], z[3]], 4], ['harmB', [z[4], z[5], z[6], -1], 4]];
    for (const [name, values, size] of own) geometry.setAttribute(name, new THREE.InstancedBufferAttribute(Float32Array.from(values), size));
    const mesh = new THREE.InstancedMesh(geometry, this.materials[model], 1);
    mesh.setMatrixAt(0, new THREE.Matrix4());
    mesh.frustumCulled = false;
    mesh.castShadow = mesh.receiveShadow = true;
    mesh.customDepthMaterial = this.depths[model];
    return { mesh, box: found.box };
  }

  end(): void {
    const send = (a: THREE.BufferAttribute, count: number) => {
      a.clearUpdateRanges();
      a.addUpdateRange(0, count * a.itemSize);
      a.needsUpdate = true;
    };
    this.layers.forEach((layers, model) => layers?.forEach(({ mesh, tint, state, harmA, harmB }, level) => {
      const n = this.counts[model][level];
      mesh.count = n;
      mesh.visible = n > 0;
      if (n) for (const a of [mesh.instanceMatrix, tint, state, harmA, harmB]) send(a, n);
    }));
    this.beacons.end();
    this.shadows.visible = this.shadows.count > 0;
    if (this.shadows.count) send(this.shadows.instanceMatrix, this.shadows.count);
  }
}

/** Hands the state of a car to the shaders that draw just that one. */
export function setHarm(to: { harmA: { value: THREE.Vector4 }; harmB: { value: THREE.Vector4 } }, damage: Damage): void {
  const h = damage.shown;
  to.harmA.value.set(h[0], h[1], h[2], h[3]);
  to.harmB.value.set(h[4], h[5], h[6], packed(damage));
}

/** Two meshes with the same attributes as one. */
function joined(a: THREE.BufferGeometry, b: THREE.BufferGeometry): THREE.BufferGeometry {
  const out = new THREE.BufferGeometry();
  for (const name of Object.keys(a.attributes)) {
    const [p, q] = [a.getAttribute(name), b.getAttribute(name)];
    const array = new (p.array.constructor as Float32ArrayConstructor)(p.array.length + q.array.length);
    array.set(p.array as Float32Array);
    array.set(q.array as Float32Array, p.array.length);
    out.setAttribute(name, new THREE.BufferAttribute(array, p.itemSize, p.normalized));
  }
  const [i, k] = [a.index!, b.index!];
  const index = new (out.getAttribute('position').count > 65_535 ? Uint32Array : Uint16Array)(i.count + k.count);
  index.set(i.array);
  for (let n = 0; n < k.count; n++) index[i.count + n] = k.getX(n) + a.getAttribute('position').count;
  out.setIndex(new THREE.BufferAttribute(index, 1));
  return out;
}
