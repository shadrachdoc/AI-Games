import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import RAPIER from '@dimforge/rapier3d-compat';
import { CARS, CHOICES, TANKER } from '../src/cars/models.ts';
import { type Loose, type Parked, StreetCars } from '../src/cars/StreetCars.ts';
import { BLOCK_SEGMENTS } from '../src/config.ts';
import { FloatingOrigin } from '../src/engine/FloatingOrigin.ts';
import type { WorldMap } from '../src/map/types.ts';
import type { Drive } from '../src/physics/Car.ts';
import { Physics, TICK } from '../src/physics/Physics.ts';
import { Network } from '../src/traffic/network.ts';
import { Traffic } from '../src/traffic/Traffic.ts';
import { buildTile, buildTileIndex, type TileData } from '../src/world/buildTile.ts';
import { linesNear } from '../src/world/lines.ts';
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
const IDLE: Drive = { throttle: 0, steer: 0, handbrake: false };
const STILL = { x: 0, z: 0, run: false, jump: false };

async function start(at: { x: number; y: number; z: number }) {
  const origin = new FloatingOrigin();
  origin.follow(at.x, at.z);
  const physics = await Physics.create(origin, index);
  let s = 9;
  const traffic = new Traffic(network, () => ((s = (s * 16_807) % 2_147_483_647) - 1) / 2_147_483_646);
  traffic.on = false;
  const street = new StreetCars(physics, traffic, find);
  physics.afterTick.push(() => street.afterTick());
  const run = (seconds: number, drive: Drive = IDLE, each?: () => void) => {
    for (let t = 0; t < seconds; t += TICK) {
      const me = physics.car?.now ?? at;
      if (traffic.on) traffic.update(TICK, { x: me.x, y: 0, z: me.z, dx: 0, dz: 0 }, street.obstacles());
      physics.update(TICK * 1.0001, me, find, STILL, drive);
      origin.follow(me.x, me.z);
      each?.();
    }
  };
  return { physics, origin, traffic, street, run };
}
/** A parked car with this many metres of free kerb lane beside and behind it. */
const someParked = (street: StreetCars): Parked => [...street.parked(cx, cz, 400)].find((p) => Math.abs(p.x - cx) < 300 && Math.abs(p.z - cz) < 300)!;

test('parked cars face the way traffic goes, stand at the kerb and keep apart', async () => {
  const { street } = await start({ x: cx, y: 30, z: cz });
  const all = [...street.parked(cx, cz, 600)];
  assert.ok(all.length > 150, `${all.length} parked cars`);
  assert.equal(new Set(all.map((p) => p.model)).size, CHOICES, 'not every model is parked somewhere');
  for (const key of ['model', 'paint'] as const) assert.ok(new Set(all.map((p) => p[key])).size >= 4);
  const near = (v: number) => v - Math.round(v / 125) * 125;
  for (const p of all) {
    // Offset from the street's middle, to the right of the direction it faces.
    const right = Math.abs(p.tx) > 0.5 ? near(p.z) * p.tx : near(p.x) * -p.tz;
    assert.ok(Math.abs(right - 7.7) < 0.01, `${p.key}: ${right}`);
    for (const l of linesNear(p.x, p.z, false)) assert.ok(l.line.kind === 'c2' || l.dist > l.line.half, `${p.key} stands on ${l.line.id}`);
  }
  for (let i = 0; i < all.length; i++) for (let k = i + 1; k < all.length; k++) {
    assert.ok(Math.hypot(all[i].x - all[k].x, all[i].z - all[k].z) > 5.2, `${all[i].key} and ${all[k].key}`);
  }
});

test('every model can be driven off, and its reversing light comes on exactly when it reverses', async () => {
  for (const [model, spec] of CARS.slice(0, TANKER).entries()) {
    // On an open road, well away from the city.
    const line = network.near(cx, cz, 3_000).find((e) => e.track.main && e.track.length > 60)!;
    const at = line.track.pose(line.at);
    const { physics, run } = await start(at);
    physics.getIn({ x: at.x, y: at.y, z: at.z, heading: Math.atan2(at.tx, at.tz) }, { model, paint: 0 });
    const car = physics.car!;
    run(1.5);
    const up = 1 - 2 * (car.turnNow.x ** 2 + car.turnNow.z ** 2);
    const height = car.now.y - at.y - car.ride;
    assert.ok(up > 0.995 && Math.abs(height) < 0.16, `${spec.name}: up ${up}, ${height} m off its ride height`);
    assert.ok(!car.reversing, `${spec.name}: lit when parked`);
    run(1.2, { ...IDLE, throttle: 1 });
    assert.ok(car.speed > 3 && !car.reversing, `${spec.name}: ${car.speed} m/s`);
    let early = false;
    run(3, { ...IDLE, throttle: -1 }, () => { if (car.reversing && car.speed > 0.75) early = true; });
    assert.ok(!early && car.reversing && car.speed < -1, `${spec.name}: ${car.speed} m/s, light ${car.reversing}`);
    run(1.5, { ...IDLE, throttle: 1 });
    assert.ok(!car.reversing, `${spec.name}: still lit going forward`);
    physics.world.free();
  }
});

test('a parked car can be taken; it leaves its place and the old car stays behind', async () => {
  const s = await start({ x: cx, y: 30, z: cz });
  const p = someParked(s.street);
  const other = CARS.findIndex((_, i) => i !== p.model);
  s.physics.getIn({ x: p.x + p.tz * 5, y: p.y, z: p.z - p.tx * 5, heading: Math.atan2(p.tx, p.tz) }, { model: other, paint: 1 });
  s.run(1.5);
  const old = s.physics.car!;
  const found = s.street.nearest({ x: p.x, y: p.y + 1.6, z: p.z });
  assert.equal(found?.car, p);
  const { spot, ...kind } = s.street.take(p);
  s.street.leave(old);
  s.physics.getIn(spot, kind);
  s.run(1.5);
  const car = s.physics.car!;
  assert.ok(car.model === p.model && car.paint === p.paint && Math.hypot(car.now.x - p.x, car.now.z - p.z) < 0.3);
  assert.ok(![...s.street.parked(cx, cz, 600)].some((q) => q.key === p.key), 'it is still parked there too');
  assert.equal(s.street.loose.length, 1);
  const left: Loose = s.street.loose[0];
  assert.ok(left.model === other && Math.abs(left.now.y - p.y) < 0.25 && Math.hypot(left.now.x - old.now.x, left.now.z - old.now.z) < 0.5, JSON.stringify(left.now));
});

test('a parked car stands firm when touched and is knocked away when rammed', async () => {
  const s = await start({ x: cx, y: 30, z: cz });
  const p = someParked(s.street);
  // Broadside from the middle of the street.
  const side = { x: p.tz, z: -p.tx };
  s.physics.getIn({ x: p.x + side.x * 7, y: p.y, z: p.z + side.z * 7, heading: Math.atan2(-side.x, -side.z) }, { model: 0, paint: 0 });
  s.run(1.5);
  assert.equal(s.street.loose.length, 0);
  const car = s.physics.car!;
  car.body.setLinvel({ x: -side.x * 14, y: 0, z: -side.z * 14 }, true);
  let through = 0;
  s.run(3, IDLE, () => { through = Math.max(through, (car.now.x - p.x) * -side.x + (car.now.z - p.z) * -side.z); });
  assert.ok(s.street.loose.some((l) => l.model === p.model), 'it did not break free');
  const hit = s.street.loose.find((l) => l.model === p.model)!;
  const moved = Math.hypot(hit.now.x - p.x, hit.now.z - p.z);
  assert.ok(moved > 0.4 && moved < 25 && Math.abs(hit.now.y - p.y) < 1.5, `moved ${moved} m, height ${hit.now.y - p.y}`);
  assert.ok(Math.abs(car.speed) < 3, `${car.speed} m/s after the crash`);
});

test('traffic is solid near the player, waits behind the car, and survives the origin moving', async () => {
  const line = network.near(cx, cz, 300).find((e) => e.track.main && e.track.length > 60)!;
  const at = line.track.pose(line.at);
  const s = await start(at);
  s.physics.getIn({ x: at.x, y: at.y, z: at.z, heading: Math.atan2(at.tx, at.tz) }, { model: 0, paint: 0 });
  s.traffic.on = true;
  s.run(40, { ...IDLE, handbrake: true });
  const car = s.physics.car!;
  assert.ok(s.traffic.cars.length > 20, `${s.traffic.cars.length} cars`);
  assert.ok(Math.hypot(car.now.x - at.x, car.now.z - at.z) < 0.6 && s.street.loose.length === 0, `pushed ${Math.hypot(car.now.x - at.x, car.now.z - at.z)} m, ${s.street.loose.length} wrecks`);
  for (const c of s.traffic.cars) assert.ok(Math.hypot(c.x - car.now.x, c.z - car.now.z) > 2.2, 'drove into the player');
});

test('every parked and passing car stands on the surface that is drawn beneath it', async () => {
  const fork = map.junctions.find((j) => j.kind === 'interchange')!.at;
  const ring = map.junctions.find((j) => j.kind === 'roundabout')!.at;
  for (const [name, [x, z]] of Object.entries({ city: [cx, cz], fork, ring })) {
    const s = await start({ x, y: 0, z });
    s.traffic.on = true;
    for (let t = 0; t < 10; t += TICK) s.traffic.update(TICK, { x, y: 0, z, dx: 0, dz: 0 }, []);
    for (let i = 0; i < 12; i++) s.physics.update(TICK, { x, y: 0, z }, find, STILL, IDLE);
    let n = 0;
    const cars = [...s.traffic.cars.map((c) => ({ ...c, id: c.track.id })), ...[...s.street.parked(x, z, 200)].map((c) => ({ ...c, id: c.key, slope: 0 }))];
    // The cars' own bodies would be in the way.
    const ground = (px: number, py: number, pz: number) => {
      const hit = s.physics.world.castRay(new RAPIER.Ray(s.physics.local({ x: px, y: py + 1.2, z: pz }), { x: 0, y: -1, z: 0 }), 6, true, undefined, undefined, undefined, undefined, (c) => (c.parent()?.numColliders() ?? 0) !== 3);
      return hit && py + 1.2 - hit.timeOfImpact;
    };
    let worst = 0;
    let who = '';
    for (const c of cars) {
      if (!s.physics.solidAt(c.x, c.z)) continue;
      for (const along of [CARS[c.model].hubs[0][2], CARS[c.model].hubs[2][2]]) {
        const y = c.y + along * c.slope;
        const g = ground(c.x + c.tx * along, y, c.z + c.tz * along);
        if (g === null) continue;
        n++;
        if (Math.abs(y - g) > Math.abs(worst)) [worst, who] = [y - g, `${c.id} at ${along}`];
      }
    }
    console.log(`  ${name}: ${n} axles, furthest off the ground ${(worst * 100).toFixed(1)} cm (${who})`);
    assert.ok(n > 8 && Math.abs(worst) < 0.09, `${name}: ${n} axles, ${worst} m at ${who}`);
  }
});

test('the car taken is the one whose side is nearest, and none from further away', async () => {
  const s = await start({ x: cx, y: 30, z: cz });
  const all = [...s.street.parked(cx, cz, 250)];
  const side = (p: Parked, x: number, z: number) => Math.hypot(
    Math.max(0, Math.abs((x - p.x) * p.tx + (z - p.z) * p.tz) - CARS[p.model].max[2]), Math.max(0, Math.abs((x - p.x) * p.tz - (z - p.z) * p.tx) - CARS[p.model].max[0]));
  let far = 0;
  for (let i = 0; i < 300; i++) {
    const p = all[i % all.length];
    const [x, z] = [p.x + Math.sin(i * 2.4) * (i % 12), p.z + Math.cos(i * 2.4) * (i % 12)];
    const best = all.reduce((a, b) => (side(b, x, z) < side(a, x, z) ? b : a));
    const found = s.street.nearest({ x, y: best.y + 1.6, z });
    if (!found) far++;
    // Bumpers are not quite as far out as each other in front and at the back.
    if (found) assert.ok(side(found.car as Parked, x, z) < side(best, x, z) + 0.35, `${side(found.car as Parked, x, z)} instead of ${side(best, x, z)}`);
    else assert.ok(side(best, x, z) > 6.6, `nothing found ${side(best, x, z)} m away`);
  }
  assert.ok(far > 0 || all.length > 0);
});
