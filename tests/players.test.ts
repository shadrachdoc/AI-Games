import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { StreetCars } from '../src/cars/StreetCars.ts';
import { Tankers } from '../src/cars/Tankers.ts';
import { BLOCK_SEGMENTS } from '../src/config.ts';
import { FloatingOrigin } from '../src/engine/FloatingOrigin.ts';
import type { WorldMap } from '../src/map/types.ts';
import { PlayerCars } from '../src/net/PlayerCars.ts';
import { Players } from '../src/net/Players.ts';
import type { AtMessage, HalfPose } from '../src/net/protocol.ts';
import { spotNear } from '../src/net/spotNear.ts';
import type { Drive } from '../src/physics/Car.ts';
import { Physics, TICK } from '../src/physics/Physics.ts';
import { roadSpot, type Spot } from '../src/physics/roadSpot.ts';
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
const [cx, cz] = map.cities[0].at;
const STILL = { x: 0, z: 0, run: false, jump: false };
const COAST: Drive = { throttle: 0, steer: 0, handbrake: false };
const FRAME = TICK * 1000;

/** One player's whole game, without the pictures. */
async function game(spot: Spot, others: Players = new Players()) {
  const origin = new FloatingOrigin();
  origin.follow(spot.x, spot.z);
  const physics = await Physics.create(origin, buildTileIndex(BLOCK_SEGMENTS));
  const traffic = new Traffic(network, () => 0.5);
  traffic.on = false;
  const street = new StreetCars(physics, traffic, find);
  physics.afterTick.push(() => street.afterTick());
  const tankers = new Tankers(physics, traffic, street);
  const cars = new PlayerCars(physics, traffic, others);
  physics.getIn(spot);
  return {
    physics, traffic, street, tankers, cars, others,
    step(now: number, drive = COAST) {
      cars.begin(now);
      physics.update(TICK * 1.0001, physics.car!.now, find, STILL, drive);
    },
    say(now: number): AtMessage {
      const { now: p, turnNow: q, body, model, paint } = physics.car!;
      const v = body.linvel();
      return { t: 'at', at: now, mode: 'drive', p: [p.x, p.y, p.z], yaw: 0, car: { model, paint, p: [p.x, p.y, p.z], q: [q.x, q.y, q.z, q.w], v: [v.x, v.y, v.z], brake: false, reverse: false, steer: 0, harm: [0, 0, 0, 0, 0, 0, 0, 0] } };
    },
  };
}
const street = roadSpot(cx + 40, 30, cz + 3);
const ahead = (s: Spot, d: number): Spot => ({ ...s, x: s.x + Math.sin(s.heading) * d, z: s.z + Math.cos(s.heading) * d });

/** Two games side by side, telling each other 20 times a second with 40 ms in between. */
async function pair(a: Spot, b: Spot) {
  const [one, two] = [await game(a), await game(b)];
  one.others.add(1, 'Two');
  two.others.add(0, 'One');
  const post: { when: number; to: Players; id: number; m: AtMessage }[] = [];
  const bumps: { when: number; to: typeof one; id: number; v: [number, number] }[] = [];
  let now = 0;
  let frame = 0;
  one.cars.onBump.push((_, v) => bumps.push({ when: now + 40, to: two, id: 0, v }));
  two.cars.onBump.push((_, v) => bumps.push({ when: now + 40, to: one, id: 1, v }));
  const run = (seconds: number, drive: Drive = COAST, look = () => {}) => {
    for (const end = now + seconds * 1000; now < end; now += FRAME, frame++) {
      while (post.length && post[0].when <= now) {
        const { to, id, m, when } = post.shift()!;
        to.all.get(id)!.hear(m, when);
      }
      while (bumps.length && bumps[0].when <= now) {
        const b = bumps.shift()!;
        b.to.cars.bumped(b.id, b.v);
      }
      one.step(now, drive);
      two.step(now);
      if (frame % 3 === 0) post.push({ when: now + 40, to: two.others, id: 0, m: one.say(now) }, { when: now + 40, to: one.others, id: 1, m: two.say(now) });
      look();
    }
  };
  return { one, two, run };
}

test('driving into another player bumps both cars, and neither flies off', async () => {
  const { one, two, run } = await pair(street, ahead(street, 14));
  for (const g of [one, two]) for (const p of [...g.street.parked(street.x, street.z, 80)]) g.street.take(p);
  run(1.5);
  const [from, stood] = [one.physics.car!.now, two.physics.car!.now];
  const { heading } = street;
  one.physics.car!.body.setLinvel({ x: Math.sin(heading) * 12, y: 0, z: Math.cos(heading) * 12 }, true);
  let high = 0;
  let deepest = Infinity;
  run(3, COAST, () => {
    const [p, q] = [one.physics.car!.now, two.physics.car!.now];
    high = Math.max(high, p.y - from.y, q.y - stood.y);
    deepest = Math.min(deepest, (q.x - p.x) * Math.sin(heading) + (q.z - p.z) * Math.cos(heading));
  });
  const pushed = (two.physics.car!.now.x - stood.x) * Math.sin(heading) + (two.physics.car!.now.z - stood.z) * Math.cos(heading);
  console.log(`  the car in front was pushed ${pushed.toFixed(1)} m; never closer than ${deepest.toFixed(1)} m between middles; ${high.toFixed(2)} m off the road`);
  assert.ok(pushed > 0.3 && pushed < 40, `pushed ${pushed} m`);
  assert.ok(high < 1.2, `${high} m into the air`);
  assert.ok(deepest > 3, `the cars went ${deepest} m into each other`);
});

test('cars put into one another stay calm and become solid once apart', async () => {
  const { one, two, run } = await pair(street, street);
  let high = 0;
  run(2, COAST, () => { high = Math.max(high, one.physics.car!.now.y, two.physics.car!.now.y); });
  assert.ok(high < street.y + 1.5, 'thrown into the air');
  assert.ok(Math.hypot(one.physics.car!.now.x - street.x, one.physics.car!.now.z - street.z) < 1);
  two.physics.car!.place(ahead(street, 10));
  run(1);
  const hit = one.physics.reach({ ...one.physics.car!.now, y: street.y + 0.7 }, { x: Math.sin(street.heading), y: 0, z: Math.cos(street.heading) }, 20);
  assert.ok(hit > 5 && hit < 10, `the other car is not solid: ${hit}`);
});

test("traffic stops behind another player's car, and makes way when driven into", async () => {
  const g = await game({ ...street, x: street.x + 60 });
  const traffic = new Traffic(network, () => 0.4);
  for (let t = 0; t < 5 && traffic.cars.length < 2; t++) traffic.update(0.1, { x: cx, y: 0, z: cz, dx: 0, dz: 0 }, []);
  const [car] = traffic.cars;
  assert.ok(car);
  g.others.add(5, 'Other');
  const message = (x: number, y: number, z: number): AtMessage => ({ t: 'at', at: 0, mode: 'drive', p: [x, y, z], yaw: 0, car: { model: 0, paint: 0, p: [x, y, z], q: [0, 0, 0, 1], v: [0, 0, 0], brake: false, reverse: false, steer: 0, harm: [0, 0, 0, 0, 0, 0, 0, 0] } });
  g.others.all.get(5)!.hear(message(car.x, car.y + 0.6, car.z), 0);
  assert.equal(g.cars.obstacles(200).length, 3);
  // The same car in the traffic of this player's game, close enough to be looked after.
  const at = g.physics.car!.now;
  const here = { ...car, x: at.x + 20, y: street.y, z: at.z, track: { ...car.track, cars: [], crossing: null }, route: [], clearing: [], entered: null };
  g.traffic.cars.push(here);
  g.others.all.get(5)!.hear(message(here.x + 0.5, here.y + 0.6, here.z), 0);
  g.step(300);
  assert.equal(g.traffic.cars.length, 0);
});

test('a parked car lost by one player is lost for the other, and a tanker blows up for both', async () => {
  // Beside a row of parked cars.
  const probe = await game(street);
  const row = [...probe.street.parked(street.x, street.z, 250)][0];
  const spot = roadSpot(row.x, row.y, row.z);
  const [one, two] = [await game(spot), await game(spot)];
  const said: { key: string; hit: boolean }[] = [];
  one.street.onGone.push((key, hit) => said.push({ key, hit }));
  two.street.onGone.push(() => assert.fail('what was heard is not told again'));
  for (let i = 0; i < 40; i++) for (const g of [one, two]) g.step(i * FRAME);
  const near = [...one.street.parked(spot.x, spot.z, 90)].sort((a, b) => Math.hypot(a.x - spot.x, a.z - spot.z) - Math.hypot(b.x - spot.x, b.z - spot.z));
  assert.ok(near.length > 3, 'nothing parked here');
  one.street.take(near[0]);
  assert.deepEqual(said, [{ key: near[0].key, hit: false }]);
  two.street.lose(near[0].key, false);
  two.street.lose(near[1].key, true);
  two.street.lose('900/900/0', true);
  assert.equal(two.street.loose.length, 1);
  assert.ok(![...two.street.parked(spot.x, spot.z, 90)].some((p) => p.key === near[0].key || p.key === near[1].key));

  const front: HalfPose = { ...ahead(spot, 25), tx: Math.sin(spot.heading), tz: Math.cos(spot.heading), slope: 0 };
  const rig = { ...front, ...ahead(spot, 22) };
  let booms = 0;
  two.tankers.onBlast.push(() => booms++);
  two.tankers.onExplode.push(() => assert.fail('what was heard is not told again'));
  // From here on its own explosion throws further cars, which is news.
  two.street.onGone.length = 0;
  two.tankers.burst(front, rig);
  let high = 0;
  for (let i = 40; i < 200; i++) {
    two.step(i * FRAME);
    high = Math.max(high, two.physics.car!.now.y - spot.y);
  }
  assert.equal(booms, 1);
  assert.equal(two.tankers.wrecks.length, 2);
  assert.ok(high > 1.5, `the car here was thrown only ${high} m up`);
});

test('newcomers get a free place on the road near the others', () => {
  const taken = [{ x: street.x, z: street.z }];
  for (let i = 0; i < 15; i++) {
    const s = spotNear(street, taken);
    assert.ok(s, `no place for player ${i + 2}`);
    assert.ok(taken.every((t) => Math.hypot(s.x - t.x, s.z - t.z) > 9));
    assert.ok(Math.hypot(s.x - street.x, s.z - street.z) < 200);
    taken.push(s);
  }
});

test("another player's crash bends and breaks the car here too, once, and a repair makes it whole", async () => {
  const g = await game(street);
  for (let i = 0; i < 30; i++) g.step(i * FRAME);
  g.others.add(3, 'Other');
  const player = g.others.all.get(3)!;
  const told: number[][] = [];
  g.physics.onCrash.push((c) => { if (!c.mine) told.push(c.lost); });
  const tell = (now: number, harm: number[]) => {
    const m = g.say(now);
    m.car!.p[0] += 12;
    m.car!.harm = harm;
    player.hear(m, now);
    g.cars.harm(now + 400, 1 / 60);
  };
  tell(1_000, [10, 0, 0, 0, 0, 0, 0, 0]);
  assert.deepEqual(told, [], 'what was broken before is not news');
  tell(1_050, [60, 50, 0, 0, 0, 0, 0, 1 << 2]);
  tell(1_100, [60, 50, 0, 0, 0, 0, 0, 1 << 2]);
  assert.deepEqual(told, [[2]]);
  assert.ok(Math.abs(player.damage.zones[0] - 0.6) < 1e-6 && player.damage.shown[0] < 0.6);
  tell(1_150, [0, 0, 0, 0, 0, 0, 0, 0]);
  assert.ok(!player.damage.any && told.length === 1);
});
