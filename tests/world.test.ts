import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { BLOCK_SEGMENTS, BLOCK_SIZE, HALF_MAP } from '../src/config.ts';
import type { WorldMap } from '../src/map/types.ts';
import { buildTile, type TileData } from '../src/world/buildTile.ts';
import { waterAt } from '../src/world/land.ts';
import { landPlan, riversNear } from '../src/world/plan.ts';
import { heightAt } from '../src/world/terrain.ts';
import { useWorld } from '../src/world/world.ts';

const map: WorldMap = JSON.parse(readFileSync('map/map.json', 'utf8'));
useWorld(landPlan(map, new Uint8Array(readFileSync('map/elevation.bin')).buffer));

const N = BLOCK_SEGMENTS + 1;
const blockOf = (p: readonly number[]) => [Math.floor(p[0] / BLOCK_SIZE), Math.floor(p[1] / BLOCK_SIZE)] as const;
const verrick = blockOf(map.cities[0].at);
const river = blockOf(map.rivers[0].points[400]);
const peak = blockOf(map.mountains[0].peak.at);
const lake = blockOf(map.lakes[0].outline[0]);
const sites = { verrick, river, peak, lake, coast: blockOf(map.coastline[0][40]) };

// Covers everything drawn; the boxes used only by physics are tested in physics.test.ts.
const digest = (t: TileData) => {
  const sum = createHash('sha256');
  for (const part of [t, t.city, t.roads, t.water]) if (part) for (const [k, v] of Object.entries(part)) if (k !== 'boxes' && ArrayBuffer.isView(v)) sum.update(v as Uint8Array);
  return sum.digest('hex');
};

test('a tile is identical however often and in whatever order it is built', () => {
  const jobs = Object.values(sites).flatMap(([x, z]) => [[0, x, z], [2, x >> 2, z >> 2], [5, x >> 5, z >> 5]]);
  const first = jobs.map(([l, x, z]) => digest(buildTile(l, x, z)));
  const again = jobs.toReversed().map(([l, x, z]) => digest(buildTile(l, x, z))).toReversed();
  assert.deepEqual(first, again);
  assert.equal(new Set(first).size, jobs.length);
});

test('a tile knows its full height, so nothing in it is wrongly skipped as off-screen', () => {
  const deep = map.lakes.map((l) => blockOf([0, 1].map((k) => l.outline.reduce((s, p) => s + p[k], 0) / l.outline.length)));
  let lakes = 0;
  for (const [x, z] of [...Object.values(sites), ...deep]) {
    for (const level of [0, 1, 4]) {
      const t = buildTile(level, x >> level, z >> level);
      if (t.water) lakes++;
      for (const part of [t, t.water, t.city, t.roads]) {
        for (let i = 1; part && i < part.positions.length; i += 3) {
          assert.ok(part.positions[i] >= t.minY - 0.01 && part.positions[i] <= t.maxY + 0.01, `${level}/${x}/${z}`);
        }
      }
    }
  }
  assert.ok(lakes > 40);
});

test('neighbouring blocks share exact edges', () => {
  for (const [name, [bx, bz]] of Object.entries(sites)) {
    const here = buildTile(0, bx, bz);
    const east = buildTile(0, bx + 1, bz);
    const south = buildTile(0, bx, bz + 1);
    for (let k = 0; k < N; k++) {
      for (const [other, a, b] of [[east, k * N + N - 1, k * N], [south, (N - 1) * N + k, k]] as const) {
        assert.equal(here.positions[a * 3 + 1], other.positions[b * 3 + 1], name);
        for (let c = 0; c < 3; c++) {
          assert.equal(here.normals[a * 3 + c], other.normals[b * 3 + c], name);
          assert.equal(here.colors[a * 4 + c], other.colors[b * 4 + c], name);
        }
      }
    }
  }
});

test('the 3D coast follows the planned coast', () => {
  let checked = 0;
  for (const outline of map.coastline) {
    for (let i = 1; i < outline.length; i += 5) {
      const [a, b] = [outline[i - 1], outline[i]];
      const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
      const mid = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
      const n = [-(b[1] - a[1]) / len, (b[0] - a[0]) / len];
      const near = [-600, -450, -300, -150, 0, 150, 300, 450, 600].map((d) => heightAt(mid[0] + n[0] * d, mid[1] + n[1] * d) > 0);
      if (near.includes(true) && near.includes(false)) checked++;
      else assert.fail(`no shore within 600 m of ${mid.map(Math.round)}`);
    }
  }
  assert.ok(checked > 300);
});

test('the map edge is all sea', () => {
  for (let t = -HALF_MAP; t <= HALF_MAP; t += 500) {
    for (const [x, z] of [[t, HALF_MAP], [t, -HALF_MAP], [HALF_MAP, t], [-HALF_MAP, t]]) assert.ok(heightAt(x, z) < 0);
  }
});

test('rivers hold water all along and never flow uphill', () => {
  const dry: string[] = [];
  let total = 0;
  for (const r of map.rivers) {
    let last = Infinity;
    for (const [x, z] of r.points.slice(1, -1)) {
      total++;
      const water = waterAt(x, z);
      if (!(heightAt(x, z) < water)) dry.push(`${r.name} ${x},${z} ground ${heightAt(x, z)} water ${water}`);
      const own = riversNear(x, z).filter((n) => n.dist < 5).map((n) => n.level);
      if (own.length === 1) {
        assert.ok(own[0] <= last + 1e-6, `${r.name} rises at ${x},${z}`);
        last = own[0];
      }
    }
  }
  assert.ok(dry.length < total * 0.005, `${dry.length} of ${total} dry: ${dry.slice(0, 5).join(' | ')}`);
});

test('water never ends in mid-air', () => {
  // Wherever a water surface stops, the ground must already be above it.
  const bad: string[] = [];
  let edges = 0;
  const probe = (x: number, z: number) => {
    const dryStart = Number.isNaN(waterAt(x, z));
    if (dryStart === Number.isNaN(waterAt(x + 40, z))) return;
    edges++;
    let [lo, hi] = [x, x + 40];
    while (hi - lo > 1) {
      const mid = (lo + hi) / 2;
      if (Number.isNaN(waterAt(mid, z)) === dryStart) lo = mid;
      else hi = mid;
    }
    const px = dryStart ? hi : lo;
    const level = waterAt(px, z);
    const gap = level - heightAt(px, z);
    if (gap > 0.3 && level > 0.5) bad.push(`${Math.round(px)},${Math.round(z)} by ${gap.toFixed(1)}`);
  };
  for (const l of map.lakes) {
    const xs = l.outline.map((p) => p[0]);
    const zs = l.outline.map((p) => p[1]);
    for (let z = Math.min(...zs) - 900; z < Math.max(...zs) + 900; z += 211) {
      for (let x = Math.min(...xs) - 900; x < Math.max(...xs) + 900; x += 40) probe(x, z);
    }
  }
  assert.ok(edges > 200);
  assert.ok(bad.length < edges * 0.01, `${bad.length} of ${edges}: ${bad.slice(0, 6).join(' | ')}`);
});

test('every city has streets and buildings, all on level ground inside their own tile', () => {
  for (const city of map.cities) {
    const [bx, bz] = blockOf(city.at);
    let built = 0;
    for (let dz = -6; dz <= 6; dz += 3) {
      for (let dx = -6; dx <= 6; dx += 3) {
        const c = buildTile(0, bx + dx, bz + dz).city;
        if (!c) continue;
        built++;
        for (let i = 0; i < c.positions.length; i += 3) {
          const [x, y, z] = c.positions.subarray(i, i + 3);
          assert.ok(x >= 0 && x <= BLOCK_SIZE && z >= 0 && z <= BLOCK_SIZE && y >= city.level);
        }
      }
    }
    assert.ok(built >= 12, `${city.name}: ${built} of 25 blocks built`);
  }
});

test('the world has not changed', () => {
  // Fails when generation changes at all. If that was intended, update the value.
  const all = Object.values(sites).map(([x, z]) => digest(buildTile(0, x, z)) + digest(buildTile(3, x >> 3, z >> 3))).join();
  assert.equal(createHash('sha256').update(all).digest('hex').slice(0, 16), '5b71842270b80417');
});
