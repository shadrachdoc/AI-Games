import * as THREE from 'three';
import type { FloatingOrigin } from '../engine/FloatingOrigin.ts';
import { BLOCK_SIZE, SEED } from '../config.ts';
import type { TileData } from './buildTile.ts';
import { GRASS_CELLS, groundAt, LAWN_BIT } from './grass.ts';
import { hash } from './noise.ts';

/** Grass is planted in squares of this many metres, and drawn out to this far, more thinly with distance. */
const PATCH = 10;
const NEAR = 18;
const FAR = 75;
/** Blades in one patch of a square metre: all of them close by, only the first few further off. */
const BLADES = 110;
const FEW = 22;
const STRIDE = 11;
const MOST = [2_400, 9_500];

/**
 * One square metre of grass, its blades in order of importance. Each corner has `root`: place in the patch, share
 * of the height, side of the blade; and `blade`: how far it leans, which way, its rank, and 1 for seed heads.
 */
function tuft(blades: number): THREE.InstancedBufferGeometry {
  let seed = 0;
  const r = () => hash(seed++, 7, SEED + 62) / 2 ** 32;
  const root: number[] = [];
  const blade: number[] = [];
  const index: number[] = [];
  for (let b = 0; b < blades; b++) {
    const [x, z, lean, turn, long] = [r() - 0.5, r() - 0.5, 0.15 + r() * 0.55, r() * 6.283, 0.55 + r() * 0.5];
    // Now and then a stalk with a seed head stands above the rest.
    const seedy = b % 8 === 3;
    const first = root.length / 4;
    const put = (up: number, side: number, kind: number) => {
      root.push(x * 1.15, z * 1.15, up * (seedy ? long * 1.45 : long), side);
      blade.push(seedy ? lean * 0.6 : lean, turn, b / BLADES, kind);
    };
    put(0, -1, 0);
    put(0, 1, 0);
    put(0.55, -0.8, 0);
    put(0.55, 0.8, 0);
    if (seedy) {
      put(0.8, -0.35, 0);
      put(0.8, 0.35, 0);
      put(0.9, -1.25, 1);
      put(0.9, 1.25, 1);
      put(1.06, 0, 1);
      index.push(first + 4, first + 5, first + 6, first + 5, first + 7, first + 6, first + 6, first + 7, first + 8);
      index.push(first + 2, first + 3, first + 4, first + 3, first + 5, first + 4);
    } else {
      put(1, 0, 0);
      index.push(first + 2, first + 3, first + 4);
    }
    index.push(first, first + 1, first + 2, first + 1, first + 3, first + 2);
  }
  const g = new THREE.InstancedBufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(new Float32Array((root.length / 4) * 3), 3));
  // Worked out while drawing, but without any here three.js would light every face flat.
  g.setAttribute('normal', new THREE.BufferAttribute(new Int8Array((root.length / 4) * 3), 3, true));
  g.setAttribute('root', new THREE.BufferAttribute(new Float32Array(root), 4));
  g.setAttribute('blade', new THREE.BufferAttribute(new Float32Array(blade), 4));
  g.setIndex(index);
  return g;
}

/** Cars that press the grass flat. */
const PRESSED = 6;

function grassMaterial(time: { value: number }, pressed: { value: THREE.Vector4[] }): THREE.Material {
  const material = new THREE.MeshLambertMaterial({ side: THREE.DoubleSide });
  material.defines = { FEW_TAPS: '' };
  material.onBeforeCompile = (shader) => {
    shader.uniforms.time = time;
    shader.uniforms.pressed = pressed;
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', /* glsl */ `#include <common>
        attribute vec4 root;
        attribute vec4 blade;
        attribute vec4 place; // foot of the patch and height of the grass
        attribute vec4 lie; // slope of the ground, turn, chance
        attribute vec3 tint;
        uniform float time;
        uniform vec4 pressed[${PRESSED}];
        varying vec3 vTint;`)
      .replace('#include <beginnormal_vertex>', /* glsl */ `
        float turned = lie.z + blade.y;
        vec2 way = vec2(cos(turned), sin(turned));
        // Lit mostly like the ground it stands on, so that a field is one soft surface.
        vec3 objectNormal = normalize(vec3(-lie.x + way.x * 0.35, 1.0, -lie.y + way.y * 0.35));`)
      .replace('#include <begin_vertex>', /* glsl */ `
        float c = cos(lie.z), s = sin(lie.z);
        vec2 at = mat2(c, s, -s, c) * root.xy;
        vec3 foot = place.xyz + vec3(at.x, dot(at, lie.xy), at.y);
        float away = distance((modelMatrix * vec4(foot, 1.0)).xyz, cameraPosition);
        // Thins out blade by blade with distance; those that stay get wider to make up for it.
        float share = mix(1.0, ${(FEW / BLADES).toFixed(4)}, smoothstep(6.0, ${NEAR.toFixed(1)}, away)) * (1.0 - smoothstep(${(FAR * 0.45).toFixed(1)}, ${FAR.toFixed(1)}, away) * 0.9);
        float grown = clamp((share - blade.z) * 24.0, 0.0, 1.0) * (1.0 - smoothstep(${(FAR * 0.75).toFixed(1)}, ${FAR.toFixed(1)}, away + lie.w * 8.0));
        float tall = place.w * root.z * grown;
        // Under a car it lies flat, or it would grow through the floor.
        for (int i = 0; i < ${PRESSED}; i++) {
          vec2 off = (modelMatrix * vec4(foot, 1.0)).xz - pressed[i].xy;
          vec2 own = vec2(dot(off, vec2(pressed[i].w, -pressed[i].z)), dot(off, pressed[i].zw));
          if (abs(own.x) < 1.0 && abs(own.y) < 2.5) tall = min(tall, 0.05);
        }
        float bend = blade.x * root.z * root.z;
        float gust = sin(time * 1.3 + foot.x * 0.21 + foot.z * 0.13) * 0.6 + sin(time * 2.9 + foot.x * 0.9 - foot.z * 0.7 + blade.y) * 0.25;
        vec2 sway = vec2(0.13, 0.07) * gust * root.z * root.z;
        float wide = (blade.w > 0.5 ? 0.0055 : 0.0062) * (1.0 + away * 0.13) * root.w * min(1.0, grown * 3.0);
        vec3 transformed = foot + vec3((way.x * bend + sway.x) * tall, tall * (1.0 - bend * 0.35), (way.y * bend + sway.y) * tall) + vec3(-way.y, 0.0, way.x) * wide;
        // Dark at the foot, fresh and bright towards the tip; stalks end in brown seed heads.
        vTint = tint * mix(0.6, 1.4, smoothstep(0.0, 0.9, root.z)) * (0.85 + 0.3 * fract(blade.y * 7.0));
        vTint = mix(vTint, vec3(0.3, 0.2, 0.1), blade.w * 0.75);`);
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', '#include <common>\nvarying vec3 vTint;')
      .replace('#include <color_fragment>', 'diffuseColor.rgb = vTint;')
      // Both sides of a blade are lit alike.
      .replace('#include <normal_fragment_begin>', 'float faceDirection = 1.0;\nvec3 normal = normalize(vNormal);\nvec3 nonPerturbedNormal = normal;');
  };
  return material;
}

interface Layer { mesh: THREE.Mesh<THREE.InstancedBufferGeometry>; buffer: THREE.InstancedInterleavedBuffer; count: number }

/** Blades of grass round the camera, on everything green. */
export class GrassView {
  readonly group = new THREE.Group();
  /** Patches being drawn now. */
  count = 0;
  private readonly time = { value: 0 };
  private readonly pressed = { value: Array.from({ length: PRESSED }, () => new THREE.Vector4(1e9, 1e9, 0, 1)) };
  private readonly layers: Layer[];
  private readonly cells = new Map<string, Float32Array | null>();
  private blocks = new Map<string, TileData>();
  private readonly from = new THREE.Vector3(Infinity, 0, 0);
  private readonly look = new THREE.Vector3();
  private readonly origin: FloatingOrigin;
  private readonly at = { x: 0, z: 0 };
  private version = -1;
  private stale = true;

  constructor(origin: FloatingOrigin) {
    this.origin = origin;
    const material = grassMaterial(this.time, this.pressed);
    this.layers = [BLADES, FEW].map((blades, i) => {
      const geometry = tuft(blades);
      const buffer = new THREE.InstancedInterleavedBuffer(new Float32Array(MOST[i] * STRIDE), STRIDE).setUsage(THREE.DynamicDrawUsage) as THREE.InstancedInterleavedBuffer;
      geometry.setAttribute('place', new THREE.InterleavedBufferAttribute(buffer, 4, 0));
      geometry.setAttribute('lie', new THREE.InterleavedBufferAttribute(buffer, 4, 4));
      geometry.setAttribute('tint', new THREE.InterleavedBufferAttribute(buffer, 3, 8));
      const mesh = new THREE.Mesh(geometry, material);
      mesh.frustumCulled = false;
      mesh.receiveShadow = true;
      this.group.add(mesh);
      return { mesh, buffer, count: 0 };
    });
    origin.onShift(() => this.settle());
  }

  /** Tells it where cars stand, the nearest first, and which way they face. */
  press(cars: { x: number; z: number; tx: number; tz: number }[]): void {
    this.pressed.value.forEach((v, i) => {
      const c = cars[i];
      if (c) v.set(c.x - this.origin.x, c.z - this.origin.z, c.tx, c.tz);
      else v.set(1e9, 1e9, 0, 1);
    });
  }

  /** `at` is where the view really is, `version` goes up when the blocks change. */
  update(dt: number, camera: THREE.Camera, blocks: () => TileData[], version: number, height: number): void {
    this.time.value += dt;
    this.group.visible = height < FAR;
    if (!this.group.visible) return;
    if (version !== this.version) {
      this.version = version;
      const now = new Map(blocks().map((t) => [`${t.ix}/${t.iz}`, t]));
      // Only what stands on a block that came or went is planted again.
      const side = BLOCK_SIZE / PATCH;
      for (const key of this.cells.keys()) {
        const block = key.split('/').map((v) => Math.floor(Number(v) / side)).join('/');
        if (now.get(block) !== this.blocks.get(block)) this.cells.delete(key);
      }
      this.blocks = now;
      this.stale = true;
    }
    const x = camera.position.x + this.origin.x;
    const z = camera.position.z + this.origin.z;
    const look = camera.getWorldDirection(new THREE.Vector3());
    if (!this.stale && Math.hypot(x - this.from.x, z - this.from.z) < 1.5 && look.dot(this.look) > 0.995) return;
    this.from.set(x, 0, z);
    this.look.copy(look);
    this.stale = !this.choose(x, z, look);
    this.settle();
  }

  private settle(): void {
    this.group.position.set(this.at.x - this.origin.x, 0, this.at.z - this.origin.z);
  }

  /** Fills the buffers with the patches in view; false if some still have to be planted. */
  private choose(x: number, z: number, look: THREE.Vector3): boolean {
    this.at.x = Math.floor(x / PATCH) * PATCH;
    this.at.z = Math.floor(z / PATCH) * PATCH;
    for (const l of this.layers) l.count = 0;
    const start = performance.now();
    let complete = true;
    const flat = Math.hypot(look.x, look.z);
    const reach = Math.ceil(FAR / PATCH);
    const [ci, cj] = [Math.floor(x / PATCH), Math.floor(z / PATCH)];
    for (let ring = 0; ring <= reach; ring++) {
      for (let j = -ring; j <= ring; j++) {
        for (let i = -ring; i <= ring; i += Math.abs(j) === ring ? 1 : Math.max(1, ring * 2)) {
          const [gx, gz] = [ci + i, cj + j];
          const [mx, mz] = [(gx + 0.5) * PATCH - x, (gz + 0.5) * PATCH - z];
          const far = Math.hypot(mx, mz);
          if (far > FAR + PATCH * 0.7) continue;
          // Behind the view, unless it looks steeply down.
          if (far > PATCH * 1.6 && flat > 0.5 && (mx * look.x + mz * look.z) / flat < far * 0.42 - PATCH) continue;
          const key = `${gx}/${gz}`;
          let cell = this.cells.get(key);
          if (cell === undefined) {
            if (ring > 1 && performance.now() - start > 1.5) {
              complete = false;
              continue;
            }
            cell = this.plant(gx, gz);
            this.cells.set(key, cell);
          }
          if (cell) this.copy(cell, gx * PATCH - this.at.x, gz * PATCH - this.at.z, far - PATCH * 0.71 < NEAR ? 0 : 1);
        }
      }
    }
    this.count = 0;
    for (const l of this.layers) {
      l.mesh.geometry.instanceCount = l.count;
      l.mesh.visible = l.count > 0;
      this.count += l.count;
      l.buffer.clearUpdateRanges();
      l.buffer.addUpdateRange(0, l.count * STRIDE);
      l.buffer.needsUpdate = true;
    }
    if (this.cells.size > 1_500) this.cells.clear();
    return complete;
  }

  private copy(cell: Float32Array, dx: number, dz: number, level: number): void {
    const l = this.layers[level];
    const n = Math.min(cell.length / STRIDE, l.buffer.count - l.count);
    const to = l.buffer.array as Float32Array;
    let o = l.count * STRIDE;
    to.set(n * STRIDE === cell.length ? cell : cell.subarray(0, n * STRIDE), o);
    for (let i = 0; i < n; i++, o += STRIDE) {
      to[o] += dx;
      to[o + 2] += dz;
    }
    l.count += n;
  }

  /** The patches in one square, relative to its corner; null if nothing grows there. */
  private plant(gx: number, gz: number): Float32Array | null {
    const [wx, wz] = [gx * PATCH, gz * PATCH];
    const [ix, iz] = [Math.floor(wx / BLOCK_SIZE), Math.floor(wz / BLOCK_SIZE)];
    const tile = this.blocks.get(`${ix}/${iz}`);
    const grass = tile?.grass;
    if (!tile || !grass) return null;
    const [lx, lz] = [wx - ix * BLOCK_SIZE, wz - iz * BLOCK_SIZE];
    const out: number[] = [];
    const ground = { h: 0, r: 0, g: 0, b: 0 };
    const n = GRASS_CELLS;
    const add = (x: number, y: number, z: number, cm: number, sx: number, sz: number, green: boolean, k: number) => {
      const chance = hash(ix * n + k, iz * n + 1, SEED + 63) / 2 ** 32;
      if (green) [ground.r, ground.g, ground.b] = LAWN_TINT;
      else groundAt(tile.positions, tile.colors, x, z, ground);
      const bright = (0.88 + chance * 0.3) / 255;
      out.push(x - lx, y, z - lz, cm / 100, sx, sz, chance * 6.283, chance, ground.r * bright, ground.g * bright, ground.b * bright);
    };
    for (let j = lz; j < lz + PATCH; j++) {
      for (let i = lx; i < lx + PATCH; i++) {
        const k = j * n + i;
        const cm = grass.tall[k];
        if (!cm) continue;
        const h = grass.heights[k];
        const slope = (a: number, b: number) => {
          const [p, q] = [grass.tall[a] ? grass.heights[a] : h, grass.tall[b] ? grass.heights[b] : h];
          const v = ((q - p) * grass.step) / (Number(grass.tall[a] > 0) + Number(grass.tall[b] > 0) || 1);
          return Math.abs(v) < 1.5 ? v : 0;
        };
        add(i + 0.5, grass.base + h * grass.step, j + 0.5, cm & (LAWN_BIT - 1), slope(i ? k - 1 : k, i < n - 1 ? k + 1 : k), slope(j ? k - n : k, j < n - 1 ? k + n : k), (cm & LAWN_BIT) > 0, k);
      }
    }
    for (let m = 0; m < grass.rows.length; m += 6) {
      const [x, y, z, sx, sz, edge] = grass.rows.subarray(m, m + 6);
      if (x < lx || x >= lx + PATCH || z < lz || z >= lz + PATCH) continue;
      groundAt(tile.positions, tile.colors, x, z, ground);
      if (!edge || ground.g > ground.r * 1.08) add(x, y, z, edge ? 46 : 30, sx, sz, !edge, m);
    }
    return out.length ? new Float32Array(out) : null;
  }
}

/** Colour of city lawns and median strips, 0 to 255 in linear light. */
export const LAWN_TINT = [42, 59, 9];
