import * as THREE from 'three';
import { SEED } from '../config.ts';
import { hash } from './noise.ts';
import { LOT } from './terrain.ts';
import { TILE, windowCell } from './windows.ts';

export type Draw = (g: CanvasRenderingContext2D, rnd: () => number) => void;

export function texture(size: number, seed: number, anisotropy: number, draw: Draw): THREE.Texture {
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = size;
  let n = 0;
  draw(canvas.getContext('2d')!, () => hash(n++, seed, SEED) / 2 ** 32);
  const map = new THREE.CanvasTexture(canvas);
  map.colorSpace = THREE.SRGBColorSpace;
  map.wrapS = map.wrapT = THREE.RepeatWrapping;
  map.anisotropy = anisotropy;
  return map;
}

const drawStreet: Draw = (g, rnd) => {
  const s = g.canvas.width / LOT;
  g.scale(s, s);
  g.fillStyle = '#505254';
  g.fillRect(0, 0, LOT, LOT);
  for (let i = 0; i < 9_000; i++) {
    g.fillStyle = rnd() < 0.5 ? 'rgb(255 255 255 / 4%)' : 'rgb(0 0 0 / 7%)';
    g.fillRect(rnd() * LOT, rnd() * LOT, 0.3 + rnd(), 0.3 + rnd());
  }
  g.fillStyle = '#c4c1ba';
  g.fillRect(9, 9, LOT - 18, LOT - 18);
  g.fillStyle = '#9b9892';
  g.fillRect(9.3, 9.3, LOT - 18.6, LOT - 18.6);
  g.fillStyle = '#7f7d78';
  g.fillRect(13, 13, LOT - 26, LOT - 26);
  for (let edge = 0; edge < 4; edge++) {
    g.fillStyle = '#d9a92c';
    g.fillRect(16, 0, LOT - 32, 0.2);
    g.fillStyle = '#d8d8d4';
    for (let d = 17; d < LOT - 18; d += 6.5) g.fillRect(d, 6.4, 0.15, 2.4);
    for (const d of [10.5, LOT - 13.5]) {
      for (let k = 0.6; k < 8.6; k += 1.4) g.fillRect(d, k, 3, 0.7);
    }
    g.translate(LOT, 0);
    g.rotate(Math.PI / 2);
  }
};

const drawMasonry: Draw = (g) => {
  g.fillStyle = '#f2f0ec';
  g.fillRect(0, 0, 512, 512);
  for (let y = 0; y < 512; y += 64) {
    g.fillStyle = '#d5d2cc';
    g.fillRect(0, y + 59, 512, 3);
    for (let x = 0; x < 512; x += 64) {
      g.fillStyle = '#c9c6c0';
      g.fillRect(x + 13, y + 11, 38, 43);
      const { lit, bright } = windowCell(x / 64, TILE - 1 - y / 64);
      const v = 45 + bright * 45;
      g.fillStyle = lit ? '#e6cf96' : `rgb(${v * 0.75} ${v} ${v * 1.25})`;
      g.fillRect(x + 16, y + 14, 32, 37);
      g.fillStyle = '#b9b7b2';
      g.fillRect(x + 31, y + 14, 2, 37);
    }
  }
};

const drawGlass: Draw = (g, rnd) => {
  g.fillStyle = '#dfe5e8';
  g.fillRect(0, 0, 512, 512);
  for (let y = 0; y < 512; y += 64) {
    for (let x = 0; x < 512; x += 64) {
      const v = 95 + rnd() * 60;
      g.fillStyle = `rgb(${v * 0.8} ${v} ${v * 1.12})`;
      g.fillRect(x + 3, y + 5, 58, 45);
      g.fillStyle = '#8b979e';
      g.fillRect(x + 3, y + 50, 58, 10);
    }
  }
};

/** How rough each part of a wall is: panes of glass mirror the sky, the rest does not. */
const roughness = (wall: number, pane: number, [px, py, pw, ph]: number[]): Draw => (g, rnd) => {
  const grey = (v: number) => `rgb(0 ${Math.round(v * 255)} 0)`;
  g.fillStyle = grey(wall);
  g.fillRect(0, 0, 512, 512);
  for (let y = 0; y < 512; y += 64) {
    for (let x = 0; x < 512; x += 64) {
      g.fillStyle = grey(pane + rnd() * 0.08);
      g.fillRect(x + px, y + py, pw, ph);
    }
  }
};

/** Street, masonry and glass, matching the order of CityData.counts. */
export function createCityMaterials(anisotropy: number, envMap: THREE.Texture): THREE.Material[] {
  const wall = (seed: number, draw: Draw, rough: Draw) => {
    const roughnessMap = texture(512, seed + 10, anisotropy, rough);
    roughnessMap.colorSpace = THREE.NoColorSpace;
    return new THREE.MeshStandardMaterial({ map: texture(512, seed, anisotropy, draw), roughnessMap, vertexColors: true, envMap });
  };
  return [
    new THREE.MeshLambertMaterial({ map: texture(2048, 1, anisotropy, drawStreet), vertexColors: true }),
    wall(2, drawMasonry, roughness(0.92, 0.1, [16, 14, 32, 37])),
    wall(3, drawGlass, roughness(0.35, 0.05, [3, 5, 58, 45])),
  ];
}
