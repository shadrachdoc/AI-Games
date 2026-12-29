import * as THREE from 'three';
import { SEED } from '../config.ts';
import { hash } from './noise.ts';
import { ASPHALT_X, COLUMNS, PX_PER_M, REPEAT, SECTIONS, TEXTURE } from './roadTypes.ts';

const LENGTH = 256;

function drawRoads(): HTMLCanvasElement {
  const canvas = document.createElement('canvas');
  canvas.width = TEXTURE;
  canvas.height = LENGTH;
  const g = canvas.getContext('2d')!;
  let n = 0;
  const rnd = () => hash(n++, 4, SEED) / 2 ** 32;
  g.fillStyle = '#525456';
  g.fillRect(0, 0, TEXTURE, LENGTH);
  for (let i = 0; i < 16_000; i++) {
    g.fillStyle = rnd() < 0.5 ? 'rgb(255 255 255 / 4%)' : 'rgb(0 0 0 / 6%)';
    g.fillRect(rnd() * TEXTURE, rnd() * LENGTH, 2 + rnd() * 5, 2 + rnd() * 5);
  }
  const perM = LENGTH / REPEAT;
  for (const [kind, s] of Object.entries(SECTIONS)) {
    const c = COLUMNS[kind as keyof typeof SECTIONS];
    const at = (m: number) => c.x + (c.half + m) * PX_PER_M;
    const line = (m: number, color = '#e6e6e0', width = 0.16) => {
      g.fillStyle = color;
      g.fillRect(at(m - width / 2), 0, Math.max(2, width * PX_PER_M), LENGTH);
    };
    const dashes = (m: number) => {
      g.fillStyle = '#e6e6e0';
      g.fillRect(at(m) - 1, 0, 2.4, 4 * perM);
    };
    const inner = s.median / 2;
    const outer = inner + s.lanes * s.lane;
    if (s.median >= 1.5) {
      g.fillStyle = kind === 'a2' ? '#8d8b85' : '#6b7d30';
      g.fillRect(at(-inner + 0.3), 0, (s.median - 0.6) * PX_PER_M, LENGTH);
    }
    for (const side of [-1, 1]) {
      if (inner > 0) line(side * (inner + 0.15));
      if (kind !== 'c2') line(side * (outer - 0.05));
      for (let k = 1; k < s.lanes; k++) dashes(side * (inner + k * s.lane));
    }
    if (inner === 0 && kind !== 'ramp') kind === 'a1' ? (line(-0.13, '#e0b03a', 0.12), line(0.13, '#e0b03a', 0.12)) : dashes(0);
  }
  // Two tracks on ballast.
  const c = COLUMNS.rail;
  g.fillStyle = '#77706a';
  g.fillRect(c.x - 8, 0, c.width + 16, LENGTH);
  for (let i = 0; i < 6_000; i++) {
    g.fillStyle = rnd() < 0.5 ? 'rgb(0 0 0 / 25%)' : 'rgb(255 255 255 / 18%)';
    g.fillRect(c.x - 8 + rnd() * (c.width + 14), rnd() * LENGTH, 2, 2);
  }
  for (const track of [-2.25, 2.25]) {
    const at = (m: number) => c.x + (c.half + track + m) * PX_PER_M;
    for (let k = 0; k < 16; k++) {
      g.fillStyle = '#a29d94';
      g.fillRect(at(-1.3), k * 16 + 4, 2.6 * PX_PER_M, 7);
    }
    for (const rail of [-0.75, 0.75]) {
      g.fillStyle = '#3a2f28';
      g.fillRect(at(rail) - 2, 0, 4, LENGTH);
      g.fillStyle = '#d5d8da';
      g.fillRect(at(rail) - 1, 0, 2, LENGTH);
    }
  }
  if (ASPHALT_X + 80 > TEXTURE) throw new Error('Road texture is too narrow for its columns');
  return canvas;
}

/** Road surfaces, then plain-coloured concrete for bridges, barriers and platforms, then tunnel linings. */
export function createRoadMaterials(anisotropy: number): THREE.Material[] {
  const map = new THREE.CanvasTexture(drawRoads());
  map.colorSpace = THREE.SRGBColorSpace;
  map.wrapT = THREE.RepeatWrapping;
  map.anisotropy = anisotropy;
  return [
    new THREE.MeshLambertMaterial({ map, vertexColors: true, polygonOffset: true, polygonOffsetFactor: -1, polygonOffsetUnits: -4 }),
    new THREE.MeshLambertMaterial({ vertexColors: true, side: THREE.DoubleSide }),
    new THREE.MeshBasicMaterial({ vertexColors: true, side: THREE.DoubleSide }),
  ];
}
