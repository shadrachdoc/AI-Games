import * as THREE from 'three';
import type { FloatingOrigin } from '../engine/FloatingOrigin.ts';
import { speakers } from '../sound/speakers.ts';

interface Puff {
  x: number; y: number; z: number; vx: number; vy: number; vz: number;
  age: number; life: number; size: number; grow: number;
  /** Heat at the start, from 0 to 1, and how fast it goes; what is cold is smoke. */
  heat: number; cool: number; thick: number; drag: number; rise: number; seed: number;
  /** 0 for black smoke, 1 for dust, 3 for the white smoke of tyres. */
  dust: number;
}
interface Spot3 { x: number; y: number; z: number }
interface Chunk { x: number; y: number; z: number; vx: number; vy: number; vz: number; a: number; b: number; spin: number; size: number; floor: number; age: number; life: number; color: number }
interface Fire { x: number; y: number; z: number; tx: number; tz: number; age: number; due: number }
interface Mark { mesh: THREE.Mesh; x: number; y: number; z: number; age: number }

const PUFFS = 900;
const CHUNKS = 90;
/** Seconds a wreck goes on burning, and a scorched patch stays. */
const BURN = 40;
const MARK = 150;
/** Speed of sound, m/s. */
const SOUND = 340;

/** Soft clouds of noise that repeat at the edges. */
function noiseSheet(): THREE.Texture {
  const n = 128;
  const data = new Uint8Array(n * n);
  const grids = [4, 8, 16, 32].map((g) => ({ g, v: Float32Array.from({ length: g * g }, () => Math.random()) }));
  for (let y = 0; y < n; y++) {
    for (let x = 0; x < n; x++) {
      let sum = 0;
      grids.forEach(({ g, v }, i) => {
        const [fx, fy] = [(x / n) * g, (y / n) * g];
        const [ix, iy] = [Math.floor(fx), Math.floor(fy)];
        const [sx, sy] = [fx - ix, fy - iy].map((t) => t * t * (3 - 2 * t));
        const at = (p: number, q: number) => v[(q % g) * g + (p % g)];
        sum += ((at(ix, iy) * (1 - sx) + at(ix + 1, iy) * sx) * (1 - sy) + (at(ix, iy + 1) * (1 - sx) + at(ix + 1, iy + 1) * sx) * sy) * 0.5 ** (i + 1);
      });
      data[y * n + x] = Math.min(255, (sum / 0.9375) * 255);
    }
  }
  const map = new THREE.DataTexture(data, n, n, THREE.RedFormat);
  map.wrapS = map.wrapT = THREE.RepeatWrapping;
  map.minFilter = map.magFilter = THREE.LinearFilter;
  map.needsUpdate = true;
  return map;
}

/** Explosions: a rolling fireball that cools into black smoke, flying pieces, a burning wreck, the flash, the shake and the bang. */
export class Blast {
  readonly group = new THREE.Group();
  /** Fire and smoke, to be drawn over everything else, the sky included. */
  readonly clouds = new THREE.Scene();
  /** For the picture: a light at a place, and its colour. */
  readonly light = { x: 0, y: 0, z: 0, power: 0 };
  private readonly puffs: Puff[] = [];
  private readonly chunks: Chunk[] = [];
  private readonly fires: Fire[] = [];
  private readonly marks: Mark[] = [];
  private readonly later: { left: number; run: () => void }[] = [];
  private readonly cloud: THREE.Mesh<THREE.InstancedBufferGeometry, THREE.ShaderMaterial>;
  private readonly places: THREE.InstancedBufferAttribute;
  private readonly states: THREE.InstancedBufferAttribute;
  private readonly pieces: THREE.InstancedMesh;
  private readonly scorch: THREE.Material;
  /** The sound of an explosion `far` away; for a film it is put elsewhere. */
  onBang: (far: number) => void = (far) => this.bang(far);
  private shake = 0;
  private clock = 0;
  private time = 0;

  constructor(sun: THREE.Vector3, softSpot: THREE.Texture) {
    const quad = new THREE.InstancedBufferGeometry();
    quad.setAttribute('position', new THREE.BufferAttribute(new Float32Array([-1, -1, 0, 1, -1, 0, 1, 1, 0, -1, 1, 0]), 3));
    quad.setIndex([0, 1, 2, 0, 2, 3]);
    this.places = new THREE.InstancedBufferAttribute(new Float32Array(PUFFS * 4), 4).setUsage(THREE.DynamicDrawUsage);
    this.states = new THREE.InstancedBufferAttribute(new Float32Array(PUFFS * 4), 4).setUsage(THREE.DynamicDrawUsage);
    quad.setAttribute('place', this.places);
    quad.setAttribute('puff', this.states);
    this.cloud = new THREE.Mesh(quad, new THREE.ShaderMaterial({
      uniforms: { noise: { value: noiseSheet() }, sun: { value: sun }, time: { value: 0 }, road: { value: 0 }, own: { value: new THREE.Vector4() } },
      transparent: true, depthWrite: false, side: THREE.DoubleSide,
      // Fire adds its light and smoke hides what is behind it, in one go.
      blending: THREE.CustomBlending, blendSrc: THREE.OneFactor, blendDst: THREE.OneMinusSrcAlphaFactor, blendEquation: THREE.AddEquation,
      vertexShader: /* glsl */ `
        attribute vec4 place; // middle and size
        attribute vec4 puff; // heat, thickness, seed, dust
        varying vec4 vPuff;
        varying vec2 vAt;
        varying vec3 vSun;
        varying float vClose;
        varying float vHigh;
        varying vec3 vPlace;
        uniform vec3 sun;
        uniform float road;
        void main() {
          vPuff = puff;
          float a = puff.z * 6.283;
          vec4 p = viewMatrix * vec4(place.xyz, 1.0);
          // One can always see the car through the smoke of its own tyres.
          vClose = puff.w > 2.0 ? smoothstep(1.0, 5.5, -p.z) : smoothstep(1.0, 7.0, -p.z);
          vAt = position.xy;
          vSun = mat3(viewMatrix) * sun;
          float c = cos(a), s = sin(a);
          p.xy += position.xy * place.w;
          vPuff.z = a;
          // How far above the road, along the upright of the view.
          vHigh = place.y - road + position.y * place.w * viewMatrix[1][1];
          vPlace = p.xyz;
          gl_Position = projectionMatrix * p;
        }`,
      fragmentShader: /* glsl */ `
        uniform sampler2D noise;
        uniform float time;
        varying vec4 vPuff;
        varying vec2 vAt;
        varying vec3 vSun;
        varying float vClose;
        varying float vHigh;
        varying vec3 vPlace;
        uniform vec4 own; // the car being driven, as the camera sees it, and whether there is one
        void main() {
          float r = length(vAt);
          if (r > 1.0) discard;
          float c = cos(vPuff.z), s = sin(vPuff.z);
          vec2 q = mat2(c, s, -s, c) * vAt;
          float n = texture2D(noise, q * 0.33 + vPuff.z).r;
          float m = texture2D(noise, q * 0.8 - vPuff.z * 1.7 + time * 0.05).r;
          float lump = n * 0.65 + m * 0.35;
          float body = smoothstep(0.0, 0.45, (1.0 - r) + (lump - 0.55) * 0.9) * smoothstep(1.0, 0.8, r);
          float alpha = clamp(body * vPuff.y * 1.6, 0.0, 1.0) * vClose;
          float white = clamp(vPuff.w - 2.0, 0.0, 1.0);
          // Down on the road the edge is ragged, not cut off.
          alpha *= white > 0.0 ? smoothstep(0.26, 1.0, vHigh) * smoothstep(-0.1, 1.1, vHigh + (lump - 0.5) * 1.6) : smoothstep(-0.1, 1.6, vHigh);
          if (white * own.w > 0.0 && vPlace.z > own.z - 1.5) {
            // Between the eye and the car: how far beside the car one looks past it, in metres.
            vec2 past = vPlace.xy * (own.z / vPlace.z) - own.xy;
            alpha *= mix(1.0, 0.13 + 0.87 * smoothstep(0.9, 2.5, length(past * vec2(0.75, 1.3))), white);
          }
          // Glowing gas, white hot to dull red, brightest in the folds.
          float heat = clamp(vPuff.x * (0.55 + 1.1 * lump), 0.0, 1.3);
          vec3 glow = vec3(4.2, 1.15, 0.14) * pow(heat, 3.0) * (0.25 + 1.5 * lump * lump * 2.0) + vec3(1.1, 0.13, 0.012) * heat * smoothstep(0.12, 0.4, heat);
          // A round puff of smoke in the sun.
          vec3 up = normalize(vec3(vAt + (vec2(n, m) - 0.5) * 0.9, sqrt(max(0.05, 1.0 - r * r))));
          float sunny = 0.35 + 0.65 * clamp(dot(up, vSun) * 0.6 + 0.4, 0.0, 1.0);
          vec3 smoke = mix(vec3(0.03, 0.028, 0.027), vec3(0.34, 0.3, 0.25), min(vPuff.w, 1.6)) * sunny * (0.7 + 0.6 * lump);
          smoke = mix(smoke, vec3(0.86, 0.88, 0.92) * (0.42 + 0.58 * sunny) * (0.8 + 0.35 * lump), white);
          gl_FragColor = vec4((smoke + glow) * alpha, alpha);
        }`,
    }));
    this.cloud.frustumCulled = false;
    this.cloud.renderOrder = 5;
    this.pieces = new THREE.InstancedMesh(new THREE.BoxGeometry(1, 0.12, 0.6), new THREE.MeshLambertMaterial(), CHUNKS);
    this.pieces.setColorAt(0, new THREE.Color());
    this.pieces.frustumCulled = false;
    this.pieces.castShadow = true;
    this.scorch = new THREE.MeshBasicMaterial({ map: softSpot, color: 0x050403, transparent: true, opacity: 0.9, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -3, polygonOffsetUnits: -3 });
    this.clouds.add(this.cloud);
    this.group.add(this.pieces);
    this.group.visible = false;
  }

  dispose(): void {
    this.cloud.geometry.dispose();
    this.cloud.material.uniforms.noise.value.dispose();
    this.cloud.material.dispose();
    this.pieces.geometry.dispose();
    (this.pieces.material as THREE.Material).dispose();
    this.pieces.dispose();
    this.scorch.dispose();
  }

  private puff(p: Partial<Puff> & { x: number; y: number; z: number }): void {
    if (this.puffs.length >= PUFFS) this.puffs.shift();
    this.puffs.push({ vx: 0, vy: 0, vz: 0, age: 0, life: 2, size: 2, grow: 3, heat: 0, cool: 0.6, thick: 0.8, drag: 1.5, rise: 3, seed: Math.random(), dust: 0, ...p });
  }

  /** `at` is on the road, under the middle of the tank, which lay along (tx, tz). */
  start(at: { x: number; y: number; z: number }, tx: number, tz: number, listener: { x: number; y: number; z: number }): void {
    const r = Math.random;
    const burst = (along: number, count: number, power: number) => {
      const [bx, by, bz] = [at.x + tx * along, at.y + 2.3, at.z + tz * along];
      for (let i = 0; i < count; i++) {
        const [a, up, v] = [r() * 6.283, r() ** 0.7, power * (0.35 + r() * 0.75)];
        const flat = Math.sqrt(1 - up * up);
        this.puff({
          x: bx + tx * (r() - 0.5) * 5, y: by + r(), z: bz + tz * (r() - 0.5) * 5, vx: Math.cos(a) * flat * v, vy: up * v * 0.95, vz: Math.sin(a) * flat * v,
          life: 5 + r() * 8, size: 1.8 + r() * 1.8, grow: 5 + r() * 4.5, heat: 0.8 + r() * 0.35, cool: 0.16 + r() * 0.3, thick: 0.95, drag: 1.9, rise: 5.5,
        });
      }
    };
    burst(0, 100, 38);
    this.later.push({ left: 0.18, run: () => burst(3.6, 50, 30) }, { left: 0.38, run: () => burst(-3.8, 55, 33) });
    // The stem that draws the cloud up after it.
    for (let i = 0; i < 7; i++) {
      this.later.push({ left: 0.35 + i * 0.22, run: () => {
        for (let k = 0; k < 8; k++) this.puff({
          x: at.x + (r() - 0.5) * 6, y: at.y + 2 + r() * 3, z: at.z + (r() - 0.5) * 6, vx: (r() - 0.5) * 5, vy: 13 + r() * 9, vz: (r() - 0.5) * 5,
          life: 6 + r() * 8, size: 2.4 + r() * 1.5, grow: 2.6 + r() * 1.6, heat: 0.95 - i * 0.04, cool: 0.2 + r() * 0.2, thick: 0.95, drag: 0.7, rise: 5,
        });
      } });
    }
    // Dust driven outwards along the ground by the pressure wave.
    for (let i = 0; i < 44; i++) {
      const a = (i / 44) * 6.283 + r() * 0.1;
      const v = 40 + r() * 14;
      this.puff({ x: at.x + Math.cos(a) * 4, y: at.y + 0.8, z: at.z + Math.sin(a) * 4, vx: Math.cos(a) * v, vy: 0.4 + r(), vz: Math.sin(a) * v, life: 1.6 + r(), size: 1.2, grow: 2.6, thick: 0.32, drag: 1.7, rise: 0.4, dust: 1 });
    }
    // Sparks and torn metal.
    for (let i = 0; i < 60; i++) {
      const [a, v] = [r() * 6.283, 14 + r() * 26];
      this.puff({ x: at.x, y: at.y + 2, z: at.z, vx: Math.cos(a) * v, vy: 8 + r() * 24, vz: Math.sin(a) * v, life: 1.2 + r() * 1.8, size: 0.16 + r() * 0.18, grow: 0, heat: 1.15, cool: 0.35, thick: 1, drag: 0.25, rise: -9.8 });
    }
    for (let i = 0; i < 36; i++) {
      if (this.chunks.length >= CHUNKS) this.chunks.shift();
      const [a, v] = [r() * 6.283, 6 + r() * 20];
      this.chunks.push({ x: at.x + tx * (r() - 0.5) * 8, y: at.y + 2, z: at.z + tz * (r() - 0.5) * 8, vx: Math.cos(a) * v, vy: 8 + r() * 18, vz: Math.sin(a) * v, a: r() * 6, b: r() * 6, spin: 4 + r() * 12, size: 0.3 + r() * r() * 1.5, floor: at.y + 0.05, age: 0, life: MARK, color: 0x15110f });
    }
    this.fires.push({ x: at.x, y: at.y, z: at.z, tx, tz, age: 0, due: 0 });
    const mark = new THREE.Mesh(new THREE.PlaneGeometry(26, 26).rotateX(-Math.PI / 2), this.scorch);
    mark.renderOrder = 1;
    this.group.add(mark);
    this.marks.push({ mesh: mark, x: at.x, y: at.y + 0.04, z: at.z, age: 0 });
    Object.assign(this.light, { x: at.x, y: at.y + 7, z: at.z, power: 1 });
    this.time = 0;
    this.cloud.material.uniforms.road.value = at.y;
    const far = Math.hypot(at.x - listener.x, at.y - listener.y, at.z - listener.z);
    this.later.push({ left: far / SOUND, run: () => { this.shake = Math.max(this.shake, Math.min(1, 45 / (far + 20))); } });
    this.onBang(far);
    this.group.visible = true;
  }

  /** A car crash of `force` m/s at a place on it: sparks, splinters in the colours given, and dust. `floor` is the road. */
  crash(at: Spot3, push: Spot3, speed: Spot3, force: number, floor: number, colors: number[]): void {
    const r = Math.random;
    const back = Math.hypot(push.x, push.z) || 1;
    // Away from what was hit, and on with the car.
    const spray = (v: number) => {
      const a = r() * 6.283;
      return { vx: speed.x * 0.5 + (Math.cos(a) - (push.x / back) * 0.5) * v, vz: speed.z * 0.5 + (Math.sin(a) - (push.z / back) * 0.5) * v };
    };
    for (let i = Math.min(45, force * 3); i > 0; i--) {
      this.puff({ x: at.x, y: at.y, z: at.z, ...spray(2 + r() * (3 + force * 0.7)), vy: 1 + r() * (2 + force * 0.4), life: 0.3 + r() * 0.7, size: 0.025 + r() * 0.035, grow: 0, heat: 1.15, cool: 0.7, thick: 1, drag: 0.4, rise: -9.8 });
    }
    if (force > 2) {
      for (let i = Math.min(26, force * 1.6); i > 0; i--) {
        if (this.chunks.length >= CHUNKS) this.chunks.shift();
        this.chunks.push({ x: at.x + r() * 0.4 - 0.2, y: at.y + r() * 0.3, z: at.z + r() * 0.4 - 0.2, ...spray(1 + r() * (2 + force * 0.45)), vy: 1.5 + r() * (2 + force * 0.35), a: r() * 6, b: r() * 6, spin: 6 + r() * 18, size: 0.03 + r() * r() * 0.2, floor: floor + 0.02, age: 0, life: 25 + r() * 10, color: colors[Math.floor(r() * colors.length)] });
      }
    }
    if (force > 3) {
      for (let i = Math.min(9, force * 0.6); i > 0; i--) this.puff({ x: at.x, y: Math.max(floor + 0.5, at.y - 0.2), z: at.z, ...spray(1.5 + r() * 2.5), vy: 0.6 + r(), life: 1 + r() * 1.6, size: 0.4, grow: 1.2, thick: 0.15, drag: 1.6, rise: 0.5, dust: 1 });
    }
    this.wake(floor);
  }

  /** A few sparks while metal rubs along something. */
  scrape(at: Spot3, speed: Spot3, floor: number): void {
    const r = Math.random;
    for (let i = 0; i < 3; i++) this.puff({ x: at.x, y: at.y, z: at.z, vx: speed.x * (0.3 + r() * 0.5) + r() * 3 - 1.5, vy: 0.5 + r() * 2.5, vz: speed.z * (0.3 + r() * 0.5) + r() * 3 - 1.5, life: 0.25 + r() * 0.4, size: 0.018 + r() * 0.022, grow: 0, heat: 1.15, cool: 0.8, thick: 1, drag: 0.4, rise: -9.8 });
    this.wake(floor);
  }

  /** Thick white smoke from a tyre scraping over the road, `much` from 0 to 1. */
  tyre(at: Spot3, speed: Spot3, much: number, floor: number): void {
    const r = Math.random;
    // Thrown out along the way the car goes, then it hangs in the air and swells far over the height of the car.
    const m = Math.min(1, much);
    this.puff({
      x: at.x + (r() - 0.5) * 0.4, y: at.y + 0.2, z: at.z + (r() - 0.5) * 0.4, vx: speed.x * 0.3 + (r() - 0.5) * 2.4, vy: 0.4 + r() * 0.9, vz: speed.z * 0.3 + (r() - 0.5) * 2.4,
      life: 0.9 + m * m * (1.6 + r() * 1.8), size: 0.3 + r() * 0.2, grow: 1 + m * (1.1 + r() * 0.9), thick: 0.07 + 0.4 * m * m, drag: 1.7, rise: 0.35 + r() * 0.35, dust: 3,
    });
    this.wake(floor);
  }

  /** One puff from a broken engine; the worse it is, the blacker, with flames at the end. */
  steam(at: Spot3, speed: Spot3, harm: number, floor: number): void {
    const r = Math.random;
    this.puff({
      x: at.x + (r() - 0.5) * 0.6, y: at.y, z: at.z + (r() - 0.5) * 0.4, vx: speed.x * 0.55 + r() - 0.5, vy: 1 + r() * 0.8, vz: speed.z * 0.55 + r() - 0.5,
      life: 1.4 + r() * 1.4, size: 0.22, grow: 0.95, thick: 0.18 + 0.3 * harm, drag: 0.9, rise: 1.1, dust: Math.max(0, 1.5 - harm * 1.5),
    });
    if (harm > 0.92) {
      for (let i = 0; i < 7; i++) {
        // Wide and slow at the foot, narrow and fast at the tip.
        const out = r() - 0.5;
        this.puff({
          x: at.x + out * 0.6, y: at.y - 0.12 + r() * 0.12, z: at.z + (r() - 0.5) * 0.4, vx: speed.x * 0.85 - out * 0.8, vy: 0.5 + r() * 0.9, vz: speed.z * 0.85, life: 0.22 + r() * 0.3,
          size: 0.17 + r() * 0.1, grow: -0.3, heat: 0.6 + r() * 0.25, cool: 1.3, thick: 0.3, drag: 0.4, rise: 4,
        });
      }
    }
    this.wake(floor);
  }

  private wake(floor: number): void {
    // Smoke thins out just above the road; an explosion going on knows better where that is.
    if (!this.fires.length) this.cloud.material.uniforms.road.value = floor - 0.25;
    this.group.visible = true;
  }

  /** A deep thump, a crack and a long rumble, later and duller with distance. */
  bang(far: number): void {
    try {
      const { audio, out } = speakers();
      const start = audio.currentTime + far / SOUND;
      const loud = audio.createGain();
      loud.gain.value = Math.min(1, 55 / (far + 30));
      loud.connect(audio.createDynamicsCompressor()).connect(out);
      const noise = audio.createBuffer(1, audio.sampleRate * 5, audio.sampleRate);
      const data = noise.getChannelData(0);
      for (let i = 0; i < data.length; i++) data[i] = Math.random() * 2 - 1;
      for (const [from, to, length, volume] of [[7_000, 300, 0.5, 0.9], [900, 45, 4.8, 1.5]]) {
        const source = audio.createBufferSource();
        source.buffer = noise;
        const filter = audio.createBiquadFilter();
        filter.type = 'lowpass';
        filter.frequency.setValueAtTime(Math.max(90, from / (1 + far / 120)), start);
        filter.frequency.exponentialRampToValueAtTime(to, start + length);
        const gain = audio.createGain();
        gain.gain.setValueAtTime(0.0001, start);
        gain.gain.exponentialRampToValueAtTime(volume, start + 0.012);
        gain.gain.exponentialRampToValueAtTime(0.0001, start + length);
        source.connect(filter).connect(gain).connect(loud);
        source.start(start);
        source.stop(start + length);
      }
      const thump = audio.createOscillator();
      thump.frequency.setValueAtTime(75, start);
      thump.frequency.exponentialRampToValueAtTime(22, start + 1.1);
      const gain = audio.createGain();
      gain.gain.setValueAtTime(1.3, start);
      gain.gain.exponentialRampToValueAtTime(0.0001, start + 1.4);
      thump.connect(gain).connect(loud);
      thump.start(start);
      thump.stop(start + 1.5);
    } catch (e) {
      console.warn('No sound:', e);
    }
  }

  /** `own` is the car being driven: the smoke of its tyres never hides it from the driver. */
  update(dt: number, camera: THREE.Camera, origin: FloatingOrigin, own: Spot3 | null = null): void {
    this.clock += dt;
    if (!this.group.visible) return;
    this.time += dt;
    for (let i = this.later.length - 1; i >= 0; i--) if ((this.later[i].left -= dt) <= 0) this.later.splice(i, 1)[0].run();
    this.burn(dt);

    for (let i = this.puffs.length - 1; i >= 0; i--) {
      const p = this.puffs[i];
      p.age += dt;
      if (p.age > p.life) {
        this.puffs.splice(i, 1);
        continue;
      }
      const slow = Math.exp(-p.drag * dt);
      p.vx = p.vx * slow + 0.5 * dt; // a light wind
      p.vz *= slow;
      p.vy = p.vy * slow + p.rise * dt;
      p.x += p.vx * dt;
      p.y += p.vy * dt;
      p.z += p.vz * dt;
      p.size += p.grow * dt * Math.exp(-p.age * 0.55);
    }
    // Furthest first, so that nearer smoke covers what is behind.
    const eye = camera.position;
    const seen = own ? new THREE.Vector3(own.x - origin.x, own.y, own.z - origin.z).applyMatrix4(camera.matrixWorldInverse) : null;
    this.cloud.material.uniforms.own.value.set(seen?.x ?? 0, seen?.y ?? 0, seen?.z ?? 0, Number(seen !== null && seen.z < 0));
    const [ex, ez] = [eye.x + origin.x, eye.z + origin.z];
    const order = this.puffs.map((p) => ({ p, d: (p.x - ex) ** 2 + (p.y - eye.y) ** 2 + (p.z - ez) ** 2 })).sort((a, b) => b.d - a.d);
    order.forEach(({ p }, i) => {
      const t = p.age / p.life;
      this.places.setXYZW(i, p.x - origin.x, p.y, p.z - origin.z, p.size);
      this.states.setXYZW(i, Math.max(0, p.heat - p.cool * p.age), p.thick * Math.min(1, p.age * 14) * Math.min(1, (1 - t) * 2.2), p.seed, p.dust);
    });
    this.cloud.geometry.instanceCount = order.length;
    this.cloud.visible = order.length > 0;
    this.places.needsUpdate = this.states.needsUpdate = true;
    this.cloud.material.uniforms.time.value = this.time;

    const [m, q, e, at, size] = [new THREE.Matrix4(), new THREE.Quaternion(), new THREE.Euler(), new THREE.Vector3(), new THREE.Vector3()];
    for (let i = this.chunks.length - 1; i >= 0; i--) {
      const c = this.chunks[i];
      c.age += dt;
      if (c.age > c.life) {
        this.chunks.splice(i, 1);
        continue;
      }
      if (c.y > c.floor || c.vy > 0) {
        c.vy -= 9.81 * dt;
        c.x += c.vx * dt;
        c.y += c.vy * dt;
        c.z += c.vz * dt;
        c.a += c.spin * dt;
        c.b += c.spin * 0.6 * dt;
        if (c.y <= c.floor) {
          c.y = c.floor;
          c.vy = c.vy < -4 ? -c.vy * 0.25 : 0;
          c.vx *= 0.45;
          c.vz *= 0.45;
          if (c.vy === 0) c.a = 0;
        }
      }
    }
    const tint = new THREE.Color();
    this.chunks.forEach((c, i) => this.pieces.setColorAt(i, tint.set(c.color)));
    if (this.pieces.instanceColor) this.pieces.instanceColor.needsUpdate = true;
    this.chunks.forEach((c, i) => this.pieces.setMatrixAt(i, m.compose(at.set(c.x - origin.x, c.y, c.z - origin.z), q.setFromEuler(e.set(c.a, c.b, 0)), size.setScalar(c.size))));
    this.pieces.count = this.chunks.length;
    this.pieces.visible = this.chunks.length > 0;
    this.pieces.instanceMatrix.needsUpdate = true;

    for (let i = this.marks.length - 1; i >= 0; i--) {
      const k = this.marks[i];
      k.age += dt;
      k.mesh.position.set(k.x - origin.x, k.y, k.z - origin.z);
      if (k.age < MARK) continue;
      this.group.remove(k.mesh);
      k.mesh.geometry.dispose();
      this.marks.splice(i, 1);
    }
    this.shake = Math.max(0, this.shake - dt * 0.75);
    if (!this.puffs.length && !this.chunks.length && !this.marks.length && !this.fires.length) this.group.visible = false;
  }

  /** The flash, then the flicker of the burning wreck, and new flames and smoke from it. */
  private burn(dt: number): void {
    const r = Math.random;
    let glow = 0;
    for (let i = this.fires.length - 1; i >= 0; i--) {
      const f = this.fires[i];
      f.age += dt;
      if (f.age > BURN) {
        this.fires.splice(i, 1);
        continue;
      }
      const left = Math.min(1, (BURN - f.age) / 15);
      glow = Math.max(glow, 0.05 * left * (0.8 + r() * 0.4));
      for (f.due += dt * 22 * left; f.due > 1; f.due--) {
        const along = (r() - 0.5) * 8;
        const smoky = r() < 0.42;
        this.puff({
          x: f.x + f.tx * along + (r() - 0.5) * 2, y: f.y + 0.8 + r() * 1.5, z: f.z + f.tz * along + (r() - 0.5) * 2, vx: (r() - 0.5) * 1.5, vy: 2.5 + r() * 2.5, vz: (r() - 0.5) * 1.5,
          ...(smoky ? { life: 5 + r() * 4, size: 1.3, grow: 1.7, heat: 0.25, cool: 0.4, thick: 0.6, drag: 0.4, rise: 1.6 } : { life: 0.8 + r() * 0.7, size: 0.9 + r() * 0.8, grow: 0.3, heat: 0.85, cool: 0.55, thick: 0.75, drag: 0.6, rise: 4 }),
        });
      }
    }
    const flash = Math.exp(-this.time * 1.1) * (this.time < 0.06 ? this.time / 0.06 : 1);
    this.light.power = this.fires.length ? Math.max(flash, glow) : 0;
  }

  /** Shakes the view; to be called once the camera is in place. */
  rattle(camera: THREE.Camera): void {
    if (this.shake <= 0) return;
    const s = this.shake * this.shake;
    const wave = (n: number) => Math.sin(this.clock * n) * s;
    camera.position.x += wave(61) * 0.35;
    camera.position.y += wave(73) * 0.35;
    camera.rotation.x += wave(53) * 0.035;
    camera.rotation.z += wave(47) * 0.045;
  }
}
