import * as THREE from 'three';
import { BLOCK_SEGMENTS, FAR_SEGMENTS, SPLIT_DISTANCE, TOP_LEVEL } from '../config.ts';
import type { FloatingOrigin } from '../engine/FloatingOrigin.ts';
import { buildTileIndex, segmentsOf, type TileData, tileSize } from './buildTile.ts';
import { createCityMaterials } from './cityMaterials.ts';
import type { MeshData } from './meshBuilder.ts';
import type { LandPlan } from './plan.ts';
import { createRoadMaterials } from './roadMaterials.ts';
import { createTerrainMaterial } from './terrainMaterial.ts';
import type { TileRequest } from './tile.worker.ts';

/** Share of the time spent turning finished tiles into meshes, and the most per frame in milliseconds. */
const ADD_SHARE = 0.18;
const ADD_MOST_MS = 9;
/** Two jobs per worker: the next is already waiting when one finishes. */
const JOBS_PER_WORKER = 2;
const RESELECT_DISTANCE = 20;
/** Tiles up to this level (2 km wide) cast and receive shadows. */
const SHADOW_LEVEL = 3;

interface Slot { worker: Worker; jobs: number }
interface Job { key: string; level: number; ix: number; iz: number; priority: number }
interface Tile { mesh: THREE.Mesh; level: number; ix: number; iz: number; data: TileData | null }

const keyOf = (level: number, ix: number, iz: number) => `${level}/${ix}/${iz}`;

/**
 * Covers the whole map with tiles: 250 m blocks round the camera, then ever larger and simpler
 * ones to the horizon. A tile stays up until everything replacing it is ready, so no holes open.
 */
export class TileStreamer {
  readonly group = new THREE.Group();
  readonly tiles = new Map<string, Tile>();
  /** Goes up whenever nearby shadow-casting tiles change. */
  version = 0;
  shown = new Set<string>();

  private readonly origin: FloatingOrigin;
  private readonly ground = createTerrainMaterial();
  private readonly cityMaterials: THREE.Material[];
  private readonly roadMaterials: THREE.Material[];
  private readonly water: THREE.Material;
  private readonly indices = new Map([BLOCK_SEGMENTS, FAR_SEGMENTS].map((s) => [s, new THREE.BufferAttribute(buildTileIndex(s), 1)]));
  private readonly slots: Slot[] = [];
  private readonly inFlight = new Set<string>();
  private queue: Job[] = []; // least urgent first, so pop() gives the most urgent
  private arrived: TileData[] = [];
  private needed = new Map<string, Job>();
  private split = new Set<string>();
  private at = new THREE.Vector3(Infinity, 0, 0);
  private stale = false;
  private last = 0;

  constructor(plan: LandPlan, origin: FloatingOrigin, water: THREE.Material, reflections: THREE.Texture, anisotropy: number) {
    this.origin = origin;
    this.water = water;
    this.cityMaterials = createCityMaterials(anisotropy, reflections);
    this.roadMaterials = createRoadMaterials(anisotropy);
    const count = Math.min(6, Math.max(2, (navigator.hardwareConcurrency || 4) - 1));
    for (let i = 0; i < count; i++) {
      const worker = new Worker(new URL('./tile.worker.ts', import.meta.url), { type: 'module' });
      const slot: Slot = { worker, jobs: 0 };
      worker.postMessage({ plan } satisfies TileRequest);
      worker.onmessage = (e: MessageEvent<TileData>) => {
        slot.jobs--;
        this.arrived.push(e.data);
        this.dispatch();
      };
      worker.onerror = (e) => console.error('Terrain worker failed:', e.message);
      this.slots.push(slot);
    }
    origin.onShift(() => {
      for (const tile of this.tiles.values()) this.place(tile);
    });
  }

  /** The finest tile for a block, if it is loaded. Physics is built from it. */
  readonly block = (ix: number, iz: number): TileData | undefined => this.tiles.get(keyOf(0, ix, iz))?.data ?? undefined;

  /** The finest tiles being shown. */
  readonly blocks = (): TileData[] => [...this.tiles.values()].flatMap((t) => (t.data && t.mesh.visible ? [t.data] : []));

  get pending(): number {
    return this.queue.length + this.inFlight.size;
  }

  /** `y` is the camera's height above the ground. */
  update(x: number, y: number, z: number): void {
    const start = performance.now();
    const budget = Math.min(ADD_MOST_MS, (start - this.last) * ADD_SHARE);
    this.last = start;
    while (this.arrived.length > 0 && performance.now() - start < budget) {
      const data = this.arrived.shift()!;
      const key = keyOf(data.level, data.ix, data.iz);
      this.inFlight.delete(key);
      // The camera may have moved on or teleported while this was being generated.
      if (this.needed.has(key)) this.add(key, data);
      this.stale = true;
    }
    const moved = Math.hypot(x - this.at.x, y - this.at.y, z - this.at.z) > RESELECT_DISTANCE;
    if (!moved && !this.stale) return;
    this.stale = false;
    if (moved) this.at.set(x, y, z);
    this.select();
  }

  private distance(level: number, ix: number, iz: number): number {
    const size = tileSize(level);
    const dx = Math.max(ix * size - this.at.x, 0, this.at.x - (ix + 1) * size);
    const dz = Math.max(iz * size - this.at.z, 0, this.at.z - (iz + 1) * size);
    return Math.hypot(dx, this.at.y, dz);
  }

  private select(): void {
    this.needed = new Map();
    const split = new Set<string>();
    const show = new Set<string>();

    const want = (key: string, level: number, ix: number, iz: number, dist: number) => {
      // Nearest and biggest-on-screen first.
      this.needed.set(key, { key, level, ix, iz, priority: dist / tileSize(level) + (TOP_LEVEL - level) * 0.12 });
    };
    /** Fills in from finer tiles that are still loaded, if they cover this one completely. */
    const fromFiner = (level: number, ix: number, iz: number): string[] | null => {
      const key = keyOf(level, ix, iz);
      if (this.tiles.has(key)) return [key];
      if (level === 0 || !this.split.has(key)) return null;
      const all: string[] = [];
      for (let q = 0; q < 4; q++) {
        const part = fromFiner(level - 1, ix * 2 + (q & 1), iz * 2 + (q >> 1));
        if (!part) return null;
        all.push(...part);
      }
      return all;
    };
    const visit = (level: number, ix: number, iz: number): string[] | null => {
      const key = keyOf(level, ix, iz);
      const dist = this.distance(level, ix, iz);
      // Splitting a little earlier than merging stops tiles flipping back and forth.
      const reach = tileSize(level) * SPLIT_DISTANCE * (this.split.has(key) ? 1.08 : 1);
      want(key, level, ix, iz, dist);
      if (level === 0 || dist >= reach) return fromFiner(level, ix, iz);
      split.add(key);
      const parts: string[] = [];
      let complete = true;
      for (let q = 0; q < 4; q++) {
        const part = visit(level - 1, ix * 2 + (q & 1), iz * 2 + (q >> 1));
        if (part) parts.push(...part);
        else complete = false;
      }
      if (complete) return parts;
      return this.tiles.has(key) ? [key] : null;
    };
    // The map is centred on 0, so it takes the four tiles that meet there.
    for (let q = 0; q < 4; q++) {
      for (const key of visit(TOP_LEVEL - 1, (q & 1) - 1, (q >> 1) - 1) ?? []) show.add(key);
    }
    this.split = split;

    let near = false;
    for (const [key, tile] of this.tiles) {
      const on = show.has(key);
      if (tile.mesh.visible !== on) {
        tile.mesh.visible = on;
        if (tile.level <= SHADOW_LEVEL) near = true;
      }
      if (!on && !this.needed.has(key)) this.remove(key, tile);
    }
    if (near) this.version++;
    this.shown = show;
    this.queue = [...this.needed.values()].filter((j) => !this.tiles.has(j.key) && !this.inFlight.has(j.key));
    this.queue.sort((a, b) => b.priority - a.priority);
    this.dispatch();
  }

  private dispatch(): void {
    for (let depth = 1; depth <= JOBS_PER_WORKER; depth++) {
      for (const slot of this.slots) {
        if (slot.jobs >= depth) continue;
        const job = this.queue.pop();
        if (!job) return;
        this.inFlight.add(job.key);
        slot.jobs++;
        slot.worker.postMessage({ level: job.level, ix: job.ix, iz: job.iz } satisfies TileRequest);
      }
    }
  }

  private add(key: string, data: TileData): void {
    const size = tileSize(data.level);
    const sphere = new THREE.Sphere(
      new THREE.Vector3(size / 2, (data.minY + data.maxY) / 2, size / 2),
      Math.hypot(size / 2, size / 2, (data.maxY - data.minY) / 2),
    );
    const geometry = new THREE.BufferGeometry();
    geometry.setIndex(data.index ? new THREE.BufferAttribute(data.index, 1) : this.indices.get(segmentsOf(data.level))!);
    geometry.setAttribute('position', new THREE.BufferAttribute(data.positions, 3));
    geometry.setAttribute('normal', new THREE.BufferAttribute(data.normals, 3));
    geometry.setAttribute('color', new THREE.BufferAttribute(data.colors, 4, true));
    geometry.boundingSphere = sphere;
    const mesh = new THREE.Mesh(geometry, this.ground);
    mesh.matrixAutoUpdate = false;
    mesh.receiveShadow = true;
    mesh.castShadow = data.level <= SHADOW_LEVEL;
    mesh.visible = false;

    if (data.city) mesh.add(this.child(meshGeometry(data.city), this.cityMaterials, sphere, data.level <= SHADOW_LEVEL));
    if (data.roads) mesh.add(this.child(meshGeometry(data.roads), this.roadMaterials, sphere, data.level <= SHADOW_LEVEL));
    if (data.water) {
      const water = new THREE.BufferGeometry();
      water.setIndex(new THREE.BufferAttribute(data.water.index, 1));
      water.setAttribute('position', new THREE.BufferAttribute(data.water.positions, 3));
      const up = new Int8Array(data.water.positions.length);
      for (let i = 1; i < up.length; i += 3) up[i] = 127;
      water.setAttribute('normal', new THREE.BufferAttribute(up, 3, true));
      mesh.add(this.child(water, this.water, sphere, false));
    }
    const tile = { mesh, level: data.level, ix: data.ix, iz: data.iz, data: data.level === 0 ? data : null };
    this.place(tile);
    this.tiles.set(key, tile);
    this.group.add(mesh);
  }

  private child(geometry: THREE.BufferGeometry, material: THREE.Material | THREE.Material[], sphere: THREE.Sphere, shadows: boolean): THREE.Mesh {
    geometry.boundingSphere = sphere;
    const mesh = new THREE.Mesh(geometry, material);
    mesh.matrixAutoUpdate = false;
    mesh.castShadow = shadows;
    mesh.receiveShadow = true;
    return mesh;
  }

  private remove(key: string, { mesh }: Tile): void {
    this.group.remove(mesh);
    for (const child of mesh.children) (child as THREE.Mesh).geometry.dispose();
    // Most tiles share an index: detach it so dispose() leaves it on the GPU.
    if ([...this.indices.values()].includes(mesh.geometry.index as THREE.BufferAttribute)) mesh.geometry.setIndex(null);
    mesh.geometry.dispose();
    this.tiles.delete(key);
  }

  private place({ mesh, level, ix, iz }: Tile): void {
    const size = tileSize(level);
    mesh.position.set(ix * size - this.origin.x, 0, iz * size - this.origin.z);
    mesh.updateMatrix();
    mesh.matrixWorldNeedsUpdate = true;
  }
}

function meshGeometry(data: MeshData): THREE.BufferGeometry {
  const geometry = new THREE.BufferGeometry();
  geometry.setIndex(new THREE.BufferAttribute(data.index, 1));
  geometry.setAttribute('position', new THREE.BufferAttribute(data.positions, 3));
  geometry.setAttribute('normal', new THREE.BufferAttribute(data.normals, 3));
  geometry.setAttribute('uv', new THREE.BufferAttribute(data.uvs, 2));
  geometry.setAttribute('color', new THREE.BufferAttribute(data.colors, 4, true));
  let start = 0;
  data.counts.forEach((count, i) => {
    if (count > 0) geometry.addGroup(start, count, i);
    start += count;
  });
  return geometry;
}
