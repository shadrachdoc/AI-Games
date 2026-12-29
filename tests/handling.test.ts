import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import RAPIER from '@dimforge/rapier3d-compat';
import { CARS, TANKER } from '../src/cars/models.ts';
import { BLOCK_SEGMENTS } from '../src/config.ts';
import { FloatingOrigin } from '../src/engine/FloatingOrigin.ts';
import type { WorldMap } from '../src/map/types.ts';
import { type Drive, STOPS } from '../src/physics/Car.ts';
import { Physics, TICK } from '../src/physics/Physics.ts';
import { buildTile, buildTileIndex, type TileData } from '../src/world/buildTile.ts';
import { surfaceAt } from '../src/world/terrain.ts';
import { landPlan } from '../src/world/plan.ts';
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
const STILL = { x: 0, z: 0, run: false, jump: false };
const drive = (throttle: number, steer = 0, handbrake = false): Drive => ({ throttle, steer, handbrake });

/** Kept to the end: the physics engine does not like to be cleaned up while another copy runs. */
const worlds: Physics[] = [];

/** A car on a huge level plate high above the land, going `speed`. */
async function track(model: number, speed = 0) {
  // Any place on land will do.
  const [x, z] = [-112_763, 56_629];
  const origin = new FloatingOrigin();
  origin.follow(x, z);
  const physics = await Physics.create(origin, index);
  worlds.push(physics);
  const y = surfaceAt(x, z) + 300;
  physics.world.createCollider(RAPIER.ColliderDesc.cuboid(4_000, 1, 4_000).setTranslation(x - origin.x, y - 1, z - origin.z));
  physics.getIn({ x, y, z, heading: 0 }, { model, paint: 0 });
  const car = physics.car!;
  const run = (seconds: number, d: Drive | (() => Drive), each?: (t: number) => boolean | void) => {
    for (let t = TICK; t <= seconds; t += TICK) {
      physics.update(TICK * 1.0001, car.now, find, STILL, typeof d === 'function' ? d() : d);
      if (each?.(t)) return t;
    }
    return Infinity;
  };
  run(1.2, drive(0));
  if (speed) car.body.setLinvel({ x: 0, y: 0, z: speed }, true);
  // Setting the speed is no crash.
  if (speed) (car as unknown as { feeler: { forget(): void } }).feeler.forget();
  if (speed) run(0.1, drive(0.3));
  const up = () => 1 - 2 * (car.turnNow.x ** 2 + car.turnNow.z ** 2);
  return { car, run, up, turning: () => car.body.angvel().y };
}

const figures = await Promise.all(CARS.slice(0, TANKER).map(async (spec, model) => {
  const line = await track(model);
  const hundred = line.run(15, drive(1), () => line.car.speed > 27.78);
  const wander = Math.abs(line.car.heading);
  const brake = await track(model, 31.3);
  const [from, z0] = [brake.car.speed, brake.car.now.z];
  brake.run(12, drive(-1), () => brake.car.speed < 0.4);
  const braking = from ** 2 / 2 / (brake.car.now.z - z0);
  // A sudden full turn at 60 and at 100 km/h, holding the speed.
  const turns = [];
  for (const speed of [8, 16.7, 27.8]) {
    const c = await track(model, speed);
    let [quick, most, n, lean, wide] = [Infinity, 0, 0, 1, 0];
    c.run(3, () => drive(c.car.speed < speed ? 0.6 : 0, 1), (t) => {
      const hold = c.turning() * Math.hypot(c.car.body.linvel().x, c.car.body.linvel().z);
      if (t > 1.5) most += (hold - most) / ++n;
      if (quick === Infinity && hold > spec.handling.grip * 9.81 * 0.7) quick = t;
      lean = Math.min(lean, c.up());
      wide = Math.max(wide, Math.abs(c.car.drifting));
    });
    turns.push({ speed, quick, most: most / 9.81, lean, wide, round: c.turning() });
  }
  // A flick with the handbrake, then on the power with the wheel still turned, then straight again.
  const d = await track(model, 22);
  let [drift, held] = [0, 0];
  d.run(0.6, drive(0, 1, true));
  d.run(2, drive(1, 1), () => {
    drift = Math.max(drift, Math.abs(d.car.drifting));
    if (Math.abs(d.car.drifting) > 0.2) held += TICK;
  });
  const kept = d.car.speed;
  const caught = d.run(4, drive(0.4), () => Math.abs(d.car.drifting) < 0.06 && Math.abs(d.turning()) < 0.15);
  // Full power in a full turn, as anyone at a keyboard does.
  const p = await track(model, 14);
  let slip = 0;
  p.run(3, drive(1, 1), () => { slip = Math.max(slip, Math.abs(p.car.drifting)); });
  const after = p.run(4, drive(1), () => Math.abs(p.car.drifting) < 0.06 && Math.abs(p.turning()) < 0.15);
  return { slip, after, name: spec.name, spec, hundred, wander, braking, turns, drift, held, kept, caught };
}));

if (process.env.SHOW) {
  for (const f of figures) {
    console.log(`${f.name}: 0-100 ${f.hundred.toFixed(1)} s, brakes ${f.braking.toFixed(1)}, wander ${f.wander.toFixed(3)} | ${f.turns.map((t) => `${(t.speed * 3.6).toFixed(0)} km/h: ${t.most.toFixed(2)} g after ${t.quick.toFixed(2)} s, slips ${t.wide.toFixed(2)}, up ${t.lean.toFixed(2)}`).join('; ')} | drift ${f.drift.toFixed(2)} rad for ${f.held.toFixed(1)} s, ${f.kept.toFixed(0)} m/s left, straight after ${f.caught.toFixed(1)} s | full power: slips ${f.slip.toFixed(2)}, straight after ${f.after.toFixed(1)} s`);
  }
}

test('every car pulls away and brakes like the real one', () => {
  // BMW, Ferrari, Pontiac, Dodge, Bugatti: seconds from 0 to 100 km/h.
  const real = [4.2, 2.8, 6.2, 6.2, 2.5, 7];
  figures.forEach((f, i) => {
    assert.ok(Math.abs(f.hundred - real[i]) < 0.18 * real[i] + 0.2, `${f.name}: ${f.hundred} s`);
    assert.ok(Math.abs(f.braking / (f.spec.handling.brakes * STOPS) - 1) < 0.15, `${f.name} brakes at ${f.braking}`);
    assert.ok(f.wander < 0.02, `${f.name} pulls to a side: ${f.wander}`);
  });
});

test('every car turns in at once and holds as firmly as its tyres allow, without spinning or tipping', () => {
  for (const f of figures) {
    for (const t of f.turns) {
      const at = `${f.name} at ${t.speed} m/s`;
      if (t.speed > 10) assert.ok(t.quick < 0.45, `${at}: ${t.quick} s to turn in`);
      if (t.speed > 10) assert.ok(t.most > f.spec.handling.grip * 0.95 && t.most < f.spec.handling.grip * 1.5, `${at}: ${t.most} g`);
      assert.ok(t.wide < 0.35 && t.lean > 0.93, `${at}: slips ${t.wide}, up ${t.lean}`);
      assert.ok(t.round > 0, `${at} turns the wrong way`);
    }
  }
  const hold = figures.map((f) => f.turns[2].most);
  assert.ok(hold[1] > hold[4] && hold[4] > hold[0] && hold[0] > hold[3] * 1.2, hold.join());
});

test('the handbrake starts a drift that power keeps going, and letting go of the wheel ends it', () => {
  for (const f of figures) {
    assert.ok(f.drift > 0.3 && f.drift < 1.25, `${f.name} drifts at ${f.drift} rad`);
    assert.ok(f.held > 0.8 && f.kept > 5, `${f.name}: drifted ${f.held} s, ${f.kept} m/s left`);
    assert.ok(f.slip < 1.1 && f.after < 2.5, `${f.name} on full power: slips ${f.slip}, straight after ${f.after} s`);
    assert.ok(f.caught < 2.5, `${f.name}: straight after ${f.caught} s`);
  }
});

test('letting go of the wheel stops the turn, a tap turns gently, and the car stops where it is told to', async () => {
  for (const model of CARS.slice(0, TANKER).keys()) {
    const { name } = CARS[model];
    const c = await track(model, 20);
    c.run(1, drive(0.3, 1));
    const from = c.car.heading;
    c.run(1.5, drive(0.3));
    const on = Math.abs(c.car.heading - from);
    assert.ok(on < 0.28, `${name} turns ${on} rad further after the wheel is let go`);
    const t = await track(model, 20);
    t.run(0.12, drive(0.3, 1));
    t.run(1, drive(0.3));
    const little = Math.abs(t.car.heading);
    assert.ok(little < 0.12, `${name}: a tap turns it by ${little} rad`);
    // Brakes held down after it has come to rest: it stands there for a moment before it goes backwards.
    const b = await track(model, 14);
    b.run(5, drive(-1), () => b.car.speed < 0.3);
    const z = b.car.now.z;
    b.run(0.4, drive(-1));
    assert.ok(Math.abs(b.car.now.z - z) < 0.15, `${name} moved on by ${b.car.now.z - z} m`);
    b.run(1.5, drive(-1));
    assert.ok(b.car.speed < -1, `${name} does not reverse`);
    // Pedals let go: it slows down by itself.
    const r = await track(model, 14);
    r.run(3, drive(0));
    assert.ok(r.car.speed < 9.5, `${name} rolls on at ${r.car.speed}`);
    // Handbrake straight on is a brake.
    const h = await track(model, 20);
    const z0 = h.car.now.z;
    h.run(8, drive(0, 0, true), () => h.car.speed < 0.5);
    if (process.env.SHOW) console.log(`${name}: ${on.toFixed(2)} rad further, tap ${little.toFixed(2)}, handbrake from 72 km/h stops in ${(h.car.now.z - z0).toFixed(0)} m`);
    assert.ok(h.car.now.z - z0 < 45 && Math.abs(h.car.heading) < 0.1, `${name}: ${h.car.now.z - z0} m with the handbrake`);
    assert.ok([c, t, b, r, h].every(({ car }) => !car.damage.any), `${name} was damaged by driving`);
  }
});

test('handbrake and wheel give a steady drift at any speed, for as long as they are held', async () => {
  for (const model of CARS.slice(0, TANKER).keys()) {
    const { name } = CARS[model];
    for (const speed of [12, 20, 32]) {
      for (const throttle of [0, 1]) {
        // Too slow to go on sliding without the engine.
        if (speed === 12 && !throttle) continue;
        const c = await track(model, speed);
        let [least, most, smoke] = [9, 0, 0];
        c.run(1.8, drive(throttle, 1, true), (t) => {
          if (t < 0.8 || c.car.speed < 7) return;
          least = Math.min(least, -c.car.drifting);
          most = Math.max(most, -c.car.drifting);
          smoke = Math.max(smoke, c.car.scrub[2]);
        });
        const speedLeft = Math.hypot(c.car.body.linvel().x, c.car.body.linvel().z);
        if (process.env.SHOW) console.log(`${name} ${speed} m/s, gas ${throttle}: ${least.toFixed(2)} to ${most.toFixed(2)} rad, ${speedLeft.toFixed(0)} m/s left`);
        assert.ok(least > 0.25 && most < 0.95 && smoke > 0.6, `${name} at ${speed}, gas ${throttle}: ${least} to ${most}`);
        assert.ok(speedLeft > (throttle ? speed * 0.45 : speed - 11), `${name} loses its speed: ${speedLeft}`);
        const straight = c.run(3, drive(0.4), () => Math.abs(c.car.drifting) < 0.08 && Math.abs(c.turning()) < 0.15);
        assert.ok(straight < 1.8, `${name}: straight after ${straight} s`);
      }
    }
  }
});

test('the tanker truck pulls away slowly, needs room to stop and swings its tank round behind it', async () => {
  const t = await track(TANKER);
  const [tank, fold] = [t.car.trailer!, () => Math.atan2(Math.sin(tank.heading - t.car.heading), Math.cos(tank.heading - t.car.heading))];
  const gap = () => Math.hypot(tank.now.x - (t.car.now.x - Math.sin(t.car.heading) * 2.75), tank.now.z - (t.car.now.z - Math.cos(t.car.heading) * 2.75));
  t.run(1, drive(0));
  assert.ok(Math.abs(t.car.now.z) < 1e9 && gap() < 0.15 && t.up() > 0.999, `stands badly: ${gap()}, ${t.up()}`);
  const fifty = t.run(40, drive(1), () => t.car.speed > 13.9);
  const eighty = fifty + t.run(60, drive(1), () => t.car.speed > 22.2);
  const z = t.car.now.z;
  t.run(12, drive(-1), () => t.car.speed < 0.4);
  const stop = t.car.now.z - z;
  const c = await track(TANKER);
  c.run(9, drive(1));
  const back = c.car.trailer!;
  let [most, low, away] = [0, 1, 0];
  c.run(7, () => drive(c.car.speed < 8 ? 1 : 0, 1), () => {
    most = Math.max(most, Math.abs(Math.atan2(Math.sin(back.heading - c.car.heading), Math.cos(back.heading - c.car.heading))));
    const q = back.turnNow;
    low = Math.min(low, 1 - 2 * (q.x ** 2 + q.z ** 2), c.up());
    away = Math.max(away, Math.abs(back.now.y - (c.car.now.y - c.car.ride)));
  });
  if (process.env.SHOW) console.log(`truck: 0-50 ${fifty.toFixed(1)} s, 0-80 ${eighty.toFixed(1)} s, stops from 80 in ${stop.toFixed(0)} m, folds to ${most.toFixed(2)} rad, up ${low.toFixed(3)}, coupling off by ${away.toFixed(2)} m; turned ${c.car.heading.toFixed(2)}, ${c.car.speed.toFixed(1)} m/s`);
  assert.ok(fifty > 6 && fifty < 16 && eighty < 45, `${fifty} s, ${eighty} s`);
  assert.ok(stop > 35 && stop < 75, `stops in ${stop} m`);
  assert.ok(Math.abs(fold()) < 0.12, `folded while braking: ${fold()}`);
  assert.ok(most > 0.3 && most < 1.3 && low > 0.97 && away < 0.4, `folds to ${most}, up ${low}, ${away}`);
  // Hard to one side at speed: it may slide, but must not fly.
  const f = await track(TANKER, 0);
  f.run(25, drive(1));
  f.run(4, drive(0, 1));
  assert.ok(f.up() > 0.8 && Math.abs(f.car.now.y - t.car.now.y) < 1, `after a hard turn: up ${f.up()}`);
  // Backwards.
  f.run(12, drive(-1), () => f.car.speed < -2);
  assert.ok(f.car.speed < -1.9, 'does not reverse');
});
