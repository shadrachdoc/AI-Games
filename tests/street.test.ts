import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import type { WorldMap } from '../src/map/types.ts';
import { COPY, DETAILED, GROUP } from '../src/street/dress.ts';
import { DEPTH, makePieces, PIECES } from '../src/street/pieces.ts';
import { buildTile } from '../src/world/buildTile.ts';
import { landPlan } from '../src/world/plan.ts';
import { LOT } from '../src/world/terrain.ts';
import { useWorld } from '../src/world/world.ts';

const map: WorldMap = JSON.parse(readFileSync('map/map.json', 'utf8'));
useWorld(landPlan(map, new Uint8Array(readFileSync('map/elevation.bin')).buffer));
const [gx, gz] = DETAILED[0];
const make = () => buildTile(0, gx >> 1, gz >> 1);
const tile = make();
const { copies, groups } = tile.street!;
const [ox, oz] = [(gx & 1) * LOT, (gz & 1) * LOT];
const y0 = Math.min(...[...Array(copies.length / COPY)].map((_, i) => copies[i * COPY + 2]));
const all = [...Array(copies.length / COPY)].map((_, i) => ({ piece: PIECES[copies[i * COPY]], x: copies[i * COPY + 1] - ox, y: copies[i * COPY + 2], z: copies[i * COPY + 3] - oz, nx: copies[i * COPY + 4], nz: copies[i * COPY + 5] }))
  // Trees of the other blocks in the same tile come along.
  .filter((p) => !/^(trunk|leaves)/.test(p.piece) || (p.x > 0 && p.x < LOT && p.z > 0 && p.z < LOT));

test('a detailed block is always built the same, and only where it should be', () => {
  assert.deepEqual(make().street, tile.street);
  const plain = buildTile(0, (gx >> 1) + 2, gz >> 1).street!.copies;
  for (let i = 0; i < plain.length; i += COPY) assert.match(PIECES[plain[i]], /^(trunk|leaves)[AB]$/);
  assert.equal(buildTile(1, gx >> 2, gz >> 2).street, null);
});

test('every shape is sound: numbers, unit normals, and faces that point outwards', () => {
  for (const [name, levels] of Object.entries(makePieces())) {
    for (const { shape: s } of levels) {
      assert.ok(s.index.length > 0 && s.index.every((i) => i < s.pos.length / 3) && s.pos.every(Number.isFinite), name);
      let against = 0;
      for (let i = 0; i < s.index.length; i += 3) {
        const [a, b, c] = [0, 1, 2].map((k) => s.pos.slice(s.index[i + k] * 3, s.index[i + k] * 3 + 3));
        const n = s.nor.slice(s.index[i] * 3, s.index[i] * 3 + 3);
        assert.ok(Math.abs(Math.hypot(...n) - 1) < 1e-6, name);
        const [u, v] = [b.map((q, k) => q - a[k]), c.map((q, k) => q - a[k])];
        const f = [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]];
        if (f[0] * n[0] + f[1] * n[1] + f[2] * n[2] < -1e-9) against++;
      }
      // Leaves are seen from both sides, and lit as one round crown.
      if (!name.startsWith('leaves')) assert.equal(against, 0, `${name}: ${against} faces turned the wrong way`);
    }
  }
});

test('pieces keep to their block, and furniture to the pavement', () => {
  const street = ['trunkA', 'trunkB', 'lamp', 'bench', 'bin', 'hydrant', 'planter', 'postbox', 'parkingSign', 'stand'];
  const count: Record<string, number> = {};
  for (const p of all) {
    count[p.piece] = (count[p.piece] ?? 0) + 1;
    assert.ok(p.x > 0 && p.x < LOT && p.z > 0 && p.z < LOT, `${p.piece} at ${p.x}, ${p.z}`);
    if (!street.includes(p.piece)) continue;
    const edge = Math.min(p.x, p.z, LOT - p.x, LOT - p.z);
    assert.equal(p.y, y0, `${p.piece} is off the ground`);
    assert.ok((edge > 9.5 && edge < 12.5) || (p.piece.startsWith('trunk') && edge > 13), `${p.piece} ${edge} m from the middle of the road`);
  }
  console.log('  ', JSON.stringify(count), all.length, 'copies in', groups.length / GROUP, 'groups');
  assert.ok(all.length > 1_000 && Object.keys(count).length >= 20);
});

test('walls stand on the buildings, and every window lies over a painted one', () => {
  const { positions, normals, uvs, index } = tile.city!;
  assert.ok(index.length && uvs.length);
  for (const p of all.filter((q) => q.piece === 'window')) {
    let on = false;
    for (let v = 0; v < positions.length / 3 && !on; v += 1) {
      if (Math.abs(normals[v * 3] - p.nx) > 0.01 || Math.abs(normals[v * 3 + 2] - p.nz) > 0.01) continue;
      on = Math.abs((p.nx ? positions[v * 3] - ox - p.x : positions[v * 3 + 2] - oz - p.z)) < 0.002;
    }
    assert.ok(on, `window at ${p.x}, ${p.y}, ${p.z}`);
  }
  assert.ok(DEPTH < 0.3); // people are stopped by the wall behind, so it must not stand out far
  for (let g = 0, next = 0; g < groups.length; g += GROUP) {
    assert.equal(groups[g], next);
    next += groups[g + 1];
  }
});

test('nothing solid stands in a parking place', () => {
  const cars = tile.cars!;
  for (let b = 0; b < tile.boxes!.length; b += 6) {
    const [x0, , z0, x1, , z1] = tile.boxes!.subarray(b, b + 6);
    if (x1 - x0 > 5) continue;
    for (let c = 0; c < cars.length; c += 6) {
      const long = Math.abs(cars[c + 3]) > 0.5;
      const [hx, hz] = long ? [2.4, 1] : [1, 2.4];
      assert.ok(x0 > cars[c] + hx || x1 < cars[c] - hx || z0 > cars[c + 2] + hz || z1 < cars[c + 2] - hz, `box at ${x0}, ${z0}`);
    }
  }
});
