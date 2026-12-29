import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import type { WorldMap } from '../src/map/types.ts';
import { waterAt } from '../src/world/land.ts';
import { BRIDGE, type Line, lines, pads, TUNNEL, typesOf } from '../src/world/lines.ts';
import { landPlan, riversNear } from '../src/world/plan.ts';
import { heightAt } from '../src/world/terrain.ts';
import { useWorld } from '../src/world/world.ts';

const map: WorldMap = JSON.parse(readFileSync('map/map.json', 'utf8'));
const t0 = performance.now();
useWorld(landPlan(map, new Uint8Array(readFileSync('map/elevation.bin')).buffer));
console.log(`world ready in ${Math.round(performance.now() - t0)} ms, ${lines.length} lines, ${lines.reduce((n, l) => n + l.x.length, 0)} samples`);

const report = (bad: string[], of: number, share: number) =>
  assert.ok(bad.length <= of * share, `${bad.length} of ${of}: ${bad.slice(0, 8).join(' | ')}`);
const where = (l: Line, i: number) => `${l.id} ${l.kind} at ${Math.round(l.x[i])},${Math.round(l.z[i])}`;

test('routes passing over each other leave room underneath', () => {
  const bad: string[] = [];
  let n = 0;
  const bins = new Map<string, [Line, number][]>();
  const key = (x: number, z: number) => `${Math.floor(x / 200)},${Math.floor(z / 200)}`;
  for (const l of lines) for (let i = 1; i < l.x.length; i++) {
    const k = key(l.x[i], l.z[i]);
    if (!bins.has(k)) bins.set(k, []);
    bins.get(k)!.push([l, i]);
  }
  const level = map.crossings.filter((c) => c.kind === 'level-crossing');
  for (const list of bins.values()) for (const [a, i] of list) for (const [b, j] of list) {
    if (a.index >= b.index) continue;
    const [ax, az, bx, bz] = [a.x[i] - a.x[i - 1], a.z[i] - a.z[i - 1], b.x[j] - b.x[j - 1], b.z[j] - b.z[j - 1]];
    const det = ax * bz - az * bx;
    if (Math.abs(det) < 1e-6) continue;
    const [dx, dz] = [b.x[j - 1] - a.x[i - 1], b.z[j - 1] - a.z[i - 1]];
    const t = (dx * bz - dz * bx) / det;
    const u = (dx * az - dz * ax) / det;
    if (t < 0 || t > 1 || u < 0 || u > 1) continue;
    const gap = Math.abs(a.y[i - 1] + (a.y[i] - a.y[i - 1]) * t - b.y[j - 1] - (b.y[j] - b.y[j - 1]) * u);
    // Meeting at a junction, or at a planned level crossing, is meant to be flat.
    const end = (l: Line, m: number) => Math.min(l.s[m], l.s[l.s.length - 1] - l.s[m]) < 60;
    if (end(a, i) && end(b, j) && gap < 1) continue;
    n++;
    const flat = level.some((c) => (c.a === a.id && c.b === b.id) || (c.a === b.id && c.b === a.id));
    if (flat ? gap > 1 && gap < 5.5 : gap < 6) bad.push(`${where(a, i)} x ${b.id} ${b.kind} gap ${gap.toFixed(1)}`);
  }
  assert.ok(n > 60, `only ${n} crossings`);
  report(bad, n, 0);
});

test('bridges clear the water', () => {
  const bad: string[] = [];
  let n = 0;
  for (const l of lines) for (let i = 0; i < l.x.length; i++) {
    const levels = riversNear(l.x[i], l.z[i]).filter((r) => r.dist < r.half).map((r) => r.level);
    const lake = waterAt(l.x[i], l.z[i], []);
    if (!Number.isNaN(lake) && heightAt(l.x[i], l.z[i]) < lake) levels.push(lake);
    if (!levels.length) continue;
    n++;
    if (typesOf(l)[i] !== BRIDGE && typesOf(l)[i] !== TUNNEL) bad.push(`${where(l, i)} not a bridge`);
    else if (typesOf(l)[i] === BRIDGE && l.y[i] < Math.max(...levels) + 3) bad.push(`${where(l, i)} only ${(l.y[i] - Math.max(...levels)).toFixed(1)} up`);
  }
  report(bad, n, 0);
});

test('the ground never covers an open road', () => {
  const bad: string[] = [];
  let n = 0;
  for (const l of lines) {
    const type = typesOf(l);
    for (let i = 1; i < l.x.length - 1; i += 7) {
      if (type[i] === TUNNEL || type[i - 1] === TUNNEL || type[i + 1] === TUNNEL) continue;
      for (const side of [-l.half, 0, l.half]) {
        n++;
        const h = heightAt(l.x[i] - l.tz[i] * side, l.z[i] + l.tx[i] * side);
        if (h > l.y[i] - 0.05) bad.push(`${where(l, i)} by ${(h - l.y[i]).toFixed(1)}`);
      }
    }
  }
  report(bad, n, 0.001);
});

test('gradients are drivable', () => {
  const limit = { motorway: 0.09, road: 0.14, rail: 0.05, ramp: 0.12 };
  const bad: string[] = [];
  let n = 0;
  for (const l of lines) for (let i = 1; i < l.x.length; i++) {
    n++;
    const g = Math.abs(l.y[i] - l.y[i - 1]) / Math.max(1, l.s[i] - l.s[i - 1]);
    if (g > limit[l.group]) bad.push(`${where(l, i)} ${(g * 100).toFixed(0)}%`);
  }
  report(bad, n, 0.001);
});

test('roads line up with the junctions they meet at', () => {
  for (const pad of pads) for (const { line, end } of pad.arms) {
    const i = end ? line.x.length - 1 : 0;
    assert.ok(Math.hypot(line.x[i] - pad.x, line.z[i] - pad.z) < 1, `${line.id} misses ${pad.id}`);
    assert.ok(Math.abs(line.y[i] - pad.y) < 0.1, `${line.id} is ${line.y[i] - pad.y} m off at ${pad.id}`);
  }
  for (const r of map.railways) {
    const l = lines.find((q) => q.id === r.id)!;
    for (const m of lines) if (m.group === 'rail' && m !== l) for (const i of [0, l.x.length - 1]) for (const j of [0, m.x.length - 1]) {
      if (Math.hypot(l.x[i] - m.x[j], l.z[i] - m.z[j]) < 1) assert.ok(Math.abs(l.y[i] - m.y[j]) < 0.1);
    }
  }
});
