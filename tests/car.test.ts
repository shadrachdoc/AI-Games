import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { BLOCK_SEGMENTS } from '../src/config.ts';
import { FloatingOrigin } from '../src/engine/FloatingOrigin.ts';
import type { WorldMap } from '../src/map/types.ts';
import type { Drive } from '../src/physics/Car.ts';
import { Physics, TICK } from '../src/physics/Physics.ts';
import { roadSpot, roadUnder, type Spot } from '../src/physics/roadSpot.ts';
import { buildTile, buildTileIndex, type TileData } from '../src/world/buildTile.ts';
import { along, BRIDGE, type Line, lines, TUNNEL, typesOf } from '../src/world/lines.ts';
import { landPlan } from '../src/world/plan.ts';
import { useWorld } from '../src/world/world.ts';

const map: WorldMap = JSON.parse(readFileSync('map/map.json', 'utf8'));
useWorld(landPlan(map, new Uint8Array(readFileSync('map/elevation.bin')).buffer));
const roads = new Map(map.roads.map((r) => [r.id, r]));

const cache = new Map<string, TileData>();
const find = (ix: number, iz: number) => {
  const key = `${ix}/${iz}`;
  if (!cache.has(key)) cache.set(key, buildTile(0, ix, iz));
  return cache.get(key)!;
};
const index = buildTileIndex(BLOCK_SEGMENTS);
const IDLE: Drive = { throttle: 0, steer: 0, handbrake: false };
const STILL = { x: 0, z: 0, run: false, jump: false };

async function start(spot: Spot) {
  const origin = new FloatingOrigin();
  origin.follow(spot.x, spot.z);
  const physics = await Physics.create(origin, index);
  physics.getIn(spot);
  const car = physics.car!;
  const run = (seconds: number, drive: Drive | (() => Drive) = IDLE, each?: (t: number) => void) => {
    for (let t = 0; t < seconds; t += TICK) {
      physics.update(TICK * 1.0001, car.now, find, STILL, typeof drive === 'function' ? drive() : drive);
      origin.follow(car.now.x, car.now.z);
      each?.(t);
    }
  };
  const up = () => 1 - 2 * (car.turnNow.x ** 2 + car.turnNow.z ** 2);
  run(1.5);
  return { physics, origin, car, run, up };
}

/** Steers for a point ahead in the lane, keeping to a speed. */
function follower(p: Awaited<ReturnType<typeof start>>, line: Line, from: number, off: number, speed: number) {
  let s = from;
  return {
    drive(): Drive {
      const { car } = p;
      let c = along(line, s);
      for (let k = 0; k < 4; k++) {
        s += (car.now.x - c.x) * c.tx + (car.now.z - c.z) * c.tz;
        c = along(line, s);
      }
      const a = along(line, s + 8 + Math.abs(car.speed) * 0.6);
      const want = Math.atan2(a.x - a.tz * off - car.now.x, a.z + a.tx * off - car.now.z);
      const turn = Math.atan2(Math.sin(want - car.heading), Math.cos(want - car.heading));
      return { throttle: Math.max(-1, Math.min(1, (speed - car.speed) * 0.4)), steer: Math.max(-1, Math.min(1, turn * (2 + car.speed * 0.2))), handbrake: false };
    },
    state() {
      const c = along(line, s);
      return { s, side: (p.car.now.x - c.x) * -c.tz + (p.car.now.z - c.z) * c.tx, height: p.car.now.y - c.y };
    },
  };
}

const flat = () => {
  const l = lines.find((q) => q.group === 'motorway' && q.s[q.s.length - 1] > 5_000 && [...q.y.slice(20, 120)].every((y, _, a) => Math.abs(y - a[0]) < 6) && [...typesOf(q).slice(20, 120)].every((t) => t === 0))!;
  assert.ok(l);
  return l;
};

test('a fetched car stands in the right-hand lane, facing the way traffic goes', () => {
  const l = flat();
  const c = along(l, 800);
  for (const side of [1, -1]) {
    const spot = roadSpot(c.x - c.tz * 12 * side, c.y, c.z + c.tx * 12 * side);
    const right = (spot.x - c.x) * -c.tz + (spot.z - c.z) * c.tx;
    assert.ok(right * side > 3 && right * side < l.half, `offset ${right}`);
    const facing = Math.sin(spot.heading) * c.tx + Math.cos(spot.heading) * c.tz;
    assert.ok(facing * side > 0.98);
    const under = roadUnder(roads, spot.x, spot.y, spot.z);
    assert.ok(under && under.kmh >= 80, JSON.stringify(under));
  }
});

test('it settles level on its wheels, and pulls away, steers and stops as a car should', async () => {
  const l = flat();
  const c = along(l, 800);
  const p = await start(roadSpot(c.x - c.tz * 8, c.y, c.z + c.tx * 8));
  assert.ok(p.up() > 0.995 && Math.abs(p.car.speed) < 0.1, `up ${p.up()} speed ${p.car.speed}`);
  const rest = { ...p.car.now };
  p.run(3);
  assert.ok(Math.hypot(p.car.now.x - rest.x, p.car.now.z - rest.z) < 0.1, 'rolled away');

  let hundred = 0;
  const follow = follower(p, l, 800, 5, 99);
  p.run(12, () => follow.drive(), (t) => { if (!hundred && p.car.speed > 27.8) hundred = t; });
  assert.ok(hundred > 3 && hundred < 9, `0-100 km/h in ${hundred} s`);
  const from = p.car.speed;
  const at = { ...p.car.now };
  let stopped = 0;
  p.run(10, { throttle: -1, steer: 0, handbrake: false }, (t) => { if (!stopped && p.car.speed < 0.3) { stopped = t; at.x -= p.car.now.x; at.z -= p.car.now.z; } });
  const rate = from ** 2 / 2 / Math.hypot(at.x, at.z);
  assert.ok(stopped && rate > 5 && rate < 14, `braked at ${rate} m/s2`);
  assert.ok(p.car.speed < -2 && p.car.speed > -13, `reverse ${p.car.speed}`);
});

test('full lock to the left turns it left, and hard cornering never rolls it over', async () => {
  const p = await start({ x: 30_010, y: 0, z: -20_010, heading: 0 });
  for (const [speed, steer] of [[8, 1], [16, -1], [28, 1], [40, -1]]) {
    const l = flat();
    const c = along(l, 800);
    p.physics.getIn(roadSpot(c.x - c.tz * 8, c.y, c.z + c.tx * 8));
    p.run(1);
    const follow = follower(p, l, 800, 5, speed);
    p.run(4 + speed / 4, () => follow.drive());
    const before = p.car.heading;
    let lowest = 1;
    let turned = 0; // the most it turned: at speed it soon meets the barrier, which straightens it
    p.run(1.2, { throttle: 0.3, steer, handbrake: false }, () => {
      lowest = Math.min(lowest, p.up());
      turned = Math.max(turned, Math.atan2(Math.sin(p.car.heading - before), Math.cos(p.car.heading - before)) * steer);
    });
    assert.ok(turned > 0.08, `turned ${turned} at ${speed} m/s`);
    assert.ok(lowest > 0.85, `leaned to ${lowest} at ${speed} m/s`);
  }
});

test('it can be driven along the M2 across bridges and tunnels without leaving the road', async () => {
  // The stretch with the most changes between open road, bridge and tunnel.
  let best: { l: Line; i: number; n: number } | null = null;
  const LEN = 110;
  for (const l of lines) {
    if (l.group !== 'motorway') continue;
    const type = typesOf(l);
    for (let i = 10; i + LEN + 20 < type.length; i += 10) {
      const part = type.slice(i, i + LEN);
      if (!part.includes(BRIDGE) || !part.includes(TUNNEL)) continue;
      let n = 0;
      for (let k = 1; k < LEN; k++) if (part[k] !== part[k - 1]) n++;
      if (!best || n > best.n) best = { l, i, n };
    }
  }
  assert.ok(best);
  const { l, i } = best;
  const c = along(l, l.s[i]);
  const off = 5.5;
  const p = await start({ x: c.x - c.tz * off, y: c.y, z: c.z + c.tx * off, heading: Math.atan2(c.tx, c.tz) });
  const follow = follower(p, l, l.s[i], off, 33);
  let [worstSide, low, high, worstUp, shifts, jolt] = [0, 9, -9, 1, 0, 0];
  let last = p.car.speed;
  p.origin.onShift(() => shifts++);
  p.run(70, () => follow.drive(), (t) => {
    const q = follow.state();
    worstSide = Math.max(worstSide, Math.abs(q.side - off));
    low = Math.min(low, q.height);
    high = Math.max(high, q.height);
    worstUp = Math.min(worstUp, p.up());
    if (t > 1) jolt = Math.max(jolt, last - p.car.speed);
    last = p.car.speed;
  });
  const gone = follow.state().s - l.s[i];
  const all = `${gone.toFixed(0)} m, side ${worstSide.toFixed(2)}, height ${low.toFixed(2)}..${high.toFixed(2)}, up ${worstUp.toFixed(3)}, jolt ${jolt.toFixed(2)}, ${shifts} shifts, ${best.n} changes`;
  assert.ok(gone > 1_900 && worstSide < 2 && low > 0.2 && high < 1.6 && worstUp > 0.95 && jolt < 0.6 && shifts > 1, all);
});

test('getting out puts the player on foot beside the car', async () => {
  const l = flat();
  const c = along(l, 800);
  const p = await start(roadSpot(c.x - c.tz * 8, c.y, c.z + c.tx * 8));
  const out = p.physics.getOut();
  p.physics.land(out.x, out.y, out.z);
  p.run(1);
  const eyes = p.physics.eyes()!;
  const d = Math.hypot(eyes.x - p.car.now.x, eyes.z - p.car.now.z);
  assert.ok(d > 1.3 && d < 2.5 && p.physics.grounded && Math.abs(eyes.y - 1.65 - c.y) < 0.4, `${d} ${eyes.y - c.y}`);
  assert.ok(!p.car.driven && Math.abs(p.car.speed) < 0.1);
});
