export type Rgb = readonly [number, number, number];
export type V3 = readonly [number, number, number];

/** Finished geometry, ready to transfer out of a worker. */
export interface MeshData {
  positions: Float32Array<ArrayBuffer>;
  normals: Float32Array<ArrayBuffer>;
  uvs: Float32Array<ArrayBuffer>;
  colors: Uint8Array<ArrayBuffer>;
  index: Uint32Array<ArrayBuffer>;
  /** Index counts, one per material, in order. */
  counts: number[];
  minY: number;
  maxY: number;
}

/** Collects vertices in growable arrays, with a separate triangle list for each material. */
export class MeshBuilder {
  count = 0;
  minY = Infinity;
  maxY = -Infinity;
  pos = new Float32Array(3 * 4_096);
  nor = new Float32Array(3 * 4_096);
  uv = new Float32Array(2 * 4_096);
  col = new Uint8Array(4 * 4_096);
  readonly index: number[][];

  constructor(groups: number) {
    this.index = Array.from({ length: groups }, () => []);
  }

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
    if (p[1] < this.minY) this.minY = p[1];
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

  finish(): MeshData | null {
    if (this.count === 0) return null;
    const counts = this.index.map((l) => l.length);
    const index = new Uint32Array(counts.reduce((a, b) => a + b));
    let at = 0;
    for (const list of this.index) {
      index.set(list, at);
      at += list.length;
    }
    return {
      positions: this.pos.slice(0, this.count * 3),
      normals: this.nor.slice(0, this.count * 3),
      uvs: this.uv.slice(0, this.count * 2),
      colors: this.col.slice(0, this.count * 4),
      index, counts, minY: this.minY, maxY: this.maxY,
    };
  }
}
