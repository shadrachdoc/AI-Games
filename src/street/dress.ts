import { SEED } from '../config.ts';
import type { Rgb } from '../world/meshBuilder.ts';
import { hash } from '../world/noise.ts';
import { BAY, FLOOR, TILE, windowCell } from '../world/windows.ts';
import { DEPTH, HALF_BAY, type Piece, PIECES } from './pieces.ts';

/** City blocks put together from detailed pieces, by grid place. For now one, to look at and measure. */
export const DETAILED: readonly (readonly [number, number])[] = [[-906, 453]];
export const isDetailed = (gx: number, gz: number) => DETAILED.some(([x, z]) => x === gx && z === gz);

/** Shop names on the lettering sheet. A sign numbered this much higher has the shop's colour but no name. */
export const SIGNS = 16;
/** Numbers per copy: piece, place (3), facing (x, z), width and height scale, colour (3), and a number for its window, sign or brick. */
export const COPY = 12;
/** Numbers per group: first copy, how many, middle (3), radius, and the way it faces (0, 0 if it can be seen from everywhere). */
export const GROUP = 8;

export interface StreetData { copies: Float32Array<ArrayBuffer>; groups: Float32Array<ArrayBuffer> }
/** A building with painted walls: its box, colour, and where on the wall texture its windows start. */
export interface Building { x0: number; z0: number; x1: number; z1: number; y0: number; y1: number; wall: Rgb; offset: number }
export interface Sapling { x: number; y: number; z: number; size: number; tint: number }

const CLOTH: Rgb[] = [[0.35, 0.03, 0.03], [0.03, 0.14, 0.07], [0.03, 0.06, 0.2], [0.42, 0.2, 0.03], [0.12, 0.03, 0.1]];
const DOORS: Rgb[] = [[0.1, 0.22, 0.14], [0.3, 0.05, 0.04], [0.08, 0.1, 0.2], [0.25, 0.15, 0.08]];
/** Leaf colours, commonest first, each a range. */
const AUTUMN: [Rgb, Rgb][] = [
  [[0.78, 0.4, 0.045], [0.8, 0.5, 0.07]], [[0.74, 0.29, 0.03], [0.78, 0.38, 0.04]], [[0.5, 0.4, 0.06], [0.62, 0.46, 0.06]],
  [[0.26, 0.31, 0.055], [0.4, 0.38, 0.06]], [[0.55, 0.16, 0.03], [0.66, 0.24, 0.035]],
];
const WHITE: Rgb = [1, 1, 1];

export class Dresser {
  private readonly copies: number[] = [];
  private readonly groups: number[] = [];
  /** Solid things on the pavement, as in TileData.boxes. */
  readonly boxes: number[] = [];
  private from = 0;

  private put(piece: Piece, x: number, y: number, z: number, nx: number, nz: number, color: Rgb, code = 0, sx = 1, sy = 1): void {
    this.copies.push(PIECES.indexOf(piece), x, y, z, nx, nz, sx, sy, ...color, code);
  }
  /** Everything put down since the last call becomes one group, shown or hidden together. */
  private close(x: number, y: number, z: number, r: number, nx = 0, nz = 0): void {
    const n = this.copies.length / COPY;
    if (n > this.from) this.groups.push(this.from, n - this.from, x, y, z, r, nx, nz);
    this.from = n;
  }

  finish(): StreetData | null {
    return this.copies.length ? { copies: new Float32Array(this.copies), groups: new Float32Array(this.groups) } : null;
  }

  /** The four walls of every building in a block. `lot` is the block's own corner and size. */
  buildings(list: Building[], lot: { x: number; z: number; size: number; inner: number }, gx: number, gz: number): void {
    let n = 0;
    const rnd = () => hash(gx, gz, SEED + 9_000 + n++) / 2 ** 32;
    const inside = (x: number, z: number, y: number, but: Building) => list.some((b) => b !== but && y < b.y1 && x > b.x0 && x < b.x1 && z > b.z0 && z < b.z1);
    for (const b of list) {
      const floors = Math.round((b.y1 - b.y0) / FLOOR);
      // What sort of building this is.
      const brick = rnd() < 0.6 ? 2 : 0;
      const sort = rnd();
      const cloth = CLOTH[Math.floor(rnd() * CLOTH.length)];
      const paint = DOORS[Math.floor(rnd() * DOORS.length)];
      const sign = Math.floor(rnd() * SIGNS);
      const pale: Rgb = [Math.min(1, b.wall[0] * 1.15), Math.min(1, b.wall[1] * 1.15), Math.min(1, b.wall[2] * 1.15)];
      const faces: [number, number, number, number, number, number][] = [
        [b.x0, b.z1, b.x1, b.z1, 0, 1], [b.x1, b.z0, b.x0, b.z0, 0, -1], [b.x1, b.z1, b.x1, b.z0, 1, 0], [b.x0, b.z0, b.x0, b.z1, -1, 0],
      ];
      faces.forEach(([ax, az, bx, bz, nx, nz]) => {
        const width = Math.abs(bx - ax) + Math.abs(bz - az);
        const bays = Math.max(1, Math.round(width / BAY));
        const step = width / bays;
        const sx = step / (HALF_BAY * 2);
        const [mx, mz] = [(ax + bx) / 2, (az + bz) / 2];
        // On the pavement side there are shops and doors; the rest looks on to yards.
        const reach = 9;
        const street = mx + nx * reach < lot.x + 13 || mx + nx * reach > lot.x + lot.size - 13 || mz + nz * reach < lot.z + 13 || mz + nz * reach > lot.z + lot.size - 13;
        const entrance = Math.floor(bays / 2);
        const stairs = !street && sort < 0.6 ? 1 + Math.floor(rnd() * (bays - 2)) : street && sort < 0.3 ? 1 + Math.floor(rnd() * (bays - 2)) : -1;
        const balconies = street && sort > 0.55;
        for (let low = 0; low < floors; low += 4) {
          const high = Math.min(floors, low + 4);
          for (let k = low; k < high; k++) {
            const y = b.y0 + k * FLOOR;
            const shade = 0.75 + (0.25 * (k + 0.5)) / floors;
            const color: Rgb = [b.wall[0] * shade, b.wall[1] * shade, b.wall[2] * shade];
            for (let i = 0; i < bays; i++) {
              const t = (i + 0.5) / bays;
              const [x, z] = [ax + (bx - ax) * t, az + (bz - az) * t];
              const blocked = inside(x + nx * 3.4, z + nz * 3.4, y + 2, b);
              const chance = rnd();
              // Between two buildings there is no room, and nothing to see.
              if (blocked) continue;
              if (k === 0 && street) {
                if (i === entrance) this.put('door', x, y, z, nx, nz, paint, brick, sx);
                else {
                  const half = i < entrance ? 0 : 1;
                  this.put('shop', x, y, z, nx, nz, b.wall, ((sign + half * 5) % SIGNS) + (i === (half ? Math.floor((entrance + bays) / 2) : Math.floor((entrance - 1) / 2)) ? 0 : SIGNS), sx);
                  if ((sign + half) % 3) this.put('awning', x, y, z, nx, nz, cloth, 0, sx);
                }
                continue;
              }
              const cell = windowCell(b.offset + i, b.offset + k);
              this.put('window', x, y, z, nx, nz, color, brick + (cell.lit ? 0 : 0.1 + 0.8 * cell.bright), sx);
              if (i === stairs) {
                if (k > 0) this.put('fireEscape', x, y, z, nx, nz, WHITE);
              } else if (balconies && k > 0 && (i % 3 === 1) && i !== entrance) this.put('balcony', x, y, z, nx, nz, WHITE);
              else if (chance < 0.1 && k > 0) this.put('aircon', x, y, z, nx, nz, WHITE);
            }
          }
          if (high === floors) {
            for (let i = 0; i < bays; i++) {
              const t = (i + 0.5) / bays;
              const [x, z] = [ax + (bx - ax) * t, az + (bz - az) * t];
              if (!inside(x + nx * 0.9, z + nz * 0.9, b.y1, b)) this.put('cornice', x, b.y1, z, nx, nz, pale, 0, sx);
              this.put('parapet', x, b.y1, z, nx, nz, b.wall, 0, sx);
            }
          }
          const tall = (high - low) * FLOOR;
          this.close(mx, b.y0 + low * FLOOR + tall / 2, mz, Math.hypot(width / 2, tall / 2) + 1, nx, nz);
        }
      });
      for (const [x, z] of [[b.x0, b.z0], [b.x1, b.z0], [b.x0, b.z1], [b.x1, b.z1]]) this.put('corner', x, b.y0, z, 0, 1, pale, 0, 1, b.y1 + 0.75 - b.y0);
      this.close((b.x0 + b.x1) / 2, (b.y0 + b.y1) / 2, (b.z0 + b.z1) / 2, Math.hypot(b.x1 - b.x0, b.y1 - b.y0, b.z1 - b.z0) / 2);

      // On the roof, away from the hut in the corner.
      const [rx, rz] = [(b.x0 + b.x1) / 2, (b.z0 + b.z1) / 2];
      if (rnd() < 0.6) this.put('tank', rx + 5 + rnd() * 5, b.y1, rz - 8 + rnd() * 6, 0, 1, WHITE);
      for (let i = 0, m = 1 + Math.floor(rnd() * 4); i < m; i++) this.put('cooler', rx - 9 + i * 3.4, b.y1, rz + 5 + rnd() * 4, 0, 1, WHITE);
      for (let i = 0; i < 5; i++) this.put('vent', rx - 3 + rnd() * 14, b.y1, rz + rnd() * 3 - 1, 0, 1, WHITE);
      this.close(rx, b.y1 + 2, rz, 18);
    }
  }

  /** Autumn trees: mostly gold and orange, some still turning. */
  trees(list: Sapling[], gx: number, gz: number): void {
    list.forEach(({ x, y, z, size, tint }, i) => {
      const rnd = (k: number) => hash(gx * 8 + k, gz, SEED + 12_000 + i) / 2 ** 32;
      const a = rnd(0) * Math.PI * 2;
      const [from, to] = AUTUMN[Math.floor(rnd(1) ** 1.3 * AUTUMN.length)];
      const color: Rgb = [0, 1, 2].map((k) => from[k] + (to[k] - from[k]) * tint) as unknown as Rgb;
      const [kind, tall] = [rnd(2) < 0.5 ? 'A' : 'B', size * 1.35] as const;
      this.put(`trunk${kind}`, x, y, z, Math.cos(a), Math.sin(a), WHITE, 0, tall, tall);
      this.put(`leaves${kind}`, x, y, z, Math.cos(a), Math.sin(a), color, 0, tall, tall);
      this.close(x, y + tall / 2, z, tall * 0.6);
    });
  }

  /** Furniture along one side of the block. `at` gives the place for a distance along the side and one in from the middle of the road. */
  pavement(side: number, at: (along: number, inset: number) => [number, number], y: number, length: number, planted: Set<number>, clear: (x: number, z: number) => boolean, gx: number, gz: number): void {
    let n = 0;
    const rnd = () => hash(gx, gz, SEED + 10_000 + side * 500 + n++) / 2 ** 32;
    // Out towards the road.
    const [ox, oz] = [[0, -1], [0, 1], [-1, 0], [1, 0]][side];
    const place = (piece: Piece, along: number, inset: number, out: 1 | -1, wide = 0, tall = 0, color: Rgb = WHITE) => {
      const [x, z] = at(along, inset);
      if (!clear(x, z)) return;
      this.put(piece, x, y, z, ox * out, oz * out, color);
      const [hx, hz] = ox ? [0.15, wide] : [wide, 0.15];
      if (tall) this.boxes.push(x - hx, y, z - hz, x + hx, y + tall, z + hz);
    };
    for (let d = 27; d <= length - 20; d += 28) {
      place('lamp', d, 9.75, 1, 0.12, 8);
      place('parkingSign', d + 14, 9.7, 1, 0.05, 2.7);
      place('manhole', d + 5, 4.6, 1);
    }
    for (let d = 20; d <= length - 20; d += 14) {
      const what = rnd();
      if (!planted.has(d)) {
        if (what < 0.7) place('bench', d, 10.3, -1, 0.9, 0.5);
        else {
          place('stand', d - 0.9, 10.2, 1, 0.35, 0.8);
          place('stand', d + 0.9, 10.2, 1, 0.35, 0.8);
        }
        place('bin', d + 1.8, 10.2, 1, 0.28, 1);
      } else if (what < 0.35) place('planter', d + 3, 10.2, 1, 0.7, 0.6, [0.55 + rnd() * 0.3, 0.1 + rnd() * 0.35, 0.12 + rnd() * 0.3]);
    }
    place('hydrant', 34 + Math.floor(rnd() * 3) * 14, 9.8, 1, 0.15, 0.75);
    if (side % 2) place('postbox', 18, 10.2, -1, 0.3, 1.3);
    const [mx, mz] = at(length / 2, 10);
    this.close(mx, y + 3, mz, length / 2);
  }
}

export { DEPTH, TILE };
