import * as THREE from 'three';
import type { FloatingOrigin } from '../engine/FloatingOrigin.ts';
import type { TileData } from '../world/buildTile.ts';
import { BLOCK_SIZE } from '../config.ts';
import { COPY, GROUP } from './dress.ts';
import { hash } from '../world/noise.ts';
import { pieceGeometry, pieceMaterial } from './pieceMaterial.ts';
import { type Level, makePieces, PIECES } from './pieces.ts';

/** The camera may move and turn this much before the copies in view are picked again. */
const MOVE = 1;
const TURN = 0.995;
/** Room beside the view for what throws its shadow into it. */
const SHADOW_ROOM = 12;

const [FIRST_TREE, LAST_TREE] = [PIECES.indexOf('trunkA'), PIECES.indexOf('leavesB')];

interface Layer { mesh: THREE.InstancedMesh; paint: THREE.InstancedBufferAttribute; level: Level; count: number; room: number }

/** Invented names, sixteen to a sheet. */
function shopSigns(anisotropy: number): THREE.Texture {
  const canvas = document.createElement('canvas');
  canvas.width = 2048;
  canvas.height = 512;
  const g = canvas.getContext('2d')!;
  const names: [string, string, string, string][] = [
    ['Marlow & Finch', '#16302a', '#f0dfb4', 'Georgia'], ['HALF MOON DELI', '#8c1f1a', '#fff3d9', 'Arial Black'], ['Orrin Books', '#24344f', '#f2ead6', 'Georgia'], ['TILDA’S', '#e9dfc9', '#37302a', 'Georgia'],
    ['North Pier Coffee', '#2b211b', '#e8c48c', 'Trebuchet MS'], ['LAUNDRETTE', '#d8e4e6', '#1f5a78', 'Arial Black'], ['Quill Pharmacy', '#f0f2ee', '#18744a', 'Arial'], ['BRASS LANTERN', '#1b1b1d', '#d9a441', 'Georgia'],
    ['Pim’s Bakery', '#efc9b4', '#6d2b22', 'Georgia'], ['VERRICK HARDWARE', '#d99a1f', '#1e1a14', 'Arial Black'], ['Saffron House', '#5a1e34', '#f3c25a', 'Georgia'], ['CORNER GROCER', '#2c5b33', '#f4f0dc', 'Arial Black'],
    ['Otto Barber', '#f3efe6', '#a3211f', 'Trebuchet MS'], ['LOWELL RECORDS', '#111417', '#e9e9e4', 'Arial Black'], ['Fern & Clay', '#5f6f57', '#f5f1e4', 'Georgia'], ['NIGHT NOODLES', '#a62a1c', '#ffd87a', 'Arial Black'],
  ];
  names.forEach(([name, back, front, font], i) => {
    const [x, y] = [(i % 4) * 512, 384 - Math.floor(i / 4) * 128];
    g.fillStyle = back;
    g.fillRect(x, y, 512, 128);
    g.fillStyle = front;
    g.textAlign = 'center';
    g.textBaseline = 'middle';
    g.font = `bold 58px "${font}", sans-serif`;
    g.fillText(name, x + 256, y + 67, 450);
  });
  const map = new THREE.CanvasTexture(canvas);
  map.colorSpace = THREE.SRGBColorSpace;
  map.anisotropy = anisotropy;
  return map;
}

/** A spray of maple leaves on twigs, on a clear ground. */
function leafSpray(anisotropy: number): THREE.Texture {
  const size = 512;
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = size;
  const g = canvas.getContext('2d', { willReadFrequently: true })!;
  let n = 0;
  const rnd = () => hash(n++, 5, 41) / 2 ** 32;
  // Half of the outline of a leaf with five points, from the stalk to the tip.
  const half = [[0, 0.42], [0.2, 0.46], [0.5, 0.5], [0.42, 0.28], [0.95, 0.02], [0.62, -0.08], [0.7, -0.38], [0.3, -0.3], [0.28, -0.6], [0, -1]];
  const leaf = (x: number, y: number, r: number, turn: number) => {
    g.save();
    g.translate(x, y);
    g.rotate(turn);
    g.scale(r * (0.7 + rnd() * 0.3), r);
    const v = 150 + rnd() * 105;
    g.fillStyle = `rgb(${v} ${v * (0.82 + rnd() * 0.2)} ${v * (0.7 + rnd() * 0.3)})`;
    g.beginPath();
    for (const [px, py] of half) g.lineTo(px, py);
    for (const [px, py] of [...half].reverse()) g.lineTo(-px, py);
    g.fill();
    g.strokeStyle = `rgb(${v * 0.75} ${v * 0.6} ${v * 0.45})`;
    g.lineWidth = 0.06;
    g.beginPath();
    for (const [px, py] of [[0, -0.8], [0.7, 0.02], [-0.7, 0.02]]) {
      g.moveTo(0, 0.4);
      g.lineTo(px, py);
    }
    g.stroke();
    g.restore();
  };
  for (let i = 0; i < 12; i++) {
    const a = (i / 12) * Math.PI * 2 + rnd() * 0.4;
    const far = 150 + rnd() * 80;
    g.strokeStyle = 'rgb(92 66 48)';
    g.lineWidth = 3;
    g.beginPath();
    g.moveTo(256, 256);
    g.lineTo(256 + Math.cos(a) * far, 256 + Math.sin(a) * far);
    g.stroke();
    for (let k = 0; k < 9; k++) {
      const d = far * (0.2 + (k / 8) * 0.85);
      const side = (k % 2 ? 1 : -1) * (12 + rnd() * 20);
      leaf(256 + Math.cos(a) * d - Math.sin(a) * side, 256 + Math.sin(a) * d + Math.cos(a) * side, 17 + rnd() * 11, a + Math.PI / 2 + (k % 2 ? 0.7 : -0.7) + (rnd() - 0.5) * 1.2);
    }
  }
  // Clear pixels get the colour of a leaf too, or every edge would have a dark rim.
  const { data } = g.getImageData(0, 0, size, size);
  for (let i = 0; i < data.length; i += 4) if (data[i + 3] < 8) data.set([200, 178, 160], i);
  const map = new THREE.DataTexture(new Uint8Array(data.buffer), size, size);
  map.colorSpace = THREE.SRGBColorSpace;
  map.generateMipmaps = true;
  map.minFilter = THREE.LinearMipmapLinearFilter;
  map.magFilter = THREE.LinearFilter;
  map.anisotropy = anisotropy;
  map.needsUpdate = true;
  return map;
}

/** Leaves, seen from both sides, with some sun shining through them. */
function leafMaterial(anisotropy: number): THREE.Material {
  // Matte: any shine turns crowns white against the sun.
  const material = new THREE.MeshLambertMaterial({
    map: leafSpray(anisotropy), alphaTest: 0.4, alphaToCoverage: true, side: THREE.DoubleSide, vertexColors: true,
  });
  material.defines = { FEW_TAPS: '' };
  material.onBeforeCompile = (shader) => {
    shader.vertexShader = shader.vertexShader.replace('#include <common>', '#include <common>\nattribute vec4 paint;\nvarying vec3 vLeaf;')
      .replace('#include <begin_vertex>', '#include <begin_vertex>\nvLeaf = paint.rgb;');
    shader.fragmentShader = shader.fragmentShader.replace('#include <common>', '#include <common>\nvarying vec3 vLeaf;')
      // Far away the gaps between leaves blur into them; without this, crowns would thin out.
      .replace('#include <map_fragment>', `#include <map_fragment>
vec2 texel = max(abs(dFdx(vMapUv)), abs(dFdy(vMapUv))) * 512.0;
diffuseColor.a *= 1.0 + 0.3 * max(0.0, log2(max(texel.x, texel.y)));
diffuseColor.rgb *= vLeaf;`)
      .replace('#include <normal_fragment_begin>', 'float faceDirection = 1.0;\nvec3 normal = normalize(vNormal);\nvec3 nonPerturbedNormal = normal;')
      .replace('#include <emissivemap_fragment>', '#include <emissivemap_fragment>\ntotalEmissiveRadiance += diffuseColor.rgb * 0.1;');
  };
  return material;
}

/** Draws the trees and the detailed blocks: every kind of piece is sent to the graphics card once, and drawn in as many places as needed. */
export class StreetView {
  readonly group = new THREE.Group();
  /** Copies drawn, and triangles in them, for the display and for tests. */
  copies = 0;
  triangles = 0;
  private readonly layers: Layer[][];
  private readonly origin: FloatingOrigin;
  private readonly frustum = new THREE.Frustum();
  private readonly sphere = new THREE.Sphere();
  private readonly eye = new THREE.Vector3(Infinity, 0, 0);
  private readonly ahead = new THREE.Vector3();
  private tiles: TileData[] = [];
  private version = -1;
  private stale = true;

  constructor(origin: FloatingOrigin, reflections: THREE.Texture, anisotropy: number) {
    this.origin = origin;
    const material = pieceMaterial(reflections, shopSigns(anisotropy));
    const foliage = leafMaterial(anisotropy);
    const pieces = makePieces();
    this.layers = PIECES.map((name) => pieces[name].map((level) => {
      const { shape } = level;
      const geometry = pieceGeometry(shape);
      const leafy = name.startsWith('leaves');
      if (leafy) geometry.setAttribute('uv', geometry.getAttribute('face'));
      const mesh = new THREE.InstancedMesh(geometry, leafy ? foliage : material, 0);
      mesh.name = name;
      // Drawn before the plain walls behind, which then cost nothing. Leaves are full of holes and hide little.
      mesh.renderOrder = leafy ? 1 : -1;
      mesh.frustumCulled = false;
      mesh.visible = false;
      mesh.castShadow = level.cascades.length > 0;
      mesh.receiveShadow = true;
      let all = 0;
      mesh.onBeforeShadow = (_r, _o, _c, light) => {
        all = mesh.count;
        if (!level.cascades.includes(light.userData.cascade as number)) mesh.count = 0;
      };
      mesh.onAfterShadow = () => { mesh.count = all; };
      this.group.add(mesh);
      return { mesh, paint: new THREE.InstancedBufferAttribute(new Float32Array(0), 4), level, count: 0, room: 0 };
    }));
    origin.onShift(() => { this.stale = true; });
  }

  /** Makes room for as many copies of each piece as the loaded blocks hold. */
  private reserve(): void {
    const need = PIECES.map(() => 0);
    for (const { street } of this.tiles) for (let i = 0; i < street!.copies.length; i += COPY) need[street!.copies[i]]++;
    this.layers.forEach((levels, piece) => levels.forEach((l) => {
      if (l.room >= need[piece]) return;
      l.room = need[piece];
      l.mesh.dispose();
      l.mesh.instanceMatrix = new THREE.InstancedBufferAttribute(new Float32Array(l.room * 16), 16).setUsage(THREE.DynamicDrawUsage);
      l.paint = new THREE.InstancedBufferAttribute(new Float32Array(l.room * 4), 4).setUsage(THREE.DynamicDrawUsage);
      l.mesh.geometry.setAttribute('paint', l.paint);
    }));
  }

  /** `tiles` are the blocks being shown, and `version` changes when they do. */
  update(camera: THREE.PerspectiveCamera, tiles: () => TileData[], version: number): void {
    if (version !== this.version) {
      this.version = version;
      const now = tiles().filter((t) => t.street);
      if (now.length !== this.tiles.length || now.some((t, i) => t !== this.tiles[i])) {
        this.tiles = now;
        this.reserve();
        this.stale = true;
      }
    }
    if (!this.tiles.length && !this.stale) return;
    const ahead = camera.getWorldDirection(new THREE.Vector3());
    if (!this.stale && camera.position.distanceTo(this.eye) < MOVE && ahead.dot(this.ahead) > TURN) return;
    this.stale = false;
    this.eye.copy(camera.position);
    this.ahead.copy(ahead);
    this.frustum.setFromProjectionMatrix(new THREE.Matrix4().multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse));
    this.pick();
  }

  private pick(): void {
    for (const levels of this.layers) for (const l of levels) l.count = 0;
    const { eye, sphere, origin } = this;
    for (const { ix, iz, street } of this.tiles) {
      const [ox, oz] = [ix * BLOCK_SIZE - origin.x, iz * BLOCK_SIZE - origin.z];
      const { copies, groups } = street!;
      for (let g = 0; g < groups.length; g += GROUP) {
        const first = groups[g], many = groups[g + 1], x = groups[g + 2], y = groups[g + 3], z = groups[g + 4], r = groups[g + 5], nx = groups[g + 6], nz = groups[g + 7];
        sphere.center.set(x + ox, y, z + oz);
        const way = nx !== 0 || nz !== 0;
        if (way && (eye.x - sphere.center.x) * nx + (eye.z - sphere.center.z) * nz < -2) continue;
        const far = sphere.center.distanceTo(eye);
        sphere.radius = r + MOVE + far * 0.11 + (way ? 0 : SHADOW_ROOM);
        if (!this.frustum.intersectsSphere(sphere)) continue;
        const near = Math.max(0, far - r * 0.7);
        for (let c = first * COPY; c < (first + many) * COPY; c += COPY) {
          const levels = this.layers[copies[c]];
          let at = 0;
          while (at < levels.length && near >= levels[at].level.reach) at++;
          if (at === levels.length) continue;
          const l = levels[at];
          const n = l.count++;
          const m = l.mesh.instanceMatrix.array;
          const [fx, fz, sx, sy] = [copies[c + 4], copies[c + 5], copies[c + 6], copies[c + 7]];
          const k = n * 16;
          // Trees are scaled every way, the rest only in width and height.
          const sz = copies[c] >= FIRST_TREE && copies[c] <= LAST_TREE ? sx : 1;
          m[k] = fz * sx; m[k + 1] = 0; m[k + 2] = -fx * sx; m[k + 3] = 0;
          m[k + 4] = 0; m[k + 5] = sy; m[k + 6] = 0; m[k + 7] = 0;
          m[k + 8] = fx * sz; m[k + 9] = 0; m[k + 10] = fz * sz; m[k + 11] = 0;
          m[k + 12] = copies[c + 1] + ox; m[k + 13] = copies[c + 2]; m[k + 14] = copies[c + 3] + oz; m[k + 15] = 1;
          const paint = l.paint.array;
          for (let q = 0; q < 4; q++) paint[n * 4 + q] = copies[c + 8 + q];
        }
      }
    }
    this.copies = this.triangles = 0;
    for (const levels of this.layers) {
      for (const { mesh, paint, count } of levels) {
        mesh.count = count;
        mesh.visible = count > 0;
        this.copies += count;
        this.triangles += (count * mesh.geometry.index!.count) / 3;
        if (count) {
          for (const a of [mesh.instanceMatrix, paint]) {
            a.clearUpdateRanges();
            a.addUpdateRange(0, count * a.itemSize);
            a.needsUpdate = true;
          }
        }
      }
    }
  }
}
