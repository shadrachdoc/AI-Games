import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { type CrowdView, setHarm, softSpot } from '../cars/CrowdView.ts';
import { innards, panelled } from '../cars/panels.ts';
import { badge, liveryOf, shellOf, wearProgram } from '../cars/wornMaterial.ts';
import { CARS, CHOICES, TANKER } from '../cars/models.ts';
import type { FloatingOrigin } from '../engine/FloatingOrigin.ts';
import type { Car } from './Car.ts';

const urls = import.meta.glob<string>(['../../assets/cars/*/*.glb', '!../../assets/cars/*/*-full.glb', '!../../assets/cars/*/*-crowd.glb'], { query: '?url', import: 'default', eager: true });

/** In the same order as the hubs of a car model. */
const WHEELS = ['wheel_FL', 'wheel_FR', 'wheel_RL', 'wheel_RR'];
/** Turns of the steering wheel for each turn of the road wheels. */
const STEERING_RATIO = 10;
const FORWARD = new THREE.Vector3(0, 0, 1);

interface Shape {
  group: THREE.Group;
  wheels: THREE.Object3D[];
  steering: { part: THREE.Object3D; column: THREE.Quaternion } | null;
  paint: THREE.MeshStandardMaterial[];
  brakes: THREE.MeshStandardMaterial[];
  reverse: THREE.MeshStandardMaterial[];
  harm: { harmA: { value: THREE.Vector4 }; harmB: { value: THREE.Vector4 }; shell: { value: THREE.Vector4[] }; livery: { value: THREE.Vector4 }; badge: { value: THREE.Texture } };
}

/** Longest side of a triangle on the detailed bodies; anything longer could not be bent. */
const FINE = 0.16;

/** A pool of light on the road behind the car. */
function glow(color: number, wide: number, long: number): THREE.Mesh<THREE.PlaneGeometry, THREE.MeshBasicMaterial> {
  const mesh = new THREE.Mesh(new THREE.PlaneGeometry(wide, long).rotateX(-Math.PI / 2), new THREE.MeshBasicMaterial({
    map: softSpot(), color, transparent: true, blending: THREE.AdditiveBlending, fog: false, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -4, polygonOffsetUnits: -4,
  }));
  mesh.visible = false;
  return mesh;
}

/** Draws the car being driven, in full detail. The models stand on the ground at y = 0, facing +Z. */
export class CarView {
  readonly group = new THREE.Group();
  private readonly shapes = new Map<number, Shape | null>();
  private readonly loading = new Map<number, Promise<void>>();
  private readonly turn = new THREE.Quaternion();
  private readonly from = new THREE.Quaternion();
  private readonly to = new THREE.Quaternion();
  private readonly behind = { red: glow(0x701008, 3, 3), white: glow(0x8a8a80, 3.6, 5) };
  private readonly envMap: THREE.Texture;
  private readonly crowd: CrowdView;

  constructor(envMap: THREE.Texture, crowd: CrowdView) {
    this.envMap = envMap;
    this.crowd = crowd;
    this.group.visible = false;
    this.group.add(this.behind.red, this.behind.white);
  }

  /** Fetches a model if it is not there yet. */
  want(model: number): Promise<void> {
    // The others are only there as the light models of the crowd.
    if (model >= CHOICES) return this.crowd.ready.then(() => {});
    let job = this.loading.get(model);
    if (!job) {
      job = this.load(model).catch((e) => console.error(`The ${CARS[model].name} did not load:`, e));
      this.loading.set(model, job);
    }
    return job;
  }

  private async load(model: number): Promise<void> {
    const { id } = CARS[model];
    const [{ scene }] = await Promise.all([new GLTFLoader().loadAsync(urls[`../../assets/cars/${id}/${id}.glb`]), this.crowd.ready]);
    const shape: Shape = { group: new THREE.Group(), wheels: [], steering: null, paint: [], brakes: [], reverse: [], harm: { harmA: { value: new THREE.Vector4() }, harmB: { value: new THREE.Vector4() }, shell: { value: shellOf(model) }, livery: { value: liveryOf(model) }, badge: { value: badge() } } };
    const part = (name: string) => scene.getObjectByName(name);
    const baked: THREE.Mesh[] = [];
    const lamps = this.crowd.lamps[model];
    if (lamps) scene.add(new THREE.Mesh(lamps, new THREE.MeshStandardMaterial({ name: 'reverse_light', color: 0xd0d0d0, roughness: 0.25, emissive: 0xffffff })));
    scene.updateMatrixWorld(true);
    const wear = (material: THREE.MeshStandardMaterial) => {
      const kind = material.name.startsWith('paint') ? '1.0' : material.name.startsWith('glass') ? '2.0' : '0.0';
      material.onBeforeCompile = (shader) => {
        Object.assign(shader.uniforms, shape.harm);
        wearProgram(shader, 'uniform', '0.0', kind);
        shader.fragmentShader = shader.fragmentShader.replace('#include <emissivemap_fragment>', '#include <emissivemap_fragment>\nif (vHarm > 0.35) totalEmissiveRadiance = vec3(0.0);');
      };
      material.customProgramCacheKey = () => `worn-${kind}`;
    };
    const guts = new THREE.Mesh(innards(model), new THREE.MeshStandardMaterial({ name: 'innards', vertexColors: true, roughness: 0.5, metalness: 0.45 }));
    scene.add(guts);
    const body = (o: THREE.Object3D) => ![...WHEELS, 'steering_wheel'].some((n) => part(n)?.getObjectById(o.id));
    scene.traverse((o) => {
      if (!(o instanceof THREE.Mesh)) return;
      o.receiveShadow = true;
      const material = o.material as THREE.MeshStandardMaterial;
      material.envMap = this.envMap;
      wear(material);
      if (body(o) && o !== guts) {
        o.geometry = panelled(o.geometry.clone().applyMatrix4(o.matrixWorld), model, FINE);
        baked.push(o);
      }
      const add = (list: THREE.MeshStandardMaterial[]) => list.includes(material) || list.push(material);
      if (material.name === 'taillight_glow') add(shape.brakes);
      if (material.name === 'reverse_light') add(shape.reverse);
      if (material.name.startsWith('paint') && material.name !== 'paint_black') add(shape.paint);
    });
    // Their shapes are now in the car's own axes.
    for (const o of baked) {
      scene.attach(o);
      o.position.set(0, 0, 0);
      o.quaternion.identity();
      o.scale.set(1, 1, 1);
    }
    const steering = part('steering_wheel');
    if (steering) shape.steering = { part: steering, column: steering.quaternion.clone() };
    for (const name of WHEELS) {
      const wheel = part(name);
      if (!wheel) throw new Error(`no part called ${name}`);
      wheel.rotation.order = 'YXZ';
      shape.wheels.push(wheel);
      shape.group.add(wheel);
    }
    shape.group.add(scene);
    shape.group.visible = false;
    this.group.add(shape.group);
    this.shapes.set(model, shape);
  }

  update(physics: { car: Pick<Car, 'model' | 'paint' | 'ride' | 'damage' | 'reversing' | 'wheels' | 'turnBefore' | 'turnNow' | 'at'> | null; blend: number }, origin: FloatingOrigin, braking: boolean, siren = false): void {
    const { car, blend: t } = physics;
    this.group.visible = car !== null;
    if (!car) return;
    // The truck is drawn with all the others.
    if (car.model === TANKER) {
      this.group.visible = false;
      return;
    }
    if (car.model < CHOICES) void this.want(car.model);
    const p = car.at(t);
    this.group.position.set(p.x - origin.x, p.y, p.z - origin.z);
    this.from.copy(car.turnBefore as THREE.Quaternion);
    this.to.copy(car.turnNow as THREE.Quaternion);
    this.group.quaternion.slerpQuaternions(this.from, this.to, t);
    const { hubs, paints, min } = CARS[car.model];
    // The model's ground, measured down from the middle of the body.
    this.group.translateY(-car.ride);
    for (const [model, shape] of this.shapes) if (shape) shape.group.visible = model === car.model;
    const { red, white } = this.behind;
    red.visible = braking;
    white.visible = car.reversing;
    red.position.set(0, 0.05, min[2] - 0.9);
    white.position.set(0, 0.06, min[2] - 1.9);

    const shape = this.shapes.get(car.model);
    if (!shape) {
      // Until the detailed model is here, the one used for traffic stands in.
      this.group.updateMatrix();
      this.crowd.put(car.model, car.paint, this.group.matrix.elements, Number(braking), Number(car.reversing), car.wheels[0].spin, car.wheels[0].steer, car.damage, siren);
      return;
    }
    // Its shadow is that of the light version: the same outline for a fifth of the work.
    this.group.updateMatrix();
    this.crowd.shade(car.model, car.paint, this.group.matrix.elements, car.damage, siren);
    setHarm(shape.harm, car.damage);
    shape.wheels.forEach((wheel, i) => {
      const [x, y, z] = hubs[i];
      const { drop, steer, spin } = car.wheels[i];
      wheel.position.set(x, car.ride + y - hubs[0][1] - drop, z);
      wheel.rotation.set(spin, steer, 0);
    });
    shape.steering?.part.quaternion.copy(shape.steering.column).multiply(this.turn.setFromAxisAngle(FORWARD, -car.wheels[0].steer * STEERING_RATIO));
    for (const m of shape.paint) m.color.setRGB(...paints[car.paint]);
    for (const m of shape.brakes) m.emissiveIntensity = braking ? 3 : 0.4;
    for (const m of shape.reverse) m.emissiveIntensity = car.reversing ? 2.5 : 0;
  }
}
