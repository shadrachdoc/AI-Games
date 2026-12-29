import assert from 'node:assert/strict';
import { test } from 'node:test';
import { CARS } from '../src/cars/models.ts';
import { clatterSound, crashSound, ENGINES, engineLoop, Gearbox, hissLoop } from '../src/sound/synth.ts';

const RATE = 24_000;
const rms = (a: Float32Array) => Math.sqrt(a.reduce((s, v) => s + v * v, 0) / a.length);
const sound = (a: Float32Array, name: string) => {
  assert.ok(a.every((v) => Number.isFinite(v) && Math.abs(v) <= 1), `${name} is out of range`);
  assert.ok(rms(a) > 0.02, `${name} is silent`);
};
/** Strength of one frequency. */
function tone(a: Float32Array, hz: number): number {
  let [c, s] = [0, 0];
  for (let i = 0; i < a.length; i++) {
    c += a[i] * Math.cos((6.28318530718 * hz * i) / RATE);
    s += a[i] * Math.sin((6.28318530718 * hz * i) / RATE);
  }
  return Math.hypot(c, s) / a.length;
}
/** Middle of the spectrum, roughly: how often the wave crosses zero. */
const bright = (a: Float32Array) => a.reduce((n, v, i) => n + Number(i > 0 && v > 0 !== a[i - 1] > 0), 0) / a.length;

test('engines sound at the pace their cylinders fire, louder in tone on the gas, and loop without a click', () => {
  assert.equal(ENGINES.length, CARS.length);
  ENGINES.forEach((kind, i) => {
    for (const share of [0.14, 0.62, 0.95]) {
      const rpm = kind.red * share;
      const [on, off] = [1, 0.1].map((load) => engineLoop(kind, rpm, load, RATE));
      for (const [a, name] of [[on, 'on'], [off, 'off']] as const) {
        sound(a, `${CARS[i].name} ${name} the gas`);
        const step = Math.max(...a.subarray(1, 4_000).map((v, k) => Math.abs(v - a[k])));
        assert.ok(Math.abs(a[0] - a[a.length - 1]) <= step * 1.5, `${CARS[i].name}: click at the seam`);
      }
      const fires = (rpm / 120) * kind.cylinders;
      if (kind.uneven < 0.3) assert.ok(tone(on, fires) > 4 * tone(on, fires * 0.9137), `${CARS[i].name}: no note at ${fires} Hz`);
      if (share > 0.5) assert.ok(bright(on) > bright(off), `${CARS[i].name}: not brighter on the gas`);
    }
  });
});

test('crashes start at once, die away, and are bigger the harder', () => {
  const sizes = [0.12, 0.45, 1].map((size) => crashSound(size, RATE, 3));
  for (const a of sizes) {
    sound(a, 'crash');
    const at = (from: number, to: number) => rms(a.subarray(Math.floor(a.length * from), Math.floor(a.length * to)));
    assert.ok(at(0, 0.2) > 2 * at(0.7, 1), 'it does not die away');
    assert.ok(Math.max(...a.subarray(0, RATE * 0.03).map(Math.abs)) > 0.3, 'it starts late');
    assert.ok(Math.abs(a.at(-1)!) < 0.01);
  }
  assert.ok(sizes[0].length < sizes[1].length && sizes[1].length < sizes[2].length);
  assert.notDeepEqual(crashSound(0.45, RATE, 1).subarray(0, 50), crashSound(0.45, RATE, 2).subarray(0, 50));
  sound(clatterSound(RATE, 1), 'clatter');
  sound(hissLoop(1, [[900, 1, 18]], 0.5, RATE, 1), 'tyres');
});

test('the gearbox changes up through all gears and back, within the engine\'s range', () => {
  ENGINES.forEach((kind, i) => {
    const [box, { top, pull }] = [new Gearbox(), CARS[i]];
    let speed = 0;
    let changes = 0;
    const seen = new Set<number>();
    for (let t = 0; t < 60; t += 1 / 60) {
      const before = box.gear;
      speed += (pull * (1 - (speed / top) ** 2)) / 60;
      box.update(1 / 60, kind, top, speed, 1);
      changes += Number(before !== box.gear);
      seen.add(box.gear);
      assert.ok(box.rpm > kind.idle * 0.8 && box.rpm < kind.red * 1.05, `${box.rpm} at ${speed}`);
    }
    assert.equal(seen.size, 6, CARS[i].name);
    assert.equal(changes, 5, `${CARS[i].name} hunts between gears`);
    let popped = false;
    for (; speed > 0; speed -= 0.15) {
      box.update(1 / 60, kind, top, speed, 0);
      popped ||= box.popping;
    }
    for (let t = 0; t < 1; t += 1 / 60) box.update(1 / 60, kind, top, 0, 0);
    assert.ok(popped && box.gear === 1 && Math.abs(box.rpm - kind.idle) < 60);
  });
});
