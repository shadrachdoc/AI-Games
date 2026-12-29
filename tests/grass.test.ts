import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import type { WorldMap } from '../src/map/types.ts';
import { Network } from '../src/traffic/network.ts';
import { buildTile } from '../src/world/buildTile.ts';
import { GRASS_CELLS, type GrassData, LAWN_BIT } from '../src/world/grass.ts';
import { GROUND, lines, pads, typesOf } from '../src/world/lines.ts';
import { landPlan } from '../src/world/plan.ts';
import { surfaceAt } from '../src/world/terrain.ts';
import { useWorld } from '../src/world/world.ts';

const map: WorldMap = JSON.parse(readFileSync('map/map.json', 'utf8'));
useWorld(landPlan(map, new Uint8Array(readFileSync('map/elevation.bin')).buffer));
const network = new Network(map);
const n = GRASS_CELLS;

/** Every patch of a block: place in the world and height of the ground. */
function patches(ix: number, iz: number, g: GrassData): { x: number; y: number; z: number; lawn: boolean; edge: boolean; row: boolean }[] {
  const out = [];
  for (let k = 0; k < g.tall.length; k++) {
    if (g.tall[k]) out.push({ x: ix * 250 + (k % n) + 0.5, y: g.base + g.heights[k] * g.step, z: iz * 250 + Math.floor(k / n) + 0.5, lawn: (g.tall[k] & LAWN_BIT) > 0, edge: false, row: false });
  }
  for (let i = 0; i < g.rows.length; i += 6) out.push({ x: ix * 250 + g.rows[i], y: g.rows[i + 1], z: iz * 250 + g.rows[i + 2], lawn: g.rows[i + 5] === 0, edge: g.rows[i + 5] === 1, row: true });
  return out;
}

/** Blocks on every kind of road out in the open, and round junctions. */
const spots: [string, number, number][] = [];
for (const kind of ['m3', 'm2', 'a2', 'a1', 'b1', 'ramp', 'c2']) {
  for (const line of lines.filter((l) => l.kind === kind).filter((_, i, all) => i % Math.ceil(all.length / 3) === 0)) {
    const type = typesOf(line);
    const mid = Math.floor(line.x.length / 2);
    const i = type.findIndex((t, k) => k >= mid && t === GROUND);
    if (i > 0) spots.push([kind, Math.floor(line.x[i] / 250), Math.floor(line.z[i] / 250)]);
  }
}
const ring = pads.find((p) => p.kind === 'roundabout')!;
spots.push(['roundabout', Math.floor(ring.x / 250), Math.floor(ring.z / 250)]);

test('grass lines the roads but never grows in a lane', () => {
  let along = 0;
  let total = 0;
  for (const [kind, ix, iz] of spots) {
    const grass = buildTile(0, ix, iz).grass;
    if (!grass) continue;
    const all = patches(ix, iz, grass);
    total += all.length;
    along += all.filter((p) => p.edge).length;
    // Middles of lanes every few metres, in a grid for looking up.
    const lanes = new Map<string, { x: number; y: number; z: number }[]>();
    for (const { track } of network.near(ix * 250 + 125, iz * 250 + 125, 200)) {
      for (let s = 0; s < track.length; s += 1.5) {
        const p = track.pose(s);
        const key = `${Math.floor(p.x / 4)}/${Math.floor(p.z / 4)}`;
        if (!lanes.has(key)) lanes.set(key, []);
        lanes.get(key)!.push(p);
      }
    }
    for (const p of all) {
      const [cx, cz] = [Math.floor(p.x / 4), Math.floor(p.z / 4)];
      for (let j = -1; j <= 1; j++) for (let i = -1; i <= 1; i++) {
        for (const q of lanes.get(`${cx + i}/${cz + j}`) ?? []) {
          const d = Math.hypot(p.x - q.x, p.z - q.z);
          assert.ok(d > 1.2 || Math.abs(p.y - q.y) > 3, `${kind}: grass ${d.toFixed(2)} m from the middle of a lane at ${p.x.toFixed(0)}, ${p.z.toFixed(0)}${p.edge ? ' (edge)' : ''}`);
        }
      }
    }
  }
  assert.ok(total > 100_000 && along > 1_000, `${total} patches, ${along} along road edges`);
  console.log(`  ${spots.length} blocks, ${total} patches, ${along} along road edges`);
});

test('grass stands on dry ground, and on roundabouts and city parks', () => {
  // It may stand where four blocks meet.
  const blocks = new Set([-9, 9].flatMap((dx) => [-9, 9].map((dz) => `${Math.floor((ring.x + dx) / 250)}/${Math.floor((ring.z + dz) / 250)}`)));
  const island = [...blocks].flatMap((key) => {
    const [ix, iz] = key.split('/').map(Number);
    return patches(ix, iz, buildTile(0, ix, iz).grass!).filter((p) => p.lawn && Math.hypot(p.x - ring.x, p.z - ring.z) < 9);
  });
  assert.ok(island.length > 220, `${island.length} patches on the roundabout`);
  let parks = 0;
  for (let dz = -3; dz <= 3; dz++) {
    for (let dx = -3; dx <= 3; dx++) {
      const [x, z] = map.cities[0].at.map((v) => Math.floor(v / 250));
      const tile = buildTile(0, x + dx, z + dz);
      if (!tile.grass) continue;
      const level = surfaceAt((x + dx) * 250 + 125, (z + dz) * 250 + 125);
      const lawn = patches(x + dx, z + dz, tile.grass).filter((p) => p.lawn && !p.row);
      if (lawn.length > 2_000) parks++;
      for (const p of lawn) assert.ok(Math.abs(p.y - level) < 1.5, `lawn ${p.y - level} m above the street`);
      // Never inside a house: parks are flat, houses are not.
      const boxes = tile.boxes ?? [];
      for (let b = 0; b < boxes.length; b += 6) {
        if (boxes[b + 4] - boxes[b + 1] < 4 || boxes[b + 3] - boxes[b] < 3) continue;
        for (const p of lawn) {
          const [px, pz] = [p.x - (x + dx) * 250, p.z - (z + dz) * 250];
          assert.ok(!(px > boxes[b] && px < boxes[b + 3] && pz > boxes[b + 2] && pz < boxes[b + 5]), 'grass inside a house');
        }
      }
    }
  }
  assert.ok(parks >= 1, 'no city park with grass');
  // Along a river nothing grows below the water.
  const [, x, z] = spots[0];
  for (const p of patches(x, z, buildTile(0, x, z).grass!)) assert.ok(p.y > 0.25);
  assert.deepEqual(buildTile(0, x, z).grass, buildTile(0, x, z).grass);
});
