import type { Rgb } from '../world/meshBuilder.ts';

/** How a surface looks: `painted` takes the colour of the copy; the others are the numbers the shader in StreetView.ts knows. */
export interface Look { color: Rgb; painted?: boolean; rough?: number; metal?: number; kind?: 'plain' | 'wall' | 'pane' | 'sign' | 'bark' | 'display' | 'livery' | 'lamp'; /** Another number, for shapes made for another shader. */ tag?: number }
const KINDS = { plain: 0, wall: 1, pane: 2, sign: 3, bark: 4, display: 5, livery: 6, lamp: 7 };
type P = readonly [number, number, number];

/** Collects the triangles of one street piece, in metres. */
export class Shape {
  readonly pos: number[] = [];
  readonly nor: number[] = [];
  readonly col: number[] = [];
  /** Painted, roughness, metalness and kind of each corner. */
  readonly look: number[] = [];
  readonly uv: number[] = [];
  readonly index: number[] = [];

  corner(p: P, n: P, l: Look, u = 0, v = 0, shade = 1): number {
    this.pos.push(...p);
    this.nor.push(...n);
    this.col.push(l.color[0] * shade, l.color[1] * shade, l.color[2] * shade);
    this.look.push(l.painted ? 1 : 0, l.rough ?? 0.85, l.metal ?? 0, l.tag ?? KINDS[l.kind ?? 'plain']);
    this.uv.push(u, v);
    return this.pos.length / 3 - 1;
  }

  /** Four corners, anticlockwise as seen from the front. */
  quad(a: P, b: P, c: P, d: P, l: Look): this {
    const [ux, uy, uz] = [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
    const [vx, vy, vz] = [d[0] - a[0], d[1] - a[1], d[2] - a[2]];
    const n = [uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx];
    const len = Math.hypot(...n) || 1;
    const m: P = [n[0] / len, n[1] / len, n[2] / len];
    const i = this.corner(a, m, l, 0, 0);
    this.corner(b, m, l, 1, 0);
    this.corner(c, m, l, 1, 1);
    this.corner(d, m, l, 0, 1);
    this.index.push(i, i + 1, i + 2, i, i + 2, i + 3);
    return this;
  }

  /** `sides` names the faces to make: left, right, down, up, back, front. */
  box(x0: number, y0: number, z0: number, x1: number, y1: number, z1: number, l: Look, sides = 'lrduf'): this {
    if (sides.includes('f')) this.quad([x0, y0, z1], [x1, y0, z1], [x1, y1, z1], [x0, y1, z1], l);
    if (sides.includes('b')) this.quad([x1, y0, z0], [x0, y0, z0], [x0, y1, z0], [x1, y1, z0], l);
    if (sides.includes('r')) this.quad([x1, y0, z1], [x1, y0, z0], [x1, y1, z0], [x1, y1, z1], l);
    if (sides.includes('l')) this.quad([x0, y0, z0], [x0, y0, z1], [x0, y1, z1], [x0, y1, z0], l);
    if (sides.includes('u')) this.quad([x0, y1, z1], [x1, y1, z1], [x1, y1, z0], [x0, y1, z0], l);
    if (sides.includes('d')) this.quad([x0, y0, z0], [x1, y0, z0], [x1, y0, z1], [x0, y0, z1], l);
    return this;
  }

  /** A tube along a line, thinner or thicker at the end, with a cap there if wanted. */
  tube(a: P, b: P, ra: number, rb: number, sides: number, l: Look, cap = false): this {
    const d = [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
    const len = Math.hypot(...d);
    const [dx, dy, dz] = d.map((v) => v / len);
    // Two axes across it.
    const flat = Math.abs(dy) > 0.9;
    let [ex, ey, ez] = flat ? [0, dz, -dy] : [-dz, 0, dx];
    const e = Math.hypot(ex, ey, ez);
    [ex, ey, ez] = [ex / e, ey / e, ez / e];
    const [fx, fy, fz] = [dy * ez - dz * ey, dz * ex - dx * ez, dx * ey - dy * ex];
    const first = this.pos.length / 3;
    for (let k = 0; k <= sides; k++) {
      const t = (k / sides) * Math.PI * 2;
      const n: P = [ex * Math.cos(t) + fx * Math.sin(t), ey * Math.cos(t) + fy * Math.sin(t), ez * Math.cos(t) + fz * Math.sin(t)];
      this.corner([a[0] + n[0] * ra, a[1] + n[1] * ra, a[2] + n[2] * ra], n, l, k / sides, 0);
      this.corner([b[0] + n[0] * rb, b[1] + n[1] * rb, b[2] + n[2] * rb], n, l, k / sides, 1);
    }
    for (let k = 0; k < sides; k++) {
      const i = first + k * 2;
      this.index.push(i, i + 2, i + 1, i + 1, i + 2, i + 3);
    }
    if (cap) {
      const m = this.corner(b, [dx, dy, dz], l);
      for (let k = 0; k <= sides; k++) {
        const t = (k / sides) * Math.PI * 2;
        this.corner([b[0] + (ex * Math.cos(t) + fx * Math.sin(t)) * rb, b[1] + (ey * Math.cos(t) + fy * Math.sin(t)) * rb, b[2] + (ez * Math.cos(t) + fz * Math.sin(t)) * rb], [dx, dy, dz], l);
        if (k) this.index.push(m, m + k, m + k + 1);
      }
    }
    return this;
  }
}
