/**
 * Seeded gradient noise using only integer hashing and basic arithmetic. Those are
 * exactly specified by JavaScript, unlike Math.sin/pow, so every machine agrees.
 */
const D = 0.7071067811865476;
const GX = [1, D, 0, -D, -1, -D, 0, D];
const GZ = [0, D, 1, D, 0, -D, -1, -D];

export function hash(ix: number, iz: number, seed: number): number {
  let h = seed ^ Math.imul(ix, 0x27d4eb2d) ^ Math.imul(iz, 0x165667b1);
  h = Math.imul(h ^ (h >>> 15), 0x85ebca6b);
  h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35);
  return (h ^ (h >>> 16)) >>> 0;
}

function corner(ix: number, iz: number, dx: number, dz: number, seed: number): number {
  const g = hash(ix, iz, seed) & 7;
  return GX[g] * dx + GZ[g] * dz;
}

/** Smooth noise, roughly -1..1. */
export function noise(x: number, z: number, seed: number): number {
  const ix = Math.floor(x);
  const iz = Math.floor(z);
  const fx = x - ix;
  const fz = z - iz;
  const u = fx * fx * fx * (fx * (fx * 6 - 15) + 10);
  const v = fz * fz * fz * (fz * (fz * 6 - 15) + 10);
  const a = corner(ix, iz, fx, fz, seed);
  const b = corner(ix + 1, iz, fx - 1, fz, seed);
  const c = corner(ix, iz + 1, fx, fz - 1, seed);
  const d = corner(ix + 1, iz + 1, fx - 1, fz - 1, seed);
  const top = a + (b - a) * u;
  const bottom = c + (d - c) * u;
  return (top + (bottom - top) * v) * 1.41;
}

// Noise is always 0 at whole coordinates. Offsetting each layer stops them all being 0 at (0, 0).
const OX = 17.371;
const OZ = 41.737;

/** Layered noise. `size` is the width in metres of the largest features. */
export function fbm(x: number, z: number, size: number, octaves: number, seed: number): number {
  let sum = 0;
  let amp = 1;
  let total = 0;
  let f = 1 / size;
  for (let i = 0; i < octaves; i++) {
    sum += noise(x * f + OX * (i + 1), z * f + OZ * (i + 1), seed + i * 1013) * amp;
    total += amp;
    amp *= 0.5;
    f *= 2.03;
  }
  return sum / total;
}

/** Layered noise with sharp crests, 0..1. Used for mountain ridges. */
export function ridged(x: number, z: number, size: number, octaves: number, seed: number): number {
  let sum = 0;
  let amp = 1;
  let total = 0;
  let weight = 1;
  let f = 1 / size;
  for (let i = 0; i < octaves; i++) {
    let r = 1 - Math.abs(noise(x * f + OX * (i + 1), z * f + OZ * (i + 1), seed + i * 1013));
    r *= r;
    sum += r * amp * weight;
    total += amp;
    weight = r;
    amp *= 0.5;
    f *= 2.03;
  }
  return sum / total;
}

export function smoothstep(a: number, b: number, x: number): number {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
}
