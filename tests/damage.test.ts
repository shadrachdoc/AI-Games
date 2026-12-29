import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import * as THREE from 'three';
import { Damage, DOOR_L, DOOR_R, FRONT, HOOD, REAR, TRUNK, WHEEL } from '../src/cars/damage.ts';
import { Debris } from '../src/cars/Debris.ts';
import { CARS, TANKER, VAN } from '../src/cars/models.ts';
import { innards, panelled, pieceOf } from '../src/cars/panels.ts';
import { StreetCars } from '../src/cars/StreetCars.ts';
import { vanShape } from '../src/cars/vanShape.ts';
import { BLOCK_SEGMENTS } from '../src/config.ts';
import { FloatingOrigin } from '../src/engine/FloatingOrigin.ts';
import type { WorldMap } from '../src/map/types.ts';
import type { Drive } from '../src/physics/Car.ts';
import type { Crash } from '../src/physics/crash.ts';
import { Physics, TICK } from '../src/physics/Physics.ts';
import { roadSpot } from '../src/physics/roadSpot.ts';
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

/** The light model of a car, read without a browser. */
function model(id: string, name: string): THREE.BufferGeometry {
  const d = readFileSync(`assets/cars/${id}/${id}-crowd.glb`);
  const n = d.readUInt32LE(12);
  const g = JSON.parse(d.subarray(20, 20 + n).toString());
  const start = d.byteOffset + 28 + n;
  const get = (i: number) => {
    const [a, size] = [g.accessors[i], { SCALAR: 1, VEC3: 3, VEC4: 4 }[g.accessors[i].type as 'VEC3']];
    const Kind = { 5121: Uint8Array, 5123: Uint16Array, 5126: Float32Array }[a.componentType as 5121];
    const from = start + g.bufferViews[a.bufferView].byteOffset;
    return new THREE.BufferAttribute(new Kind(d.buffer.slice(from, from + a.count * size * Kind.BYTES_PER_ELEMENT) as ArrayBuffer), size, a.normalized);
  };
  const p = g.meshes[g.nodes.find((q: { name: string }) => q.name === name).mesh].primitives[0];
  const out = new THREE.BufferGeometry();
  for (const [from, to] of [['POSITION', 'position'], ['NORMAL', 'normal'], ['COLOR_0', 'color'], ['_TAG', '_tag']]) out.setAttribute(to, get(p.attributes[from]));
  out.setIndex(get(p.indices));
  return out;
}

function area(g: THREE.BufferGeometry, wheels: boolean): number {
  const [p, tag] = [g.getAttribute('position'), g.getAttribute('_tag')];
  const [a, b, c] = [0, 1, 2].map(() => new THREE.Vector3());
  let sum = 0;
  for (let i = 0; i < g.index!.count; i += 3) {
    const v = [0, 1, 2].map((k) => g.index!.getX(i + k));
    if (tag.getW(v[0]) > 0 !== wheels) continue;
    [a, b, c].forEach((q, k) => q.fromBufferAttribute(p, v[k]));
    sum += b.sub(a).cross(c.sub(a)).length() / 2;
  }
  return sum;
}

test('every model has all its panels, and cutting it up loses nothing', () => {
  CARS.slice(0, TANKER).forEach((car, i) => {
    for (const [name, longest] of [['near', 0.2], ['middle', 0.4]] as const) {
      const whole = i === VAN ? vanShape(name === 'near') : model(car.id, name);
      const cut = panelled(whole, i, longest);
      for (const wheels of [false, true]) assert.ok(Math.abs(area(cut, wheels) / area(whole, wheels) - 1) < 1e-4, `${car.id} ${name}: area changed`);
      const count = cut.index!.count / 3;
      assert.ok(count < (name === 'near' ? 26_000 : 9_000), `${car.id} ${name}: ${count} triangles`);
      if (name !== 'near') continue;
      const sizes = [HOOD, FRONT, REAR, TRUNK, DOOR_L, DOOR_R, WHEEL, WHEEL + 3].map((part) => {
        const piece = pieceOf(cut, part);
        // A van has doors at the back and no boot lid.
        if (i === VAN && part === TRUNK) return new THREE.Vector3();
        assert.ok(piece, `${car.id} has no part ${part}`);
        return piece.box.getSize(new THREE.Vector3());
      });
      const [hood, front, rear, trunk, left, right, wheel] = sizes;
      const wide = car.max[0] * 2;
      assert.ok(hood.x > wide * 0.6 && hood.z > 0.6, `${car.id}: bonnet ${hood.toArray()}`);
      for (const b of [front, rear]) assert.ok(b.x > wide * 0.75 && b.y > 0.15, `${car.id}: bumper ${b.toArray()}`);
      if (i !== VAN) assert.ok(trunk.x > wide * 0.5 && trunk.z > 0.3, `${car.id}: boot ${trunk.toArray()}`);
      for (const d of [left, right]) assert.ok(d.z > 1 && d.y > 0.5 && d.x < 0.75, `${car.id}: door ${d.toArray()}`);
      assert.ok(Math.abs(wheel.y - wheel.z) < 0.05);
      console.log(`  ${car.name}: ${whole.index!.count / 3} -> ${count} triangles`);
    }
    // What is behind the panels stays inside the car.
    const box = new THREE.Box3().setFromBufferAttribute(innards(i).getAttribute('position') as THREE.BufferAttribute);
    assert.ok(box.min.x > car.min[0] && box.max.x < car.max[0] && box.min.z > car.min[2] && box.max.z < car.max[2] && box.min.y > 0.1);
  });
});

test('the harder the blow, the more bends and breaks, and only where it was hit', () => {
  const hit = (force: number, wheels = true) => {
    const d = new Damage();
    return { d, off: d.hit(0, { x: 0.5, y: 0.5, z: 2.1 }, { x: 0, y: 0, z: -force }, wheels) };
  };
  const at = [0.8, 3, 6, 9, 22].map((f) => hit(f));
  at.slice(1).forEach(({ d }, i) => assert.ok(d.zones[0] > at[i].d.zones[0]));
  assert.ok(!at[0].d.any, 'a nudge leaves no mark');
  assert.deepEqual(at[1].off, []);
  assert.deepEqual(at[2].off, [FRONT]);
  assert.ok(at[4].off.includes(HOOD) && at[4].off.includes(FRONT) && at[4].off.includes(WHEEL), at[4].off.join());
  assert.ok(!hit(30, false).off.some((p) => p >= WHEEL), 'the car being driven keeps its wheels');
  for (const { d } of at) {
    assert.ok(d.zones[0] >= d.zones[1], 'hit on the left');
    assert.equal(Math.max(...d.zones.slice(2)), 0);
  }
  const side = new Damage();
  assert.deepEqual(side.hit(0, { x: -0.9, y: 0.5, z: 0 }, { x: 13, y: 0, z: 0 }, true), [DOOR_R]);
  assert.ok(side.zones[5] > 0.7 && side.zones[4] === 0 && side.zones[0] === 0);
  const flat = new Damage();
  flat.hit(0, { x: 0, y: 0.1, z: 0 }, { x: 0, y: 6, z: 0 }, true);
  assert.ok(Math.max(...flat.zones) < 0.05, 'landing on its floor');
  const scraped = new Damage();
  for (let i = 0; i < 500; i++) scraped.scrape(0, { x: 0.9, y: 0.5, z: 0 }, 20, 0.05);
  assert.ok(scraped.zones[4] > 0.15 && scraped.zones[4] <= 0.21 && scraped.lost === 0);
});

test('panels spring past where they end up, then stay', () => {
  const d = new Damage();
  d.hit(0, { x: 0, y: 0.5, z: 2.1 }, { x: 0, y: 0, z: -8 }, true);
  const seen: number[] = [];
  for (let i = 0; i < 90; i++) {
    d.step(TICK);
    seen.push(d.shown[0]);
  }
  assert.ok(seen[0] < d.zones[0] * 0.5 && Math.max(...seen) > d.zones[0] * 1.02 && Math.max(...seen) < d.zones[0] * 1.35);
  assert.equal(seen.at(-1), d.zones[0]);
});

async function game(on = roadSpot(cx + 40, 30, cz + 3)) {
  const origin = new FloatingOrigin();
  origin.follow(on.x, on.z);
  const physics = await Physics.create(origin, buildTileIndex(BLOCK_SEGMENTS));
  const traffic = new Traffic(network, () => 0.5);
  traffic.on = false;
  const street = new StreetCars(physics, traffic, find);
  physics.afterTick.push(() => street.afterTick());
  const debris = new Debris(physics, (car, part) => {
    const piece = pieceOf(shapes[car.model] ??= panelled(model(CARS[car.model].id, 'near'), car.model, 0.2), part);
    return piece && { mesh: new THREE.Object3D(), box: piece.box };
  });
  const crashes: Crash[] = [];
  physics.onCrash.push((c) => {
    debris.add(c);
    crashes.push({ ...c });
  });
  physics.getIn(on);
  const run = (seconds: number, drive = COAST) => { for (let t = 0; t < seconds; t += TICK) physics.update(TICK * 1.0001, physics.car!.now, find, STILL, drive); };
  run(1);
  return { physics, street, debris, crashes, run, on };
}
const shapes: THREE.BufferGeometry[] = [];

test('driving, cornering and braking hard leave no mark', async () => {
  const g = await game();
  for (const p of [...g.street.parked(g.on.x, g.on.z, 200)]) g.street.take(p);
  g.run(3, { throttle: 1, steer: 0, handbrake: false });
  g.run(0.5, { throttle: 0.5, steer: 0.4, handbrake: false });
  g.run(0.5, { throttle: 0.5, steer: -0.4, handbrake: false });
  g.run(3, { throttle: -1, steer: 0, handbrake: false });
  assert.equal(g.crashes.length, 0, JSON.stringify(g.crashes[0]));
  assert.ok(!g.physics.car!.damage.any);
});

test('driving into another car damages the front of the one and the back of the other, by speed', async () => {
  const result: number[][] = [];
  for (const speed of [6, 11, 26]) {
    const g = await game();
    const { car } = g.physics;
    const [sin, cos] = [Math.sin(g.on.heading), Math.cos(g.on.heading)];
    // A parked car put across the lane ahead, facing away.
    const parked = { key: 'x', model: 3, paint: 0, x: g.on.x + sin * 9, y: g.on.y, z: g.on.z + cos * 9, tx: sin, tz: cos };
    (g.street as unknown as { release(k: object, at: object, turn: object, v: object): void }).release(parked, parked, { x: 0, y: Math.sin(g.on.heading / 2), z: 0, w: Math.cos(g.on.heading / 2) }, { x: 0, y: 0, z: 0 });
    g.run(0.5);
    car!.body.setLinvel({ x: sin * speed, y: 0, z: cos * speed }, true);
    // That was no crash.
    (car as unknown as { feeler: { forget(): void } }).feeler.forget();
    g.run(2.5);
    const other = g.street.loose[0].damage;
    const [mine, theirs] = [car!.damage.zones, other.zones];
    result.push([mine[0] + mine[1], theirs[2] + theirs[3]]);
    console.log(`  ${speed * 3.6 | 0} km/h: front ${mine[0].toFixed(2)} ${mine[1].toFixed(2)}, the other's back ${theirs[2].toFixed(2)} ${theirs[3].toFixed(2)}, parts off ${g.debris.parts.length}, felt ${g.crashes.filter((c) => !c.rubbing).length} times`);
    assert.ok(Math.max(mine[2], mine[3], mine[6]) < 0.25, `${[...mine]}`);
    for (const d of g.debris.parts) {
      assert.ok(d.now.y > g.on.y - 0.4 && d.now.y < g.on.y + 2.5, `a part is at ${d.now.y - g.on.y} m`);
      assert.ok(Math.hypot(d.now.x - g.on.x, d.now.z - g.on.z) < 90);
    }
    if (speed === 26) assert.ok(g.debris.parts.length >= 2, 'nothing broke off');
    // Repaired when put back on the road.
    g.physics.getIn(g.on);
    assert.ok(!g.physics.car!.damage.any);
  }
  for (const k of [0, 1]) assert.ok(result[0][k] < result[1][k] && result[1][k] < result[2][k], JSON.stringify(result));
  assert.ok(result[0][0] < 0.45 && result[2][0] > 0.9);
});

test('damage goes along when a wreck is taken over', async () => {
  const g = await game();
  g.physics.car!.damage.hit(0, { x: 0, y: 0.5, z: 2 }, { x: 0, y: 0, z: -9 }, false);
  const before = [...g.physics.car!.damage.zones];
  g.street.leave(g.physics.car!);
  const { spot, ...kind } = g.street.take(g.street.loose[0]);
  g.physics.getIn(spot, kind);
  assert.deepEqual([...g.physics.car!.damage.zones], before);
});

test('rubbing along another car scratches the side that touched, and breaks nothing off', async () => {
  const g = await game();
  const { car } = g.physics;
  const [sin, cos] = [Math.sin(g.on.heading), Math.cos(g.on.heading)];
  // A car just ahead on the left (+x of the car), standing the same way; ours slides along it.
  const at = { x: g.on.x + sin * 5.5 + cos * 2.02, y: g.on.y, z: g.on.z + cos * 5.5 - sin * 2.02 };
  (g.street as unknown as { release(k: object, at: object, turn: object, v: object): void }).release({ model: 3, paint: 0 }, at, { x: 0, y: Math.sin(g.on.heading / 2), z: 0, w: Math.cos(g.on.heading / 2) }, { x: 0, y: 0, z: 0 });
  g.run(0.5);
  car!.body.setLinvel({ x: sin * 13, y: 0, z: cos * 13 }, true);
  (car as unknown as { feeler: { forget(): void } }).feeler.forget();
  let gap = 9;
  for (let i = 0; i < 30; i++) {
    g.run(0.05, { throttle: 0.3, steer: 0.3, handbrake: false });
    const [a, b] = [car!.now, g.street.loose[0].now];
    if (Math.hypot(b.x - a.x, b.z - a.z) < 4) gap = Math.min(gap, Math.abs((b.x - a.x) * cos - (b.z - a.z) * sin));
  }
  console.log(`  closest side by side ${gap.toFixed(2)} m`);
  const z = [...car!.damage.zones];
  console.log(`  zones ${z.map((v) => v.toFixed(2))}, rubbed ${g.crashes.filter((c) => c.rubbing).length} times, bumps ${g.crashes.filter((c) => !c.rubbing).map((c) => c.force.toFixed(1))}`);
  assert.ok(g.crashes.some((c) => c.rubbing), 'it was not felt as rubbing');
  assert.ok(z[4] > 0.02 && z[5] === 0 && Math.max(...z) < 0.4, `${z}`);
  assert.equal(car!.damage.lost, 0);
});

test('a door thrown open swings shut again, and quicker when braking', () => {
  const shutAfter = (motion: { ahead: number; left: number; speed: number }) => {
    const d = new Damage();
    d.hit(0, { x: 0.9, y: 0.6, z: 0 }, { x: -7, y: 0, z: 0 }, false);
    let [widest, t] = [0, 0];
    for (; t < 12; t += TICK) {
      d.step(TICK, motion);
      widest = Math.max(widest, d.doors[0]);
      if (t > 0.3 && d.doors[0] === 0 && d.slams) break;
    }
    assert.ok(widest > 0.3, `opens only ${widest} rad`);
    assert.ok(d.doors[0] === 0 && d.slams > 0, `still ${d.doors[0]} rad open after ${t} s`);
    return t;
  };
  const [still, braking] = [shutAfter({ ahead: 0, left: 0, speed: 0 }), shutAfter({ ahead: 9, left: 0, speed: 20 })];
  console.log(`  shut after ${still.toFixed(1)} s standing, ${braking.toFixed(1)} s with force`);
  assert.ok(still < 6 && braking <= still);
});

test('passing close by another car, without touching it, leaves no mark', async () => {
  const g = await game();
  const [sin, cos] = [Math.sin(g.on.heading), Math.cos(g.on.heading)];
  for (const p of [...g.street.parked(g.on.x, g.on.z, 200)]) g.street.take(p);
  // Its side 12 cm from the side of the one driving past.
  const aside = CARS[0].max[0] + CARS[3].max[0] + 0.12;
  const parked = { key: 'x', model: 3, paint: 0, x: g.on.x + sin * 14 + cos * aside, y: g.on.y, z: g.on.z + cos * 14 - sin * aside, tx: sin, tz: cos };
  (g.street as unknown as { release(k: object, at: object, turn: object, v: object): void }).release(parked, parked, { x: 0, y: Math.sin(g.on.heading / 2), z: 0, w: Math.cos(g.on.heading / 2) }, { x: 0, y: 0, z: 0 });
  g.run(0.5);
  const { car } = g.physics;
  car!.body.setLinvel({ x: sin * 14, y: 0, z: cos * 14 }, true);
  (car as unknown as { feeler: { forget(): void } }).feeler.forget();
  g.run(1.6);
  assert.ok((car!.now.x - g.on.x) * sin + (car!.now.z - g.on.z) * cos > 17, 'did not get past');
  assert.ok(!car!.damage.any && !g.street.loose[0].damage.any, `${[...car!.damage.zones]} / ${[...g.street.loose[0].damage.zones]}`);
});
