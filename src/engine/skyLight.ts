import { SphericalHarmonics3, Vector3 } from 'three';

export type Rgb = [number, number, number];

/** What a picture of the whole sky says about the light coming from it. */
export interface SkyLight {
  /** Towards the sun. */
  sun: Vector3;
  /** Light arriving straight from the sun on a surface facing it. */
  sunlight: Rgb;
  /** Light from the rest of the sky on level ground. */
  skylight: Rgb;
  /** Average colour just above the horizon, away from the sun, and below the sun. */
  horizon: Rgb;
  glow: Rgb;
  /** Brighter than this is the sun itself. */
  limit: number;
}

const brightness = (r: number, g: number, b: number) => 0.2126 * r + 0.7152 * g + 0.0722 * b;

/** Direction seen in one pixel; the same convention as three.js. */
export function directionAt(column: number, row: number, w: number, h: number, out = new Vector3()): Vector3 {
  const turn = ((column + 0.5) / w - 0.5) * Math.PI * 2;
  const up = Math.PI / 2 - ((row + 0.5) / h) * Math.PI;
  return out.set(Math.cos(turn) * Math.cos(up), Math.sin(up), Math.sin(turn) * Math.cos(up));
}

/** Finds the sun and measures it and the sky. `data` is RGBA, top row first. */
export function measureSky(data: Float32Array, w: number, h: number): SkyLight {
  const sample: number[] = [];
  for (let row = 0; row < h / 2; row += 4) for (let i = row * w * 4; i < (row + 1) * w * 4; i += 16) sample.push(brightness(data[i], data[i + 1], data[i + 2]));
  sample.sort((a, b) => a - b);
  const limit = sample[sample.length >> 1] * 100;

  const sun = new Vector3();
  const sunlight: Rgb = [0, 0, 0];
  const skylight: Rgb = [0, 0, 0];
  const d = new Vector3();
  let peak = -1;
  let brightest = 0;
  for (let row = 0; row < h / 2; row++) {
    const up = Math.PI / 2 - ((row + 0.5) / h) * Math.PI;
    const area = ((2 * Math.PI) / w) * (Math.PI / h) * Math.cos(up);
    for (let column = 0; column < w; column++) {
      const i = (row * w + column) * 4;
      const l = brightness(data[i], data[i + 1], data[i + 2]);
      if (l > peak) [peak, brightest] = [l, row * w + column];
      const over = l > limit ? 1 - limit / l : 0;
      if (over) sun.addScaledVector(directionAt(column, row, w, h, d), l * area * over);
      for (let c = 0; c < 3; c++) {
        sunlight[c] += data[i + c] * over * area;
        skylight[c] += data[i + c] * (1 - over) * area * Math.sin(up);
      }
    }
  }
  // Under a covered sky the brightest spot has to do.
  if (sun.lengthSq() === 0) directionAt(brightest % w, Math.floor(brightest / w), w, h, sun);
  sun.normalize();

  const horizon: Rgb = [0, 0, 0];
  const glow: Rgb = [0, 0, 0];
  let [far, near] = [0, 0];
  const level = Math.hypot(sun.x, sun.z) || 1;
  for (let row = Math.floor(h * 0.47); row < Math.floor(h * 0.495); row++) {
    for (let column = 0; column < w; column++) {
      directionAt(column, row, w, h, d);
      const towards = (d.x * sun.x + d.z * sun.z) / level;
      const i = (row * w + column) * 4;
      if (towards < 0.3) far++;
      else if (towards > 0.9) near++;
      else continue;
      for (let c = 0; c < 3; c++) (towards < 0.3 ? horizon : glow)[c] += data[i + c];
    }
  }
  for (let c = 0; c < 3; c++) {
    horizon[c] /= far;
    glow[c] /= near;
  }
  return { sun, sunlight, skylight, horizon, glow, limit };
}

/**
 * The surroundings that light and mirror in things: the sky without its sun, which shines separately,
 * over ground that throws some light back. Half the picture's width is plenty.
 */
export function surroundings(data: Float32Array, w: number, h: number, sky: SkyLight, ground: Rgb): { data: Float32Array; w: number; h: number; harmonics: SphericalHarmonics3 } {
  const [W, H] = [w >> 1, h >> 1];
  const out = new Float32Array(W * H * 4);
  const harmonics = new SphericalHarmonics3();
  const basis = new Array<number>(9).fill(0);
  const d = new Vector3();
  for (let row = 0; row < H; row++) {
    const below = Math.min(1, Math.max(0, ((row + 0.5) / H - 0.5) * 60));
    const area = ((2 * Math.PI) / W) * (Math.PI / H) * Math.sin(((row + 0.5) / H) * Math.PI);
    for (let column = 0; column < W; column++) {
      const to = (row * W + column) * 4;
      for (let c = 0; c < 3; c++) {
        let sum = 0;
        for (let k = 0; k < 4; k++) sum += Math.min(sky.limit, data[((row * 2 + (k >> 1)) * w + column * 2 + (k & 1)) * 4 + c]);
        out[to + c] = (sum / 4) * (1 - below) + ground[c] * below;
      }
      out[to + 3] = 1;
      SphericalHarmonics3.getBasisAt(directionAt(column, row, W, H, d), basis);
      for (let n = 0; n < 9; n++) {
        harmonics.coefficients[n].x += out[to] * basis[n] * area;
        harmonics.coefficients[n].y += out[to + 1] * basis[n] * area;
        harmonics.coefficients[n].z += out[to + 2] * basis[n] * area;
      }
    }
  }
  return { data: out, w: W, h: H, harmonics };
}
