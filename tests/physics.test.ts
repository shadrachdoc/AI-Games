import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { BLOCK_SEGMENTS } from '../src/config.ts';
import { FloatingOrigin } from '../src/engine/FloatingOrigin.ts';
import type { WorldMap } from '../src/map/types.ts';
import { Physics, TICK, type Wish } from '../src/physics/Physics.ts';
import { buildTile, buildTileIndex, type TileData } from '../src/world/buildTile.ts';
import { BRIDGE, type Line, lines, TUNNEL, typesOf } from '../src/world/lines.ts';
import { landPlan } from '../src/world/plan.ts';
import { heightAt } from '../src/world/terrain.ts';
import { useWorld } from '../src/world/world.ts';

const map: WorldMap = JSON.parse(readFileSync('map/map.json', 'utf8'));
useWorld(landPlan(map, new Uint8Array(readFileSync('map/elevation.bin')).buffer));

const cache = new Map<string, TileData>();
const find = (ix: number, iz: number) => {
  const key = `${ix}/${iz}`;
  if (!cache.has(key)) cache.set(key, buildTile(0, ix, iz));
  return cache.get(key)!;
};
const index = buildTileIndex(BLOCK_SEGMENTS);
const STILL: Wish = { x: 0, z: 0, run: false, jump: false };
const FEET = 0.75 + 0.9;

async function start(x: number, y: number, z: number) {
  const origin = new FloatingOrigin();
  origin.follow(x, z);
  const physics = await Physics.create(origin, index);
  physics.land(x, y, z);
  const at = { x, y, z };
  const run = (seconds: number, wish: Wish = STILL, each?: () => void) => {
    for (let t = 0; t < seconds; t += TICK) {
      physics.update(TICK * 1.0001, at, find, wish);
      Object.assign(at, physics.eyes() ?? at);
      origin.follow(at.x, at.z);
      each?.();
    }
  };
  run(0.5);
  assert.ok(!physics.waiting, 'landed');
  return { physics, origin, at, run, feet: () => at.y - FEET };
}

const middleOf = (kind: number, group: string, min: number): [Line, number] => {
  for (const l of lines) {
    if (l.group !== group) continue;
    const type = typesOf(l);
    for (let i = 0; i + min < type.length; i++) if (type.slice(i, i + min).every((t) => t === kind)) return [l, i + (min >> 1)];
  }
  throw new Error('none');
};

test('the player stands on open ground without sinking or drifting', async () => {
  const p = await start(30_010, 3_000, -20_010);
  const [x, z] = [p.at.x, p.at.z];
  p.run(3);
  assert.ok(p.physics.grounded);
  assert.ok(Math.abs(p.feet() - heightAt(x, z)) < 0.25, `${p.feet()} ${heightAt(x, z)}`);
  assert.ok(Math.hypot(p.at.x - x, p.at.z - z) < 0.02);
});

test('bridges and tunnel floors carry the player', async () => {
  for (const [kind, above] of [[BRIDGE, 30], [TUNNEL, 4]] as const) {
    const [l, i] = middleOf(kind, 'motorway', 8);
    const side = 6;
    const p = await start(l.x[i] - l.tz[i] * side, l.y[i] + above, l.z[i] + l.tx[i] * side);
    p.run(1);
    assert.ok(Math.abs(p.feet() - l.y[i]) < 0.3, `type ${kind}: feet ${p.feet()} road ${l.y[i]}`);
    // Run 60 m along it and stay on it.
    p.run(7.5, { x: l.tx[i], z: l.tz[i], run: true, jump: false });
    const gone = (p.at.x - l.x[i]) * l.tx[i] + (p.at.z - l.z[i]) * l.tz[i];
    assert.ok(gone > 50, `went ${gone}`);
    assert.ok(Math.abs(p.feet() - l.y[i]) < 6, `type ${kind}: fell to ${p.feet()} from ${l.y[i]}`);
  }
});

test('walls stop a running player and a jump comes back down', async () => {
  const city = map.cities[0];
  const iz = Math.floor(city.at[1] / 250);
  // The first lot with a tall building facing its west street.
  let ix = Math.floor(city.at[0] / 250) - 1;
  let b = find(ix, iz).boxes!;
  let wall = 0;
  for (let n = 0; n < 6 && !wall; n++) {
    b = find(++ix, iz).boxes!;
    for (let i = 0; i < b.length && !wall; i += 6) if (b[i + 4] - b[i + 1] > 6 && b[i + 1] < city.level + 1 && b[i] < 20 && b[i + 5] - b[i + 2] > 20) wall = i + 1;
  }
  assert.ok(wall);
  const w = wall - 1;
  const face = ix * 250 + b[w];
  const p = await start(face - 3, city.level + 3, iz * 250 + (b[w + 2] + b[w + 5]) / 2 + 1);
  const floor = p.feet();
  let top = 0;
  p.run(0.1, { ...STILL, jump: true });
  p.run(1.5, STILL, () => { top = Math.max(top, p.feet() - floor); });
  assert.ok(top > 0.7 && top < 1.5, `jumped ${top}`);
  assert.ok(Math.abs(p.feet() - floor) < 0.05);
  let furthest = -Infinity;
  p.run(4, { x: 1, z: 0, run: true, jump: false }, () => { furthest = Math.max(furthest, p.at.x); });
  assert.ok(furthest < face - 0.25 && furthest > face - 1, `reached ${furthest - face} m from the wall`);
});

test('a running player crosses blocks and origin shifts smoothly, even at the edge of the map', async () => {
  // Along a straight city street, far from the centre.
  const city = map.cities.find((c) => c.id === 'castrane')!;
  const z = Math.round(city.at[1] / 125) * 125 + 2;
  const p = await start(Math.round(city.at[0] / 125) * 125 - 900, city.level + 3, z);
  p.run(1, { x: 1, z: 0, run: true, jump: false });
  let shifts = 0;
  let [lastX, worstStep, worstY] = [p.at.x, 0, 0];
  const y = p.at.y;
  p.origin.onShift(() => shifts++);
  const from = p.at.x;
  p.run(100, { x: 1, z: 0, run: true, jump: false }, () => {
    worstStep = Math.max(worstStep, Math.abs(p.at.x - lastX - 8 * TICK));
    worstY = Math.max(worstY, Math.abs(p.at.y - y));
    lastX = p.at.x;
  });
  assert.ok(p.at.x - from > 780, `ran ${p.at.x - from}`);
  assert.ok(shifts >= 1);
  assert.ok(worstStep < 0.02 && worstY < 0.1, `step ${worstStep} height ${worstY}`);
});

test('crates land, stack up and stay put through an origin shift', async () => {
  const city = map.cities[1];
  const [x, z] = [Math.round(city.at[0] / 125) * 125, Math.round(city.at[1] / 125) * 125];
  const p = await start(x, city.level + 3, z);
  for (let i = 0; i < 4; i++) p.physics.throwCrate({ x: x + 4, y: city.level + 2 + i * 1.5, z }, { x: 0, y: 0, z: 0 });
  p.physics.throwCrate({ x: x + 2, y: city.level + 60, z: z + 3 }, { x: 0, y: -50, z: 0 });
  p.run(6);
  const heights = p.physics.crates.map((c) => c.now.y - city.level);
  assert.ok(heights.every((h) => h > 0.45 && h < 4), heights.join());
  assert.ok(heights[3] > 3.4, `stack ${heights}`);
  const before = p.physics.crates.map((c) => ({ ...c.now }));
  p.origin.x += 250;
  p.origin.follow(p.origin.x + 5_000, p.origin.z); // forces a move
  p.origin.follow(p.at.x, p.at.z);
  p.run(2);
  p.physics.crates.forEach((c, i) => assert.ok(Math.hypot(c.now.x - before[i].x, c.now.y - before[i].y, c.now.z - before[i].z) < 0.02, `crate ${i} moved`));
});

test('player and crates float in the sea', async () => {
  const p = await start(-249_000, 5, 0);
  p.physics.throwCrate({ x: p.at.x + 3, y: 4, z: 0 }, { x: 0, y: 0, z: 0 });
  p.run(25);
  assert.ok(p.at.y > 0 && p.at.y < 1, `eyes at ${p.at.y}`);
  assert.ok(Math.abs(p.physics.crates[0].now.y) < 0.6, `crate at ${p.physics.crates[0].now.y}`);
});
