import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { type Flat, nextTurn, progress, Routes } from '../src/map/route.ts';
import type { WorldMap } from '../src/map/types.ts';
import { linesNear } from '../src/world/lines.ts';
import { landPlan } from '../src/world/plan.ts';
import { useWorld } from '../src/world/world.ts';

const map: WorldMap = JSON.parse(readFileSync('map/map.json', 'utf8'));
useWorld(landPlan(map, new Uint8Array(readFileSync('map/elevation.bin')).buffer));
const routes = new Routes(map);
const city = (i: number): Flat => map.junctions.find((j) => j.id === map.cities[i].junction)!.at;

test('a way leads from every city to every other, village and airport, along roads and without gaps', () => {
  const goals = [...map.cities.map((c, i) => ({ name: c.name, at: city(i) })), ...map.villages, ...map.airports];
  const took: number[] = [];
  // Most ways share the same roads: every point is looked at once.
  const seen = new Set<string>();
  map.cities.forEach((_, i) => {
    for (const goal of goals) {
      if (Math.hypot(goal.at[0] - city(i)[0], goal.at[1] - city(i)[1]) < 100) continue;
      const began = performance.now();
      const way = routes.find(city(i), goal.at, goal.name);
      took.push(performance.now() - began);
      assert.ok(way, `no way from ${map.cities[i].name} to ${goal.name}`);
      const direct = Math.hypot(goal.at[0] - city(i)[0], goal.at[1] - city(i)[1]);
      // The plan has a few villages behind the mountains that are only reached the long way round.
      assert.ok(way.length > direct * 0.8 && way.length < direct * 4.5 + 20_000, `${goal.name}: ${way.length} m for ${direct} m`);
      for (let k = 1; k < way.points.length; k++) assert.ok(way.s[k] - way.s[k - 1] < 700, `a gap of ${way.s[k] - way.s[k - 1]} m on the way to ${goal.name}`);
      for (const at of way.points.filter(([x, z]) => Math.round(x / 50 + z / 50) % 8 === 0 && !seen.has(`${x},${z}`) && seen.add(`${x},${z}`))) assert.ok(linesNear(...at, true).some((l) => l.dist < l.line.half + 30), `off the road at ${at}`);
    }
  });
  const usual = took.sort((a, b) => a - b)[took.length >> 1];
  console.log(`  a search usually takes ${usual.toFixed(0)} ms`);
  assert.ok(usual < 200);
});

test('progress and the next turn are told right', () => {
  // North, then east, then south: right, right.
  const points: Flat[] = [[0, 0], [0, -500], [400, -500], [400, 0]];
  const route = { points, s: [0, 500, 900, 1_400], length: 1_400, to: [400, 0] as Flat, name: 'x' };
  const first = nextTurn(route, 100)!;
  assert.ok(!first.left && Math.abs(first.in - 400) < 20, JSON.stringify(first));
  const back = nextTurn({ ...route, points: [...points].reverse(), s: [0, 500, 900, 1_400] }, 600)!;
  assert.ok(back.left && Math.abs(back.in - 300) < 20, JSON.stringify(back));
  assert.equal(nextTurn(route, 950), null);
  const p = progress(route, [200, -480]);
  assert.ok(Math.abs(p.s - 700) < 1 && Math.abs(p.off - 20) < 1);
});

test('the way from a side street follows the streets first', () => {
  const [x, z] = map.cities[0].at;
  const way = routes.find([x + 310, z + 440], city(1), 'far')!;
  assert.ok(way.length > 300_000);
  for (let k = 1; k < 4; k++) {
    const [a, b] = [way.points[k - 1], way.points[k]];
    assert.ok(way.s[k] - way.s[k - 1] > 700 || Math.min(Math.abs(a[0] - b[0]), Math.abs(a[1] - b[1])) < 60, `${a} to ${b}`);
  }
});
