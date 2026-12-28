import { BLOCK_SIZE, SEED } from '../config.ts';
import { hash } from './noise.ts';
import { LOT, type Lot, lotAt } from './terrain.ts';

export interface CityData {
  positions: Float32Array<ArrayBuffer>;
  normals: Float32Array<ArrayBuffer>;
  uvs: Float32Array<ArrayBuffer>;
  colors: Uint8Array<ArrayBuffer>;
  index: Uint32Array<ArrayBuffer>;
  /** Index counts for street, masonry and glass, in that order. */
  counts: [number, number, number];
  maxY: number;
}

type Rgb = readonly [number, number, number];
type V3 = readonly [number, number, number];
const STREET = 0;
const MASONRY = 1;
const GLASS = 2;

/** Lot edge to building line: half a road (9 m) plus pavement (4 m). */
const SETBACK = 13;
const INNER = LOT - SETBACK * 2;
const FLOOR = 3.6;
const BAY = 3.5;
const TILE = 8; // windows per texture repeat, each way
const PLAIN = 1 / 256; // a spot of bare wall in the window textures

const WALLS: Rgb[] = [
  [0.55, 0.47, 0.36], [0.4, 0.17, 0.11], [0.62, 0.58, 0.51], [0.3, 0.29, 0.28],
  [0.5, 0.32, 0.2], [0.68, 0.64, 0.6], [0.36, 0.4, 0.42], [0.58, 0.42, 0.33],
];
const GLAZING: Rgb[] = [[0.5, 0.68, 0.8], [0.4, 0.58, 0.62], [0.72, 0.74, 0.76], [0.36, 0.44, 0.56]];
const CARS: Rgb[] = [
  [0.7, 0.7, 0.7], [0.03, 0.03, 0.035], [0.45, 0.03, 0.02], [0.04, 0.1, 0.35], [0.75, 0.5, 0.03], [0.25, 0.26, 0.28],
];
const ROOF: Rgb = [0.24, 0.23, 0.22];
const LAWN: Rgb = [0.1, 0.2, 0.05];
const TRUNK: Rgb = [0.1, 0.065, 0.04];
const CAR_GLASS: Rgb = [0.03, 0.04, 0.05];
const HEX = [[1, 0], [0.5, 0.866], [-0.5, 0.866], [-1, 0], [-0.5, -0.866], [0.5, -0.866]];

/** How each city is built: tower height, and the share of towers that are glass. */
const STYLE: Record<string, { tall: number; glass: number }> = {
  verrick: { tall: 1, glass: 0.6 },
  castrane: { tall: 1.15, glass: 0.85 },
  halvorn: { tall: 0.65, glass: 0.3 },
  ostmere: { tall: 0.5, glass: 0.12 },
};

/** Full detail, buildings only, or one box per lot away from downtown. */
type Detail = 'full' | 'buildings' | 'massing';

class Builder {
  count = 0;
  maxY = -Infinity;
  pos = new Float32Array(3 * 4_096);
  nor = new Float32Array(3 * 4_096);
  uv = new Float32Array(2 * 4_096);
  col = new Uint8Array(4 * 4_096);
  readonly index: [number[], number[], number[]] = [[], [], []];

  vertex(p: V3, n: V3, u: number, v: number, c: Rgb, shade = 1): number {
    const i = this.count++;
    if (i * 3 === this.pos.length) this.grow();
    for (let k = 0; k < 3; k++) {
      this.pos[i * 3 + k] = p[k];
      this.nor[i * 3 + k] = n[k];
      this.col[i * 4 + k] = Math.round(Math.min(1, c[k] * shade) * 255);
    }
    this.col[i * 4 + 3] = 255;
    this.uv[i * 2] = u;
    this.uv[i * 2 + 1] = v;
    if (p[1] > this.maxY) this.maxY = p[1];
    return i;
  }

  private grow(): void {
    const bigger = <T extends Float32Array | Uint8Array>(old: T, fresh: T): T => {
      fresh.set(old);
      return fresh;
    };
    this.pos = bigger(this.pos, new Float32Array(this.pos.length * 2));
    this.nor = bigger(this.nor, new Float32Array(this.nor.length * 2));
    this.uv = bigger(this.uv, new Float32Array(this.uv.length * 2));
    this.col = bigger(this.col, new Uint8Array(this.col.length * 2));
  }

  box(x0: number, z0: number, x1: number, z1: number, y0: number, y1: number, c: Rgb, windows = -1, top = c, offset = 0): void {
    const sides: [number, number, number, number, V3][] = [
      [x0, z1, x1, z1, [0, 0, 1]],
      [x1, z0, x0, z0, [0, 0, -1]],
      [x1, z1, x1, z0, [1, 0, 0]],
      [x0, z0, x0, z1, [-1, 0, 0]],
    ];
    const list = this.index[windows < 0 ? MASONRY : windows];
    for (const [ax, az, bx, bz, n] of sides) {
      let u0 = PLAIN, u1 = PLAIN, v0 = PLAIN, v1 = PLAIN;
      if (windows >= 0) {
        const width = Math.abs(bx - ax) + Math.abs(bz - az);
        u0 = offset / TILE;
        v0 = offset / TILE;
        u1 = u0 + Math.max(1, Math.round(width / BAY)) / TILE;
        v1 = v0 + Math.round((y1 - y0) / FLOOR) / TILE;
      }
      const a = this.vertex([ax, y0, az], n, u0, v0, c, 0.75);
      this.vertex([bx, y0, bz], n, u1, v0, c, 0.75);
      this.vertex([bx, y1, bz], n, u1, v1, c);
      this.vertex([ax, y1, az], n, u0, v1, c);
      list.push(a, a + 1, a + 2, a, a + 2, a + 3);
    }
    const t = this.vertex([x0, y1, z1], [0, 1, 0], PLAIN, PLAIN, top);
    this.vertex([x1, y1, z1], [0, 1, 0], PLAIN, PLAIN, top);
    this.vertex([x1, y1, z0], [0, 1, 0], PLAIN, PLAIN, top);
    this.vertex([x0, y1, z0], [0, 1, 0], PLAIN, PLAIN, top);
    this.index[MASONRY].push(t, t + 1, t + 2, t, t + 2, t + 3);
  }

  street(x: number, z: number, y: number): void {
    const white: Rgb = [1, 1, 1];
    const up: V3 = [0, 1, 0];
    const a = this.vertex([x, y, z + LOT], up, 0, 0, white);
    this.vertex([x + LOT, y, z + LOT], up, 1, 0, white);
    this.vertex([x + LOT, y, z], up, 1, 1, white);
    this.vertex([x, y, z], up, 0, 1, white);
    this.index[STREET].push(a, a + 1, a + 2, a, a + 2, a + 3);
  }

  tree(x: number, z: number, y: number, size: number, tint: number): void {
    this.box(x - 0.15, z - 0.15, x + 0.15, z + 0.15, y, y + size * 0.45, TRUNK);
    const green: Rgb = [0.05 + tint * 0.05, 0.13 + tint * 0.06, 0.03];
    const list = this.index[MASONRY];
    const r = size * 0.32;
    const bottom = this.vertex([x, y + size * 0.3, z], [0, -1, 0], PLAIN, PLAIN, green, 0.6);
    const ring = this.count;
    for (const [hx, hz] of HEX) {
      this.vertex([x + hx * r, y + size * 0.48, z + hz * r], [hx * 0.95, -0.2, hz * 0.95], PLAIN, PLAIN, green, 0.8);
      this.vertex([x + hx * r * 0.8, y + size * 0.8, z + hz * r * 0.8], [hx * 0.8, 0.6, hz * 0.8], PLAIN, PLAIN, green);
    }
    const top = this.vertex([x, y + size, z], [0, 1, 0], PLAIN, PLAIN, green, 1.15);
    for (let i = 0; i < 6; i++) {
      const a = ring + i * 2;
      const b = ring + ((i + 1) % 6) * 2;
      list.push(bottom, a, b, a, a + 1, b, b, a + 1, b + 1, a + 1, top, b + 1);
    }
  }
}

function buildLot(b: Builder, x: number, z: number, gx: number, gz: number, { city, core }: Lot, detail: Detail): void {
  const y = city.level;
  const style = STYLE[city.id];
  const props = detail === 'full';
  let n = 0;
  const rnd = () => hash(gx, gz, SEED + 200 + n++) / 2 ** 32;
  const pick = <T>(list: T[]) => list[Math.floor(rnd() * list.length)];
  // Trees and cars draw from their own sequence, so distant tiles can skip them and still match.
  let m = 0;
  const prop = () => hash(gx, gz, SEED + 5_000 + m++) / 2 ** 32;
  b.street(x, z, y);

  // Street trees on the pavement and parked cars at the kerb, on all four sides.
  for (let side = 0; side < 4 && props; side++) {
    const at = (along: number, inset: number): [number, number] =>
      side === 0 ? [x + along, z + inset]
      : side === 1 ? [x + along, z + LOT - inset]
      : side === 2 ? [x + inset, z + along]
      : [x + LOT - inset, z + along];
    for (let d = 20; d <= LOT - 20; d += 14) {
      if (prop() < 0.65) b.tree(...at(d, 10.2), y, 5.5 + prop() * 3, prop());
    }
    for (let d = 20; d <= LOT - 20; d += 6.5) {
      if (prop() > 0.42) continue;
      const [cx, cz] = at(d, 7.7);
      const hx = side < 2 ? 2.2 : 0.9;
      const hz = side < 2 ? 0.9 : 2.2;
      const paint = CARS[Math.floor(prop() * CARS.length)];
      b.box(cx - hx, cz - hz, cx + hx, cz + hz, y + 0.3, y + 0.95, paint);
      const kx = side < 2 ? 1.2 : 0.78;
      const kz = side < 2 ? 0.78 : 1.2;
      b.box(cx - kx, cz - kz, cx + kx, cz + kz, y + 0.95, y + 1.5, CAR_GLASS, -1, paint);
    }
  }

  const ix = x + SETBACK;
  const iz = z + SETBACK;
  if (rnd() < 0.08) {
    b.box(ix, iz, ix + INNER, iz + INNER, y, y + 0.35, LAWN);
    for (let i = 0; i < 45 && props; i++) {
      b.tree(ix + 4 + prop() * (INNER - 8), iz + 4 + prop() * (INNER - 8), y + 0.3, 6 + prop() * 6, prop());
    }
    return;
  }

  const split = core > 0.66 ? (rnd() < 0.3 ? 1 : 2) : core > 0.35 ? 3 : 4;
  const size = INNER / split;
  let total = 0;
  for (let j = 0; j < split; j++) {
    for (let i = 0; i < split; i++) {
      const inside = split > 2 && i > 0 && j > 0 && i < split - 1 && j < split - 1;
      const px = ix + i * size;
      const pz = iz + j * size;
      if (inside) {
        if (props && prop() < 0.7) b.tree(px + size / 2, pz + size / 2, y, 6 + prop() * 4, prop());
        continue;
      }
      const gap = split > 2 ? rnd() * 1.5 : 1.5 + rnd() * 3;
      const x0 = px + gap, z0 = pz + gap, x1 = px + size - gap, z1 = pz + size - gap;
      const offset = Math.floor(rnd() * TILE);
      const wall = pick(WALLS);

      if (split > 2) {
        const floors = split === 3 ? 4 + Math.floor(rnd() * rnd() * 16 + core * 6) : 2 + Math.floor(rnd() * 4);
        const top = y + floors * FLOOR;
        total += floors;
        const hut = rnd() < 0.6;
        if (detail === 'massing') {
          const count = split * split - (split - 2) ** 2;
          if (i === split - 1 && j === split - 1) b.box(ix, iz, ix + INNER, iz + INNER, y, y + Math.round(total / count) * FLOOR, wall, MASONRY, ROOF, offset);
          continue;
        }
        b.box(x0, z0, x1, z1, y, top, wall, MASONRY, ROOF, offset);
        if (hut && props) b.box(x0 + 3, z0 + 3, x0 + 7, z0 + 8, top, top + 2.8, ROOF);
        continue;
      }

      // Downtown: a wide podium with a tower on it, stepping in once or twice.
      const podium = y + (2 + Math.floor(rnd() * 4)) * FLOOR;
      b.box(x0, z0, x1, z1, y, podium, wall, MASONRY, ROOF, offset);
      const glass = rnd() < style.glass;
      const paint = glass ? pick(GLAZING) : wall;
      const facade = glass ? GLASS : MASONRY;
      const steps = 1 + Math.floor(rnd() * 3);
      let floors = Math.floor((14 + rnd() * rnd() * 60) * (0.4 + (core - 0.66) * 2.4) * (split === 1 ? 1.35 : 1) * style.tall) + 6;
      let base = podium;
      let inset = size * (split === 1 ? 0.2 : 0.09);
      for (let s = 0; s < steps; s++) {
        const part = s === steps - 1 ? floors : Math.max(3, Math.floor(floors * 0.6));
        const next = base + part * FLOOR;
        b.box(x0 + inset, z0 + inset, x1 - inset, z1 - inset, base, next, paint, facade, ROOF, offset);
        floors = Math.max(3, floors - part);
        base = next;
        inset += size * 0.07;
      }
      b.box(x0 + inset, z0 + inset, x1 - inset, z1 - inset, base, base + 4.5, ROOF);
      if (rnd() < 0.35 && detail !== 'massing') {
        const mx = (x0 + x1) / 2;
        const mz = (z0 + z1) / 2;
        b.box(mx - 0.4, mz - 0.4, mx + 0.4, mz + 0.4, base + 4.5, base + 22, WALLS[5]);
      }
    }
  }
}

/** Streets and buildings in one terrain tile, or null if it holds none. */
export function buildCity(level: number, ix: number, iz: number): CityData | null {
  const across = (BLOCK_SIZE / LOT) * 2 ** level;
  const detail: Detail = level === 0 ? 'full' : level <= 2 ? 'buildings' : 'massing';
  const b = new Builder();
  for (let j = 0; j < across; j++) {
    for (let i = 0; i < across; i++) {
      const gx = ix * across + i;
      const gz = iz * across + j;
      const lot = lotAt(gx, gz);
      if (lot) buildLot(b, i * LOT, j * LOT, gx, gz, lot, detail);
    }
  }
  if (b.count === 0) return null;
  const index = new Uint32Array(b.index[0].length + b.index[1].length + b.index[2].length);
  index.set(b.index[0]);
  index.set(b.index[1], b.index[0].length);
  index.set(b.index[2], b.index[0].length + b.index[1].length);
  return {
    positions: b.pos.slice(0, b.count * 3),
    normals: b.nor.slice(0, b.count * 3),
    uvs: b.uv.slice(0, b.count * 2),
    colors: b.col.slice(0, b.count * 4),
    index,
    counts: [b.index[0].length, b.index[1].length, b.index[2].length],
    maxY: b.maxY,
  };
}
