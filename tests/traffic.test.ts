import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { CARS, CHOICES, colours, pickCar } from '../src/cars/models.ts';
import type { WorldMap } from '../src/map/types.ts';
import { axisOf, lightAt, Network, type Track } from '../src/traffic/network.ts';
import { Traffic, type TrafficCar } from '../src/traffic/Traffic.ts';
import { linesNear, pads } from '../src/world/lines.ts';
import { RIG } from '../src/traffic/rig.ts';
import { landPlan } from '../src/world/plan.ts';
import { surfaceAt } from '../src/world/terrain.ts';
import { useWorld } from '../src/world/world.ts';

const map: WorldMap = JSON.parse(readFileSync('map/map.json', 'utf8'));
useWorld(landPlan(map, new Uint8Array(readFileSync('map/elevation.bin')).buffer));
const network = new Network(map);
const TICK = 1 / 60;

function dice(seed: number) {
  let s = seed;
  return () => ((s = (s * 16_807) % 2_147_483_647) - 1) / 2_147_483_646;
}
const city = map.cities[0].at;
const fork = map.junctions.find((j) => j.kind === 'motorway-junction')!.at;
const open = map.junctions.find((j) => j.kind === 'interchange' && !map.cities.some((c) => Math.hypot(c.at[0] - j.at[0], c.at[1] - j.at[1]) < c.radius + 8_000))!.at;
const ring = map.junctions.find((j) => j.kind === 'roundabout')!.at;
const lights = pads.find((p) => p.kind === 'signals' && Math.hypot(p.x - city[0], p.z - city[1]) < 5_000 && p.arms.length === 4)!;

/** Every track that can be reached from around a point. */
function reachable(x: number, z: number, reach: number): Track[] {
  const seen = new Set<Track>();
  const queue = network.near(x, z, reach).map((e) => e.track);
  while (queue.length) {
    const t = queue.pop()!;
    if (seen.has(t)) continue;
    const p = t.pose(0);
    if (Math.hypot(p.x - x, p.z - z) > reach * 3 && !network.near(x, z, reach).some((e) => e.track === t)) continue;
    seen.add(t);
    for (const e of t.onward()) queue.push(e.track);
    for (const e of t.exits) queue.push(e.to);
  }
  return [...seen];
}

test('lanes, junctions and slip roads join up without gaps or kinks', () => {
  let crossings = 0;
  let slips = 0;
  for (const [name, [x, z]] of Object.entries({ city, fork, open, ring, lights: [lights.x, lights.z] })) {
    const tracks = reachable(x, z, 500);
    assert.ok(tracks.length > 6, `${name}: ${tracks.length} tracks`);
    for (const t of tracks) {
      const ways = [...t.onward().map((e) => ({ at: t.length, to: e.track, on: e.at })), ...t.exits.map((e) => ({ at: e.s, to: e.to, on: 0 }))];
      for (const w of ways) {
        const [a, b] = [t.pose(w.at), w.to.pose(w.on)];
        const gap = Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);
        assert.ok(gap < 0.75 && a.tx * b.tx + a.tz * b.tz > 0.97, `${name}: ${t.id} to ${w.to.id}: gap ${gap.toFixed(2)}, bend ${(a.tx * b.tx + a.tz * b.tz).toFixed(2)}`);
      }
      if (t.crossing) crossings++;
      if (t.id.includes('/slip') || /\/[abc]-[abc]/.test(t.id)) slips++;
    }
  }
  assert.ok(crossings > 100 && slips >= 8, `${crossings} crossings, ${slips} slip roads`);
});

test('every lane keeps to the right, on top of its road', () => {
  for (const [x, z] of [city, fork, ring]) {
    for (const { track, at } of network.near(x, z, 400)) {
      const p = track.pose(at);
      const planned = linesNear(p.x, p.z, false).filter((l) => l.line.id === track.id.split(':')[0]);
      if (planned.length) {
        const { line, i, t, y, dist } = planned[0];
        const cx = line.x[i] + (line.x[i + 1] - line.x[i]) * t;
        const cz = line.z[i] + (line.z[i + 1] - line.z[i]) * t;
        assert.ok((p.x - cx) * -p.tz + (p.z - cz) * p.tx > 1, `${track.id} is on the wrong side`);
        assert.ok(dist < line.half && Math.abs(p.y - y) < 0.4, `${track.id}: ${dist} m out, ${p.y - y} m high`);
      } else if (track.id.includes('/')) {
        assert.ok(p.y - surfaceAt(p.x, p.z) > -0.5, `${track.id} runs underground`);
      }
    }
  }
});

interface Part { x: number; y: number; z: number; tx: number; tz: number; half: number }
/** A car's outline; a tanker truck has one for each half. */
const parts = (c: TrafficCar): Part[] => {
  if (!c.rig) return [{ x: c.x, y: c.y, z: c.z, tx: c.tx, tz: c.tz, half: (CARS[c.model].max[2] - CARS[c.model].min[2]) / 2 }];
  const mid = (RIG.front - RIG.back) / 2;
  const { x, y, z, tx, tz } = c.rig;
  return [{ x: c.x, y: c.y, z: c.z, tx: c.tx, tz: c.tz, half: 3.4 }, { x: x + tx * mid, y, z: z + tz * mid, tx, tz, half: (RIG.front + RIG.back) / 2 }];
};
const overlap = (a: TrafficCar, b: TrafficCar) => Math.max(...parts(a).flatMap((p) => parts(b).map((q) => overlapOf(p, q))));
function overlapOf(a: Part, b: Part): number {
  if (Math.abs(a.y - b.y) > 2.5) return -1;
  // How deep two car outlines run into each other, along the best separating direction.
  const [dx, dz] = [b.x - a.x, b.z - a.z];
  let least = Infinity;
  for (const c of [a, b]) {
    for (const [nx, nz] of [[c.tx, c.tz], [-c.tz, c.tx]]) {
      const size = (q: Part) => q.half * Math.abs(q.tx * nx + q.tz * nz) + 0.85 * Math.abs(-q.tz * nx + q.tx * nz);
      least = Math.min(least, size(a) + size(b) - Math.abs(dx * nx + dz * nz));
    }
  }
  return least;
}

for (const [name, at] of Object.entries({ 'the city centre': city, 'a crossing with lights': [lights.x, lights.z], 'a motorway fork': fork, 'an interchange': open, 'a roundabout': ring })) {
  test(`traffic flows without crashing at ${name}`, () => {
    const traffic = new Traffic(network, dice(77));
    const viewer = { x: at[0], y: 0, z: at[1], dx: 0, dz: 0 };
    let worst = 0;
    let who = '';
    let sum = 0;
    let n = 0;
    let fast = 0;
    let ran = 0;
    let jump = 0;
    let bent = 0;
    const rigs = new Set<TrafficCar>();
    const from = new Map<TrafficCar, { x: number; z: number; track: Track }>();
    for (let t = 0; t < 100; t += TICK) {
      traffic.update(TICK, viewer, []);
      for (const c of traffic.cars) {
        const was = from.get(c);
        if (c.rig) {
          rigs.add(c);
          bent = Math.max(bent, Math.acos(Math.min(1, c.rig.tx * c.tx + c.rig.tz * c.tz)));
        }
        if (was) jump = Math.max(jump, Math.hypot(c.x - was.x, c.z - was.z) - c.v * TICK * 1.6);
        if (was && was.track !== c.track && c.track.crossing?.node.kind === 'signals' && c.track.crossing.node.arms.length > 2) {
          const light = lightAt(c.track.crossing.node, traffic.time - 2.5);
          if (lightAt(c.track.crossing.node, traffic.time) !== axisOf(c.track.pose(0)) && light !== axisOf(c.track.pose(0))) ran++;
        }
        from.set(c, { x: c.x, z: c.z, track: c.track });
      }
      if (Math.round(t / TICK) % 12) continue;
      for (let i = 0; i < traffic.cars.length; i++) {
        const a = traffic.cars[i];
        sum += a.v;
        n++;
        fast = Math.max(fast, a.v / a.track.limit(a.s));
        for (let k = i + 1; k < traffic.cars.length; k++) {
          if (t < 4) continue; // the first cars may have been set down at awkward moments
          const d = overlap(a, traffic.cars[k]);
          if (d > worst) [worst, who] = [d, `${a.track.id} and ${traffic.cars[k].track.id} after ${t.toFixed(0)} s`];
        }
      }
    }
    const stuck = traffic.cars.filter((c) => c.still > 40).length;
    const all = `${traffic.cars.length} cars, ${rigs.size} tankers seen, trailers bent up to ${bent.toFixed(2)}, mean ${(sum / n).toFixed(1)} m/s, fastest ${fast.toFixed(2)} of the limit, overlap ${worst.toFixed(2)} m (${who}), ${ran} ran a red light, ${stuck} stuck, jump ${jump.toFixed(2)}`;
    assert.ok(traffic.cars.length >= 4 && sum / n > 3 && fast < 1.35 && worst < 0.35 && !ran && stuck <= 1 && jump < 0.6 && bent < 1.4, all);
    console.log(`  ${name}: ${all}`);
  });
}

test('traffic stops behind the player and goes on afterwards', () => {
  const traffic = new Traffic(network, dice(5));
  const viewer = { x: lights.x, y: 0, z: lights.z + 125, dx: 0, dz: 0 };
  for (let t = 0; t < 5; t += TICK) traffic.update(TICK, viewer, []);
  const car = traffic.cars.find((c) => !c.track.crossing && c.v > 6 && c.leave - c.s > 45)!;
  assert.ok(car);
  const p = car.track.pose(car.s + 35);
  const player = { x: p.x, y: p.y, z: p.z, vx: 0, vz: 0, radius: 1 };
  let nearest = Infinity;
  for (let t = 0; t < 12; t += TICK) {
    traffic.update(TICK, viewer, [player]);
    nearest = Math.min(nearest, Math.hypot(car.x - p.x, car.z - p.z));
  }
  assert.ok(car.v < 0.3 && nearest > 3.2 && nearest < 9, `${car.v} m/s, ${nearest} m away`);
  for (let t = 0; t < 8; t += TICK) traffic.update(TICK, viewer, []);
  assert.ok(Math.hypot(car.x - p.x, car.z - p.z) > 8, 'did not drive on');
});

test('all models turn up, each in several colours', () => {
  const seen = new Set<string>();
  for (let i = 0; i < 2_000; i++) {
    const { model, paint } = pickCar(i / 2_000);
    assert.ok(CARS[model].paints[paint]);
    seen.add(`${model}/${paint}`);
  }
  assert.equal(seen.size, CARS.slice(0, CHOICES).reduce((n, _, model) => n + colours(model), 0));
});
