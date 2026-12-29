import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { isPolice, POLICE_CAR } from '../src/cars/models.ts';
import { StreetCars } from '../src/cars/StreetCars.ts';
import { BLOCK_SEGMENTS } from '../src/config.ts';
import { FloatingOrigin } from '../src/engine/FloatingOrigin.ts';
import type { WorldMap } from '../src/map/types.ts';
import type { Drive } from '../src/physics/Car.ts';
import { Physics, TICK } from '../src/physics/Physics.ts';
import { roadSpot } from '../src/physics/roadSpot.ts';
import { Police } from '../src/police/Police.ts';
import { Network } from '../src/traffic/network.ts';
import { Traffic } from '../src/traffic/Traffic.ts';
import { buildTile, buildTileIndex, type TileData } from '../src/world/buildTile.ts';
import { landPlan } from '../src/world/plan.ts';
import { useWorld } from '../src/world/world.ts';

const map: WorldMap = JSON.parse(readFileSync('map/map.json', 'utf8'));
useWorld(landPlan(map, new Uint8Array(readFileSync('map/elevation.bin')).buffer));
const network = new Network(map);
const cache = new Map<string, TileData>();
const find = (ix: number, iz: number) => {
  const key = `${ix}/${iz}`;
  if (!cache.has(key)) cache.set(key, buildTile(0, ix, iz));
  return cache.get(key)!;
};
const index = buildTileIndex(BLOCK_SEGMENTS);
const [cx, cz] = map.cities[0].at;
const STILL = { x: 0, z: 0, run: false, jump: false };
const IDLE: Drive = { throttle: 0, steer: 0, handbrake: false };
/** Finished games are kept: freeing their worlds at the wrong moment upsets the others. */
const kept: unknown[] = [];

async function game(seed: number) {
  const on = roadSpot(cx + 40, 30, cz + 3);
  const origin = new FloatingOrigin();
  origin.follow(on.x, on.z);
  const physics = await Physics.create(origin, index);
  let s = seed;
  const random = () => ((s = (s * 16_807) % 2_147_483_647) - 1) / 2_147_483_646;
  const traffic = new Traffic(network, random);
  const street = new StreetCars(physics, traffic, find);
  physics.afterTick.push(() => street.afterTick());
  const police = new Police(physics, traffic, street, network, random);
  let [busted, escaped] = [0, 0];
  police.onBusted.push(() => busted++);
  police.onEscaped.push(() => escaped++);
  physics.getIn(on);
  let time = 0;
  const run = (seconds: number, drive: Drive | (() => Drive) = IDLE, until?: () => boolean) => {
    for (let t = 0; t < seconds; t += TICK) {
      const car = physics.car!;
      const v = car.body.linvel();
      const [dx, dz] = [Math.sin(car.heading), Math.cos(car.heading)];
      traffic.update(TICK, { x: car.now.x, y: car.now.y, z: car.now.z, dx, dz }, street.obstacles());
      police.update(TICK, { x: car.now.x, y: car.now.y - car.ride, z: car.now.z, vx: v.x, vz: v.z, onFoot: false, dx, dz });
      physics.update(TICK * 1.0001, car.now, find, STILL, typeof drive === 'function' ? drive() : drive);
      origin.follow(car.now.x, car.now.z);
      time += TICK;
      if (until?.()) return t;
    }
    return seconds;
  };
  const g = { physics, traffic, street, police, run, count: () => ({ busted, escaped }), time: () => time };
  kept.push(g);
  return g;
}

test('a few patrols drive about in the city, and leave a careful driver alone', async () => {
  const g = await game(5);
  let [seen, most] = [0, 0];
  for (let t = 0; t < 60; t++) {
    g.run(1);
    const n = g.traffic.cars.filter((c) => !c.rig && isPolice(c)).length;
    most = Math.max(most, n);
    if (n) seen++;
  }
  console.log(`  patrols about ${seen} of 60 s, at most ${most}`);
  assert.ok(seen > 15 && most <= 3, `${seen} s, ${most}`);
  assert.ok(!g.police.wanted && g.police.units.length === 0);
});

test('after an accident they come, and arrest whoever stands still', async () => {
  for (const seed of [3, 8, 21, 34, 55]) {
    const g = await game(seed);
    g.run(6);
    g.police.report();
    assert.ok(g.police.wanted);
    const taken = g.run(60, { ...IDLE, handbrake: true }, () => g.count().busted > 0);
    console.log(`  seed ${seed}: arrested after ${taken.toFixed(1)} s by ${g.police.units.length}`);
    assert.ok(g.count().busted === 1 && taken > 2.5 && taken < 45, `${taken} s`);
    assert.ok(!g.physics.car!.damage.lost, 'they wrecked the car');
    g.run(2);
    assert.equal(g.count().busted, 1);
    g.police.reset();
    assert.ok(g.police.units.length === 0 && g.street.chasers.length === 0 && !g.police.wanted);
    g.police.report();
    assert.ok(!g.police.wanted, 'a moment of peace at the start');
  }
});

test('they keep up with a car that drives off through the streets', async () => {
  const g = await game(8);
  g.run(6);
  g.police.report();
  // Round the blocks: straight on along the street, then right at every second crossing.
  let near = 0;
  let n = 0;
  let [goal, turnAt] = [g.physics.car!.heading, 250];
  let gone = 0;
  const drive = (): Drive => {
    const { car } = g.physics;
    gone += Math.max(0, car!.speed) * TICK;
    if (gone > turnAt) {
      goal -= Math.PI / 2;
      turnAt += 250;
    }
    const off = Math.atan2(Math.sin(goal - car!.heading), Math.cos(goal - car!.heading));
    const want = Math.abs(off) > 0.15 ? 9 : 17;
    return { throttle: Math.max(-1, Math.min(1, (want - car!.speed) * 0.5)), steer: Math.max(-1, Math.min(1, off * 2.2)), handbrake: false };
  };
  for (let t = 0; t < 45 && !g.count().busted; t++) {
    g.run(1, drive);
    if (t < 15) continue;
    n++;
    const { now } = g.physics.car!;
    const d = Math.min(Infinity, ...g.police.units.map((u) => Math.hypot(u.car.now.x - now.x, u.car.now.z - now.z)));
    if (process.env.SHOW) console.log(t, g.physics.car!.speed.toFixed(1), g.police.units.map((u) => `${Math.hypot(u.car.now.x - now.x, u.car.now.z - now.z).toFixed(0)}m ${u.car.speed.toFixed(0)}m/s ${u.sees ? 'sees' : ''} lost ${u.lost.toFixed(1)}`).join(' | '));
    if (d < 45) near++;
  }
  console.log(`  within 45 m for ${near} of ${n} s`);
  assert.ok(g.count().busted || near > n * 0.5, `${near} of ${n}`);
});

test('far away from all of them the search ends', async () => {
  const g = await game(3);
  g.run(6);
  g.police.report();
  g.run(4);
  const far = roadSpot(cx + 3_000, 30, cz + 2_000);
  g.physics.getIn(far);
  // Nobody new knows where the player went, and no patrol happens to come past.
  Object.assign(g.police, { due: 1e9, traffic: { cars: [] } });
  g.run(40, { ...IDLE, handbrake: true }, () => g.count().escaped > 0);
  assert.ok(g.count().escaped === 1 && !g.police.wanted && g.count().busted === 0);
  g.run(1);
  assert.equal(g.police.units.length, 0);
});

test('a patrol car keeps its colours when it gives chase', async () => {
  const g = await game(5);
  g.run(60, IDLE, () => g.traffic.cars.some((c) => !c.rig && isPolice(c) && Math.hypot(c.x - g.physics.car!.now.x, c.z - g.physics.car!.now.z) < 90));
  g.police.report();
  g.run(12, { ...IDLE, handbrake: true }, () => g.police.units.length > 0);
  assert.ok(g.police.units.length > 0 && g.police.units.every((u) => isPolice(u.car)) && isPolice(POLICE_CAR));
});
