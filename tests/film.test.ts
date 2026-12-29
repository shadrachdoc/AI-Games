import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Damage } from '../src/cars/damage.ts';
import { CARS } from '../src/cars/models.ts';
import { Cinema } from '../src/engine/Cinema.ts';
import { DriveLog, type OwnCar, STEP } from '../src/film/DriveLog.ts';
import { mp4, type Track } from '../src/film/mp4.ts';
import { RIDE_ABOVE } from '../src/physics/Car.ts';

interface Box { type: string; from: number; to: number }
const HOLDERS = new Set(['moov', 'trak', 'mdia', 'minf', 'stbl']);
function boxes(d: Buffer, from = 0, to = d.length): Box[] {
  const out: Box[] = [];
  while (from < to) {
    let [size, head] = [d.readUInt32BE(from), 8];
    const type = d.toString('latin1', from + 4, from + 8);
    if (size === 1) [size, head] = [Number(d.readBigUInt64BE(from + 8)), 16];
    assert.ok(size >= head && from + size <= to, `${type} is ${size} long`);
    out.push({ type, from: from + head, to: from + size });
    if (HOLDERS.has(type)) out.push(...boxes(d, from + head, from + size));
    from += size;
  }
  return out;
}
/** The samples of each track, found by the table of contents. */
function samples(d: Buffer) {
  const all = boxes(d);
  const of = (type: string) => all.filter((b) => b.type === type).map((b) => b.from);
  return of('stsz').map((size, t) => {
    const [stsc, co, stts, mdhd] = [of('stsc')[t], of('co64')[t], of('stts')[t], of('mdhd')[t]];
    const steps = Array.from({ length: d.readUInt32BE(stsc + 4) }, (_, i) => [d.readUInt32BE(stsc + 8 + i * 12), d.readUInt32BE(stsc + 12 + i * 12)]);
    const out: Buffer[] = [];
    for (let c = 1; c <= d.readUInt32BE(co + 4); c++) {
      let at = Number(d.readBigUInt64BE(co + 8 + (c - 1) * 8));
      const n = steps.findLast(([first]) => first <= c)![1];
      for (let k = 0; k < n; k++) {
        const length = d.readUInt32BE(size + 12 + out.length * 4);
        out.push(d.subarray(at, at + length));
        at += length;
      }
    }
    assert.equal(out.length, d.readUInt32BE(size + 8));
    let [count, time] = [0, 0];
    for (let i = 0; i < d.readUInt32BE(stts + 4); i++) {
      const [n, each] = [d.readUInt32BE(stts + 8 + i * 8), d.readUInt32BE(stts + 12 + i * 8)];
      count += n;
      time += n * each;
    }
    assert.equal(count, out.length);
    assert.equal(time, Number(d.readBigUInt64BE(mdhd + 24)), 'the length differs from its parts');
    return { list: out, seconds: time / d.readUInt32BE(mdhd + 20) };
  });
}
const track = (count: number, each: number, scale: number, picture: Track['picture'], size: (i: number) => number): Track => ({
  scale, each, picture, about: new Uint8Array([17, 144]),
  samples: Array.from({ length: count }, (_, i) => ({ data: new Uint8Array(size(i)).fill(i % 251), key: i % 60 === 0, at: i * each })),
});

test('a film file has its table of contents in front, and every picture and sound where the table says', async () => {
  for (const seconds of [2, 3_600]) {
    const tracks = [track(seconds * 30, 1_000, 30_000, { wide: 1920, high: 1080 }, (i) => 5 + (i % 7)), track(Math.ceil((seconds * 48_000) / 1_024), 1_024, 48_000, null, (i) => 3 + (i % 5))];
    const d = Buffer.from(await mp4(tracks).arrayBuffer());
    assert.deepEqual(boxes(d).filter((b) => ['ftyp', 'moov', 'mdat'].includes(b.type)).map((b) => b.type), ['ftyp', 'moov', 'mdat']);
    samples(d).forEach(({ list, seconds: long }, t) => {
      assert.ok(Math.abs(long - seconds) < 0.03, `${long} s`);
      assert.equal(list.length, tracks[t].samples.length);
      list.forEach((x, i) => assert.ok(x.equals(tracks[t].samples[i].data), `track ${t}, ${i}`));
    });
  }
});

/** Nothing in the way but the road. */
const open = (from: { y: number }, way: { y: number }, max: number) => (way.y < -0.99 ? Math.min(max, from.y - 9.4) : max);
const car = (more = {}) => ({ model: 0, ride: RIDE_ABOVE(CARS[0]), heading: 0, speed: 20, grounded: true, turn: { x: 0, y: 0, z: 0, w: 1 }, at: { x: 100, y: 10, z: 50 }, ...more });
const ahead = ({ yaw, pitch }: { yaw: number; pitch: number }) => ({ x: -Math.sin(yaw) * Math.cos(pitch), y: Math.sin(pitch), z: -Math.cos(yaw) * Math.cos(pitch) });

/** Drives for a while and notes which cameras are used, checking every picture. */
function drive(c: Cinema, parts: { seconds: number; speed: number; turn?: number }[]) {
  const takes: { kind: string | null; from: number; to: number; part: number; side: number }[] = [];
  const at = { x: 100, y: 10, z: 50 };
  let [heading, time] = [0, 0];
  parts.forEach(({ seconds, speed, turn = 0 }, part) => {
    for (let t = 0; t < seconds; t += 0.02, time += 0.02) {
      const dt = 0.02 * c.pace;
      heading += turn * dt;
      at.x += Math.sin(heading) * speed * dt;
      at.z += Math.cos(heading) * speed * dt;
      const s = c.shot(0.02, car({ speed, heading, at: { ...at }, turn: { x: 0, y: Math.sin(heading / 2), z: 0, w: Math.cos(heading / 2) } }))!;
      const to = { x: at.x - s.x, y: at.y - s.y, z: at.z - s.z };
      const d = ahead(s);
      const far = Math.hypot(to.x, to.y, to.z);
      assert.ok((d.x * to.x + d.y * to.y + d.z * to.z) / far > (c.showing === 'wheel' ? 0.3 : 0.97), `${c.showing}: the car is not in the picture`);
      assert.ok(far > 1.2 && far < 62 && s.y > 9.4 && s.fov >= 24 && s.fov <= 75, `${c.showing} ${far} ${s.y} ${s.fov}`);
      const side = Math.sign(to.z * Math.sin(heading) - to.x * Math.cos(heading));
      const last = takes.at(-1);
      if (last?.kind === c.showing) last.to = time;
      else takes.push({ kind: c.showing, from: time, to: time, part, side });
    }
  });
  return takes;
}

test('the film opens with a full circle, and the camera then changes by itself with the driving', () => {
  const c = new Cinema(open);
  assert.equal(c.shot(0.02, car()), null, 'off until asked for');
  c.on = true;
  const seen = new Set<number>();
  for (let t = 0; t < 7.9; t += 0.02) {
    const s = c.shot(0.02, car({ speed: 0 }))!;
    assert.equal(c.showing, 'orbit');
    seen.add(Math.floor(((Math.atan2(s.x - 100, s.z - 50) + Math.PI) / (Math.PI * 2)) * 12));
  }
  assert.ok(seen.size >= 12, 'all the way around');

  c.stop();
  const takes = drive(c, [{ seconds: 9, speed: 0 }, { seconds: 26, speed: 14 }, { seconds: 5, speed: 12, turn: 0.4 }, { seconds: 30, speed: 40 }, { seconds: 5, speed: 12, turn: -0.4 }]);
  console.log(`  ${takes.map((t) => `${t.from.toFixed(0)}s ${t.kind}`).join(', ')}`);
  for (const t of takes.slice(0, -1)) assert.ok(t.to - t.from > 1.4, `${t.kind} lasts only ${t.to - t.from} s`);
  assert.ok(new Set(takes.map((t) => t.kind)).size >= 6, 'variety');
  const during = (part: number) => takes.filter((t) => t.part === part);
  assert.ok(during(3).some((t) => t.kind === 'wheel'), 'wheel at top speed');
  assert.ok(takes.some((t) => t.kind === 'flyby'), 'filmed driving by');
  // Turning left, the side camera is on the right, and the other way round.
  const turns = [during(2), during(4)].map((l) => l.find((t) => t.kind === 'side' || t.kind === 'wheel'));
  assert.ok(turns[0] && turns[1], 'side or wheel in the turns');
  assert.equal(turns[0]!.side, turns[0]!.kind === 'side' ? -1 : 1);
  assert.equal(turns[1]!.side, turns[1]!.kind === 'side' ? 1 : -1);
});

test('slow motion in crashes, drive-bys, fast turns and jumps', () => {
  const run = () => {
    const c = new Cinema(open);
    c.on = true;
    const slowest: Record<string, number> = {};
    const step = (more: object) => {
      c.shot(0.02, car(more));
      slowest[String(c.showing)] = Math.min(slowest[String(c.showing)] ?? 1, c.pace);
    };
    const at = { x: 100, y: 10, z: 50 };
    for (let t = 0; t < 40; t += 0.02) {
      at.z += 20 * 0.02 * c.pace;
      step({ at: { ...at } });
    }
    const straight = { ...slowest };
    c.stop();
    let heading = 0;
    for (let t = 0; t < 3; t += 0.02) step({ heading: (heading += 0.5 * 0.02 * c.pace), speed: 15 });
    const turn = c.pace;
    c.stop();
    let jump = 1;
    for (let t = 0; t < 1.5; t += 0.02) { step({ grounded: false }); jump = Math.min(jump, c.pace); }
    c.stop();
    c.crashed(at, 0, 9);
    const hit = c.pace;
    for (let t = 0; t < 6; t += 0.02) step({ at, speed: 0 });
    return { straight, slowest, turn, jump, hit, after: c.pace };
  };
  const r = run();
  assert.ok(r.straight.flyby < 0.45 && r.straight.wheel > 0.6 && r.straight.drone > 0.95, JSON.stringify(r.straight));
  assert.ok(r.slowest.side < 0.6, 'in a turn');
  assert.ok(r.jump < 0.5 && r.hit < 0.25 && r.after > 0.95, JSON.stringify(r));
});

test('the wheel is in the picture for every car, and a blocked camera gives way to a free one', () => {
  CARS.forEach((spec, model) => {
    const c = new Cinema(open);
    c.on = true;
    const me = car({ model, ride: RIDE_ABOVE(spec), speed: 40 });
    const s = c.shot(0.02, me)!;
    assert.equal(c.showing, 'wheel');
    const side = Math.sign(s.x - 100);
    const road = 10 - RIDE_ABOVE(spec);
    assert.ok(Math.abs(s.x - 100) > spec.max[0] + 0.4 && s.y - road > 0.45 && s.y - road < 1);
    const [w, d] = [{ x: 100 + side * spec.hubs[0][0] - s.x, y: road + spec.hubs[0][1] - s.y, z: 50 + spec.hubs[0][2] - s.z }, ahead(s)];
    assert.ok((w.x * d.x + w.y * d.y + w.z * d.z) / Math.hypot(w.x, w.y, w.z) > Math.cos(0.5), spec.name);
  });
  // A wall on the left and a roof above: nothing is filmed from there.
  const c = new Cinema((_, way, max) => (way.x > 0.3 || way.y > 0.6 ? Math.min(max, 1) : max));
  c.on = true;
  const kinds = new Set<string | null>();
  for (let t = 0; t < 40; t += 0.02) {
    const s = c.shot(0.02, car())!;
    kinds.add(c.showing);
    if (c.showing === 'wheel' || c.showing === 'side') assert.ok(s.x < 100);
  }
  assert.ok(!kinds.has('drone') && kinds.has('wheel'), [...kinds].join());
});

test('an accident gets its own shot from a clear side, then the film goes on', () => {
  // Walls everywhere but to the left.
  const c = new Cinema((_, way, max) => (way.x > 0.8 ? max : 1.5));
  c.on = true;
  const me = car();
  c.crashed(me.at, 0, 1.2);
  assert.equal(c.showing, null, 'a tap');
  c.crashed(me.at, 0, 8);
  const s = c.shot(0.02, me)!;
  assert.ok(s.x > 104 && s.y > 11 && s.y < 14);
  const d = ahead(s);
  const to = { x: me.at.x - s.x, y: me.at.y - s.y, z: me.at.z - s.z };
  assert.ok((d.x * to.x + d.y * to.y + d.z * to.z) / Math.hypot(to.x, to.y, to.z) > 0.999, 'looks at the car');
  for (let t = 0; t < 5.5; t += 0.02) c.shot(0.02, car({ speed: 0 }));
  assert.notEqual(c.showing, 'accident');
  c.crashed(me.at, 0, 8);
  c.shot(0.02, me);
  c.shot(0.02, car({ at: { x: 140, y: 10, z: 50 } }));
  assert.notEqual(c.showing, 'accident', 'put somewhere else');
  // Sliding 18 m after the crash, it stays large in the picture; driving on ends the shot.
  const wide = new Cinema(open);
  wide.on = true;
  wide.crashed(me.at, 0, 8);
  for (let t = 0; t < 1.4; t += 0.02) {
    const at = { x: 100, y: 10, z: 50 + t * 13 };
    const w = wide.shot(0.02, car({ at }))!;
    assert.ok(Math.hypot(w.x - at.x, w.z - at.z) < 11, `${t} s`);
  }
  assert.equal(wide.showing, 'accident', 'still sliding');
  for (let t = 0; t < 2.3; t += 0.02) wide.shot(0.02, car({ at: { x: 100, y: 10, z: 69 } }));
  assert.notEqual(wide.showing, 'accident', 'drove on');
  c.exploded({ x: 160, y: 9, z: 50 }, me.at);
  for (let t = 0; t < 6; t += 0.02) c.shot(0.02, me);
  assert.equal(c.showing, 'accident');
  const off = new Cinema(open);
  off.crashed(me.at, 0, 20);
  assert.equal(off.showing, null);
});

/** Drives straight on at 20 m/s, hits something after `hit` steps and stands still from then on. */
function recorded(steps: number, hit: number) {
  const c = new Cinema(open);
  c.on = true;
  const log = new DriveLog();
  const [damage, parked, passer] = [new Damage(), {}, {}];
  const at = { x: 100, y: 10, z: 50 };
  for (let i = 0; i < steps; i++) {
    const going = i < hit;
    if (going) at.z += 20 * STEP;
    if (i === hit) {
      damage.hit(0, { x: 0, y: 0.5, z: 2.1 }, { x: 0, y: 0, z: -14 }, false);
      c.crashed({ ...at }, 0, 14);
      log.happened('crash', { ...at });
    }
    damage.step(STEP);
    const own: OwnCar = {
      model: 0, paint: 0, ride: RIDE_ABOVE(CARS[0]), p: { ...at }, q: { x: 0, y: 0, z: 0, w: 1 }, wheels: [0, 1, 2, 3].map(() => ({ drop: 0.3, steer: 0, spin: (i * 0.4) % 6.283 })), damage: log.damage(damage),
      driven: true, braking: false, reversing: false, speed: going ? 20 : 0, throttle: 1, handbrake: false, slide: 0, grounded: true, scrub: [0, 0, 0, 0], siren: false, tank: null,
    };
    log.step({ own, loose: i > hit ? [{ of: parked, model: 1, paint: 0, p: { x: 100, y: 9, z: at.z + 5 }, q: own.q, damage: log.damage(damage) }] : [], parts: [], wrecks: [], crates: [], gone: Number(i >= hit) }, c, i < hit ? [passer] : []);
    // Pictures come less often than steps.
    if (i % 3 === 2) log.frame({ cars: i < hit ? [{ of: passer, model: 2, paint: 0, x: 90, y: 9, z: i, tx: 0, tz: 1, slope: 0, v: 60, braking: false, spin: 0, steer: 0, rig: null }] : [], people: [], signals: i * STEP, eye: { x: 0, y: 0, z: 0, yaw: 0, pitch: 0, fov: 65 } }, 1);
  }
  log.finish();
  return log;
}

test('a recorded drive can be shown at any moment, evenly, and slowly where the film is slow', () => {
  const log = recorded(900, 620);
  assert.ok(Math.abs(log.length - 15) < 0.01 && log.filmLength > 17, `${log.length} s give ${log.filmLength} s`);
  let last = log.moment(0);
  let [step, slowest, cuts] = [0, 1, 0];
  for (let f = 1; f / 30 < log.filmLength; f++) {
    const next = log.stepAt(f / 30);
    assert.ok(next > step, 'time goes on');
    const m = log.moment(next);
    const moved = m.own!.p.z - last.own!.p.z;
    // 20 m/s until the crash, at the pace the film has just then.
    if (next < 619) assert.ok(Math.abs(moved - (next - step) * STEP * 20) < 1e-6);
    if (next < 600 && m.cars.length) assert.ok(Math.abs(m.cars[0].z - next) < 1.01, `${m.cars[0].z} at ${next}`);
    if (m.cut === last.cut) assert.ok(Math.hypot(m.eye.x - last.eye.x, m.eye.y - last.eye.y, m.eye.z - last.eye.z) < 2.5, 'the camera jumps');
    else cuts++;
    // The car that is hit is never there twice, nor missing.
    assert.equal(m.cars.length + m.loose.length, next > 621 || next < 619 ? 1 : m.cars.length + m.loose.length);
    slowest = Math.min(slowest, m.pace);
    [last, step] = [m, next];
  }
  assert.ok(slowest < 0.25 && cuts >= 3, `${slowest}, ${cuts} cuts`);
  assert.equal(log.moment(610).gone, 0);
  assert.equal(log.moment(625).gone, 1);
});

test('the film cuts to the accident before the blow, not after it', () => {
  const log = recorded(900, 620);
  const [well, before, blow] = [500, 600, 622].map((s) => log.moment(s));
  assert.equal(before.cut, blow.cut);
  assert.notEqual(well.cut, blow.cut);
  assert.ok(!before.own!.damage.any && blow.own!.damage.any);
  assert.ok(log.moment(618).pace < 0.5);
  const d = ahead(before.eye);
  const to = { x: before.own!.p.x - before.eye.x, y: before.own!.p.y - before.eye.y, z: before.own!.p.z - before.eye.z };
  assert.ok((d.x * to.x + d.y * to.y + d.z * to.z) / Math.hypot(to.x, to.y, to.z) > 0.99, 'looks at the car coming');
});
