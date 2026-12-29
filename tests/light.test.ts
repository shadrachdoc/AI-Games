import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { Vector3 } from 'three';
import { FloatType } from 'three';
import { HDRLoader } from 'three/addons/loaders/HDRLoader.js';
import { measureSky, type Rgb, surroundings } from '../src/engine/skyLight.ts';

const bright = (c: Rgb) => 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
/** An even sky of brightness 1 with a small sun at a known place. */
function made(w: number, h: number, column: number, row: number): Float32Array {
  const data = new Float32Array(w * h * 4).fill(1);
  for (let r = row - 1; r <= row + 1; r++) for (let c = column - 1; c <= column + 1; c++) data.set([9_000, 9_000, 9_000], (r * w + c) * 4);
  return data;
}

test('the sun is found where it is, and the light of an even sky adds up', () => {
  const [w, h] = [512, 256];
  const sky = measureSky(made(w, h, 384, 64), w, h);
  // Three quarters across is +Z; a quarter down is 45 degrees up.
  assert.ok(sky.sun.angleTo(new Vector3(0, 1, 1)) < 0.02, sky.sun.toArray().join());
  assert.ok(Math.abs(bright(sky.skylight) - Math.PI) < 0.1, `${bright(sky.skylight)}`); // a surface under a sky of 1 gets pi
  const area = 9 * ((2 * Math.PI) / w) * (Math.PI / h) * Math.cos(Math.PI / 4);
  assert.ok(Math.abs(bright(sky.sunlight) / (area * 8_900) - 1) < 0.03);
});

test('sky light depends on which way a surface faces, and leaves the sun out', () => {
  const [w, h] = [512, 256];
  const data = made(w, h, 384, 64);
  const { harmonics, data: around } = surroundings(data, w, h, measureSky(data, w, h), [0.2, 0.2, 0.2]);
  const at = (x: number, y: number, z: number) => harmonics.getIrradianceAt(new Vector3(x, y, z), new Vector3()).x;
  assert.ok(Math.abs(at(0, 1, 0) - Math.PI) < 0.35 && Math.abs(at(1, 0, 0) - Math.PI * 0.6) < 0.35 && at(0, -1, 0) < 1.1, `${at(0, 1, 0)} ${at(1, 0, 0)} ${at(0, -1, 0)}`);
  assert.ok(around.every((v) => v <= 101), 'the sun is still in the reflections');
});

test('the sky picture of the game has a high, strong sun', () => {
  const file = readFileSync('public/assets/kloofendal_38d_partly_cloudy_puresky.hdr');
  const { data, width, height } = new HDRLoader().setDataType(FloatType).parse(new Uint8Array(file).buffer) as unknown as { data: Float32Array; width: number; height: number };
  const sky = measureSky(data, width, height);
  assert.ok(Math.abs((Math.asin(sky.sun.y) * 180) / Math.PI - 38) < 1.5, `${sky.sun.y}`);
  assert.ok(bright(sky.sunlight) > 2 && bright(sky.sunlight) < 4 && bright(sky.skylight) > 0.4 && bright(sky.skylight) < 2, JSON.stringify(sky));
});
