import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { StreetCars } from '../src/cars/StreetCars.ts';
import { leaning, Tankers } from '../src/cars/Tankers.ts';
import { axleShape, tractorShape, trailerShape } from '../src/cars/tankerShape.ts';
import { TANKER } from '../src/cars/models.ts';
import { BLOCK_SEGMENTS } from '../src/config.ts';
import { FloatingOrigin } from '../src/engine/FloatingOrigin.ts';
import type { WorldMap } from '../src/map/types.ts';
import type { Drive } from '../src/physics/Car.ts';
import { Physics, type Point, TICK } from '../src/physics/Physics.ts';
import { roadSpot } from '../src/physics/roadSpot.ts';
import { Network } from '../src/traffic/network.ts';
import { RIG } from '../src/traffic/rig.ts';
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

/** The player's car beside a tanker in the city, about to drive into the side of its trailer at `speed`. */
async function crash(speed: number, seconds = 4) {
  const origin = new FloatingOrigin();
  origin.follow(cx, cz);
  const physics = await Physics.create(origin, buildTileIndex(BLOCK_SEGMENTS));
  let s = 11;
  const traffic = new Traffic(network, () => ((s = (s * 16_807) % 2_147_483_647) - 1) / 2_147_483_646);
  const street = new StreetCars(physics, traffic, find);
  physics.afterTick.push(() => street.afterTick());
  const tankers = new Tankers(physics, traffic, street);
  const booms: Point[] = [];
  tankers.onBlast.push((at) => booms.push(at));
  for (let t = 0; t < 60 && !traffic.cars.some((c) => c.rig); t += TICK) traffic.update(TICK, { x: cx, y: 0, z: cz, dx: 0, dz: 0 }, []);
  const truck = traffic.cars.find((c) => c.rig)!;
  assert.ok(truck, 'no tanker came along');
  // Only the truck and two cars beside it matter here; it stands still.
  const rig = truck.rig!;
  for (const c of [...traffic.cars]) if (c !== truck) traffic.remove(c);
  truck.v = 0;
  const side = { x: -rig.tz, z: rig.tx };
  const mid = { x: rig.x - rig.tx * 5, y: rig.y, z: rig.z - rig.tz * 5 };
  const from = { x: mid.x + side.x * 6, y: mid.y, z: mid.z + side.z * 6, heading: Math.atan2(-side.x, -side.z) };
  origin.follow(from.x, from.z);
  physics.getIn(from);
  for (let i = 0; i < 60; i++) physics.update(TICK * 1.0001, physics.car!.now, find, STILL, COAST);
  assert.equal(booms.length, 0, 'went off by itself');
  physics.car!.body.setLinvel({ x: -side.x * speed, y: 0, z: -side.z * speed }, true);
  let high = 0;
  const before = physics.car!.now;
  for (let t = 0; t < seconds; t += TICK) {
    physics.update(TICK * 1.0001, physics.car!.now, find, STILL, COAST);
    high = Math.max(high, physics.car!.now.y - before.y);
  }
  return { physics, traffic, street, tankers, booms, truck, high, mid, before };
}

test('crashing into a tanker blows it up and throws everything about', async () => {
  const r = await crash(12);
  assert.equal(r.booms.length, 1);
  assert.ok(Math.hypot(r.booms[0].x - r.mid.x, r.booms[0].z - r.mid.z) < 3, 'the explosion is somewhere else');
  assert.ok(!r.traffic.cars.includes(r.truck));
  assert.equal(r.tankers.wrecks.length, 2);
  assert.ok(r.high > 2 && r.high < 25, `the player's car was thrown ${r.high} m up`);
  const end = r.physics.car!.now;
  const away = Math.hypot(end.x - r.mid.x, end.z - r.mid.z);
  for (const w of r.tankers.wrecks) assert.ok(w.now.y > r.mid.y - 1.6 && w.now.y < r.mid.y + 5 && Math.hypot(w.now.x - r.mid.x, w.now.z - r.mid.z) < 30, `wreck at ${JSON.stringify(w.now)}`);
  console.log(`  car thrown ${r.high.toFixed(1)} m up and ${away.toFixed(0)} m away; ${r.street.loose.length} other cars thrown about`);
  assert.ok(r.tankers.obstacles().length === 7);
});

test('a gentle touch does not set it off', async () => {
  const r = await crash(1.5, 3);
  assert.equal(r.booms.length, 0);
  assert.ok(r.traffic.cars.includes(r.truck));
});

test('one tanker sets off another close by, but not one far away', async () => {
  const r = await crash(1, 0.2);
  const rig = r.truck.rig!;
  const copy = (side: number) => {
    const move = <T extends Point>(p: T): T => ({ ...p, x: p.x - rig.tz * side, z: p.z + rig.tx * side });
    const car = { ...move(r.truck), rig: { ...move(rig), trail: rig.trail.map(move) }, clearing: [], route: [] };
    r.traffic.cars.push(car);
    return car;
  };
  const [near, far] = [copy(20), copy(90)];
  r.tankers.explode(r.truck);
  for (let i = 0; i < 90; i++) r.physics.update(TICK * 1.0001, r.physics.car!.now, find, STILL, COAST);
  assert.equal(r.booms.length, 2);
  assert.ok(!r.traffic.cars.includes(near) && r.traffic.cars.includes(far));
});

test('a rig leans with the road', () => {
  const q = leaning(0.6, 0.8, 0.1);
  const f = [2 * (q.x * q.z + q.w * q.y), 2 * (q.y * q.z - q.w * q.x), 1 - 2 * (q.x * q.x + q.y * q.y)];
  const long = Math.hypot(0.6, 0.8, 0.1);
  [0.6, 0.1, 0.8].forEach((v, i) => assert.ok(Math.abs(f[i] - v / long) < 1e-6, f.join()));
  assert.ok(RIG.nose > 3);
});

test('every face of the truck looks outwards and its skin has no holes', () => {
  for (const fine of [true, false]) {
    for (const [name, s] of Object.entries({ tractor: tractorShape(fine), trailer: trailerShape(fine), steer: axleShape(fine, false), twin: axleShape(fine, true) })) {
      const at = (list: number[], i: number) => [list[i * 3], list[i * 3 + 1], list[i * 3 + 2]];
      let wrong = 0;
      for (let i = 0; i < s.index.length; i += 3) {
        const [a, b, c] = [0, 1, 2].map((k) => at(s.pos, s.index[i + k]));
        const [u, v] = [b.map((q, k) => q - a[k]), c.map((q, k) => q - a[k])];
        const n = [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]];
        if (Math.hypot(...n) < 1e-9) continue;
        const m = at(s.nor, s.index[i]);
        if (n[0] * m[0] + n[1] * m[1] + n[2] * m[2] <= 0) wrong++;
      }
      assert.equal(wrong, 0, `${wrong} faces of the ${name} are inside out`);
      assert.ok(s.pos.every(Number.isFinite) && s.index.length / 3 < 9_000, `${name}: ${s.index.length / 3} triangles`);
    }
    // From well outside, looking in at the cab, the first thing met must face the viewer.
    const s = tractorShape(fine);
    const p = (i: number) => [0, 1, 2].map((k) => s.pos[s.index[i] * 3 + k]);
    const looks: [string, number[], number[]][] = [
      ['left', [5, 1.7, 0.3], [-1, 0, 0]], ['right', [-5, 1.7, 0.3], [1, 0, 0]], ['roof', [0.4, 6, 0], [0, -1, 0]], ['back', [0.3, 2, -6], [0, 0, 1]], ['left mudguard', [1, 5, 2.3], [0, -1, 0]], ['right mudguard', [-1, 5, 2.3], [0, -1, 0]],
    ];
    for (const [side, from, dir] of looks) {
      let near = Infinity;
      let facing = 0;
      for (let i = 0; i < s.index.length; i += 3) {
        const [a, b, c] = [p(i), p(i + 1), p(i + 2)];
        const sub = (q: number[], w: number[]) => q.map((t, k) => t - w[k]);
        const cross = (q: number[], w: number[]) => [q[1] * w[2] - q[2] * w[1], q[2] * w[0] - q[0] * w[2], q[0] * w[1] - q[1] * w[0]];
        const dot = (q: number[], w: number[]) => q[0] * w[0] + q[1] * w[1] + q[2] * w[2];
        const [e1, e2] = [sub(b, a), sub(c, a)];
        const n = cross(e1, e2);
        const h = dot(n, dir);
        if (Math.abs(h) < 1e-9) continue;
        const t = dot(n, sub(a, from)) / h;
        const q = sub(from.map((f, k) => f + dir[k] * t), a);
        const v = dot(cross(q, e2), n) / dot(n, n);
        const w = dot(cross(e1, q), n) / dot(n, n);
        if (t > 0 && t < near && v >= 0 && w >= 0 && v + w <= 1) [near, facing] = [t, -h];
      }
      assert.ok(facing > 0, `the ${side} of the tractor is inside out`);
      if (side.endsWith('mudguard')) assert.ok(near < 4, `no ${side}: first met ${near} m down`);
    }
  }
});

/** The player at the wheel of a tanker truck on a street of the city. */
async function driving() {
  const on = roadSpot(cx + 40, 30, cz + 3);
  const origin = new FloatingOrigin();
  origin.follow(on.x, on.z);
  const physics = await Physics.create(origin, buildTileIndex(BLOCK_SEGMENTS));
  const traffic = new Traffic(network, () => 0.5);
  traffic.on = false;
  const street = new StreetCars(physics, traffic, find);
  physics.afterTick.push(() => street.afterTick());
  const tankers = new Tankers(physics, traffic, street);
  const seen = { own: 0, booms: 0 };
  tankers.onOwn.push(() => {
    seen.own++;
    physics.dropCar();
  });
  tankers.onExplode.push(() => seen.booms++);
  for (const p of [...street.parked(on.x, on.z, 200)]) street.take(p);
  physics.getIn(on, { model: TANKER, paint: 0 });
  const run = (seconds: number, drive = COAST) => { for (let t = 0; t < seconds; t += TICK) physics.update(TICK * 1.0001, physics.car?.now ?? { x: on.x, y: on.y, z: on.z }, find, STILL, drive); };
  run(1);
  const g = { on, physics, traffic, street, tankers, seen, run };
  worlds.push(g);
  return g;
}
const worlds: unknown[] = [];

test('a truck left behind stays where it is and can be taken again', async () => {
  const g = await driving();
  const { physics, tankers } = g;
  const before = { ...physics.car!.now };
  const tank = { ...physics.car!.trailer!.now };
  tankers.leave(physics.car!);
  physics.dropCar();
  g.run(2);
  const [stands] = tankers.standing;
  assert.ok(Math.hypot(stands.x - before.x, stands.z - before.z) < 0.3 && Math.hypot(stands.rig!.x - tank.x, stands.rig!.z - tank.z) < 0.4, 'it is somewhere else');
  // Beside the back of the tank, 2 m from its side; and 12 m off nothing is found.
  const back = { x: tank.x - stands.rig!.tx * 8, z: tank.z - stands.rig!.tz * 8 };
  const at = (d: number) => ({ x: back.x + stands.rig!.tz * d, y: g.on.y + 1.6, z: back.z - stands.rig!.tx * d });
  const found = tankers.nearest(at(1.25 + 2), 7);
  assert.ok(found?.car === stands && Math.abs(found.d - 2) < 0.4, `${found?.d}`);
  assert.equal(tankers.nearest(at(12), 7), null);
  tankers.forget(stands);
  assert.equal(tankers.standing.length, 0);
});

test('the player drives a truck through a light blow, but a hard one blows it up once and throws the driver out', async () => {
  for (const [speed, blows] of [[5, false], [24, true]] as const) {
    const g = await driving();
    const { car } = g.physics;
    const h = car!.heading;
    // Across the street into the houses.
    const across = h + 1.2;
    for (const b of [car!.body, car!.trailer!.body]) b.setLinvel({ x: Math.sin(across) * speed, y: 0, z: Math.cos(across) * speed }, true);
    (car as unknown as { feeler: { forget(): void } }).feeler.forget();
    g.run(4, speed > 10 ? { throttle: 1, steer: 1, handbrake: false } : COAST);
    assert.deepEqual(g.seen, blows ? { own: 1, booms: 1 } : { own: 0, booms: 0 }, `at ${speed} m/s`);
    assert.equal(g.physics.car === null, blows);
  }
});
