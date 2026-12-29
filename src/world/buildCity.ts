import { BLOCK_SIZE, SEED } from '../config.ts';
import { linesNear } from './lines.ts';
import { MeshBuilder, type MeshData, type Rgb, type V3 } from './meshBuilder.ts';
import { hash } from './noise.ts';
import { LOT, type Lot, lotAt } from './terrain.ts';
import { type Building, Dresser, isDetailed, type Sapling, type StreetData } from '../street/dress.ts';
import { BAY, FLOOR, TILE } from './windows.ts';

const STREET = 0;
const MASONRY = 1;
const GLASS = 2;

/** Lot edge to building line: half a road (9 m) plus pavement (4 m). */
const SETBACK = 13;
const INNER = LOT - SETBACK * 2;
const PLAIN = 1 / 256; // a spot of bare wall in the window textures

const WALLS: Rgb[] = [
  [0.55, 0.47, 0.36], [0.4, 0.17, 0.11], [0.62, 0.58, 0.51], [0.3, 0.29, 0.28],
  [0.5, 0.32, 0.2], [0.68, 0.64, 0.6], [0.36, 0.4, 0.42], [0.58, 0.42, 0.33],
];
const GLAZING: Rgb[] = [[0.5, 0.68, 0.8], [0.4, 0.58, 0.62], [0.72, 0.74, 0.76], [0.36, 0.44, 0.56]];
const ROOF: Rgb = [0.24, 0.23, 0.22];
export const LAWN: Rgb = [0.165, 0.23, 0.036];

/** How each city is built: tower height, and the share of towers that are glass. */
const STYLE: Record<string, { tall: number; glass: number }> = {
  verrick: { tall: 1, glass: 0.6 },
  castrane: { tall: 1.15, glass: 0.85 },
  halvorn: { tall: 0.65, glass: 0.3 },
  ostmere: { tall: 0.5, glass: 0.12 },
};

/** Full detail, buildings only, or one box per lot away from downtown. */
type Detail = 'full' | 'buildings' | 'massing';

class Builder extends MeshBuilder {
  /** Every box as x0, y0, z0, x1, y1, z1, for physics. */
  readonly boxes: number[] = [];
  /** Parked cars, as described in TileData. */
  readonly cars: number[] = [];
  /** Detailed pieces, drawn as copies. */
  readonly dresser = new Dresser();

  constructor() {
    super(3);
  }

  box(x0: number, z0: number, x1: number, z1: number, y0: number, y1: number, c: Rgb, windows = -1, top = c, offset = 0): void {
    this.boxes.push(x0, y0, z0, x1, y1, z1);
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
    this.boxes.push(x, y - 1, z, x + LOT, y, z + LOT);
    const white: Rgb = [1, 1, 1];
    const up: V3 = [0, 1, 0];
    const a = this.vertex([x, y, z + LOT], up, 0, 0, white);
    this.vertex([x + LOT, y, z + LOT], up, 1, 0, white);
    this.vertex([x + LOT, y, z], up, 1, 1, white);
    this.vertex([x, y, z], up, 0, 1, white);
    this.index[STREET].push(a, a + 1, a + 2, a, a + 2, a + 3);
  }
}

function buildLot(b: Builder, x: number, z: number, gx: number, gz: number, { city, core }: Lot, detail: Detail): void {
  const y = city.level;
  const style = STYLE[city.id];
  const props = detail === 'full';
  // Through roads and railways cross the city on their own line: keep buildings, trees and cars off them.
  const wx = gx * LOT;
  const wz = gz * LOT;
  const through = (px: number, pz: number) => linesNear(px, pz, false).filter((l) => l.line.kind !== 'c2');
  const crossed = through(wx + LOT / 2, wz + LOT / 2).length > 0;
  const clear = (x0: number, z0: number, x1: number, z1: number) => {
    if (!crossed) return true;
    const r = Math.sqrt((x1 - x0) ** 2 + (z1 - z0) ** 2) / 2;
    return !through(wx - x + (x0 + x1) / 2, wz - z + (z0 + z1) / 2).some((l) => l.dist < l.line.half + 1 + r);
  };
  if (crossed && detail === 'massing') detail = 'buildings';
  let n = 0;
  const rnd = () => hash(gx, gz, SEED + 200 + n++) / 2 ** 32;
  const pick = <T>(list: T[]) => list[Math.floor(rnd() * list.length)];
  // Trees and cars draw from their own sequence, so distant tiles can skip them and still match.
  let m = 0;
  const prop = () => hash(gx, gz, SEED + 5_000 + m++) / 2 ** 32;
  b.street(x, z, y);
  // Trees are drawn as copies; only their trunks are left here, for physics.
  const detailed = props && isDetailed(gx, gz);
  const saplings: Sapling[] = [];
  const buildings: Building[] = [];
  const tree = (tx: number, tz: number, ty: number, tall: number, tint: number) => {
    saplings.push({ x: tx, y: ty, z: tz, size: tall, tint });
    b.boxes.push(tx - 0.15, ty, tz - 0.15, tx + 0.15, ty + tall * 0.45, tz + 0.15);
  };
  const dress = () => {
    b.dresser.trees(saplings, gx, gz);
    if (detailed) b.dresser.buildings(buildings, { x, z, size: LOT, inner: INNER }, gx, gz);
  };

  // Street trees on the pavement and parked cars at the kerb, on all four sides.
  for (let side = 0; side < 4 && props; side++) {
    const at = (along: number, inset: number): [number, number] =>
      side === 0 ? [x + along, z + inset]
      : side === 1 ? [x + along, z + LOT - inset]
      : side === 2 ? [x + inset, z + along]
      : [x + LOT - inset, z + along];
    const planted = new Set<number>();
    for (let d = 20; d <= LOT - 20; d += 14) {
      const [tx, tz] = at(d, 10.2);
      if (prop() < 0.65 && clear(tx - 1, tz - 1, tx + 1, tz + 1)) {
        planted.add(d);
        tree(tx, tz, y, 5.5 + prop() * 3, prop());
      }
    }
    if (detailed) b.dresser.pavement(side, at, y, LOT, planted, (px, pz) => clear(px - 1, pz - 1, px + 1, pz + 1), gx, gz);
    // The planned main streets have two full lanes each way, with no room to park.
    const [sx, sz] = at(LOT / 2, 0);
    if (linesNear(wx - x + sx, wz - z + sz, false).some((l) => l.line.kind === 'c2' && l.dist < 2)) continue;
    for (let d = 20; d <= LOT - 20; d += 6.5) {
      if (prop() > 0.42) continue;
      const [cx, cz] = at(d, 7.7);
      const hx = side < 2 ? 2.2 : 0.9;
      const hz = side < 2 ? 0.9 : 2.2;
      if (!clear(cx - hx, cz - hz, cx + hx, cz + hz)) continue;
      // Everyone parks facing the way traffic goes on their side of the street.
      const [tx, tz] = side === 0 ? [1, 0] : side === 1 ? [-1, 0] : side === 2 ? [0, -1] : [0, 1];
      b.cars.push(cx, y, cz, tx, tz, prop());
    }
  }

  const ix = x + SETBACK;
  const iz = z + SETBACK;
  if (rnd() < 0.08) {
    if (!clear(ix, iz, ix + INNER, iz + INNER)) return dress();
    b.box(ix, iz, ix + INNER, iz + INNER, y, y + 0.35, LAWN);
    for (let i = 0; i < 45 && props; i++) {
      tree(ix + 4 + prop() * (INNER - 8), iz + 4 + prop() * (INNER - 8), y + 0.3, 6 + prop() * 6, prop());
    }
    dress();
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
        if (props && prop() < 0.7 && clear(px, pz, px + size, pz + size)) tree(px + size / 2, pz + size / 2, y, 6 + prop() * 4, prop());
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
        if (!clear(x0, z0, x1, z1)) continue;
        b.box(x0, z0, x1, z1, y, top, wall, MASONRY, ROOF, offset);
        if (detailed) buildings.push({ x0, z0, x1, z1, y0: y, y1: top, wall, offset });
        if (hut && props) b.box(x0 + 3, z0 + 3, x0 + 7, z0 + 8, top, top + 2.8, ROOF);
        continue;
      }

      // Downtown: a wide podium with a tower on it, stepping in once or twice.
      if (!clear(x0, z0, x1, z1)) continue;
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
  dress();
}

/** Streets and buildings in one terrain tile, or null if it holds none. */
export function buildCity(level: number, ix: number, iz: number): { mesh: MeshData; boxes: Float32Array<ArrayBuffer>; cars: Float32Array<ArrayBuffer>; street: StreetData | null } | null {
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
  const mesh = b.finish();
  return mesh && { mesh, boxes: new Float32Array([...b.boxes, ...b.dresser.boxes]), cars: new Float32Array(b.cars), street: b.dresser.finish() };
}
