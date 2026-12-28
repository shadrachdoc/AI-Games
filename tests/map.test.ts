import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import type { P2, P3, WorldMap } from '../src/map/types.ts';
import { intersections } from '../tools/map/network.ts';

const map: WorldMap = JSON.parse(readFileSync('map/map.json', 'utf8'));
const roads = new Map(map.roads.map((r) => [r.id, r]));
const junctions = new Map(map.junctions.map((j) => [j.id, j]));
const far = (a: readonly number[], b: readonly number[]) => Math.hypot(a[0] - b[0], a[1] - b[1]);
const roadOf = (lane: string) => roads.get(lane.split(':')[0])!;
const onLand = (p: P2 | P3) => {
  let inside = false;
  for (const l of map.coastline) for (let i = 0, j = l.length - 1; i < l.length; j = i++) {
    const a = l[i], b = l[j];
    if (a[1] > p[1] !== b[1] > p[1] && p[0] < ((b[0] - a[0]) * (p[1] - a[1])) / (b[1] - a[1]) + a[0]) inside = !inside;
  }
  return inside;
};

test('roads and junctions refer to each other and meet at the same point', () => {
  for (const r of map.roads) for (const [id, p] of [[r.from, r.points[0]], [r.to, r.points.at(-1)!]] as const) {
    const j = junctions.get(id);
    assert.ok(j && j.roads.includes(r.id), `${r.id} at ${id}`);
    assert.ok(far(j.at, p) < 1, `${r.id} misses ${id}`);
  }
  for (const p of [...map.cities, ...map.villages, ...map.airports]) assert.ok(junctions.has(p.junction), `${p.name} has no road`);
});

test('lane links leave an arriving lane and enter a departing one', () => {
  for (const j of map.junctions) for (const l of j.links) {
    const a = roadOf(l.from), b = roadOf(l.to);
    const la = a.lanes.find((x) => x.id === l.from)!, lb = b.lanes.find((x) => x.id === l.to)!;
    assert.equal(la.direction === 'forward' ? a.to : a.from, j.id, `${j.id} ${l.from}`);
    assert.equal(lb.direction === 'forward' ? b.from : b.to, j.id, `${j.id} ${l.to}`);
  }
});

test('traffic can drive from any lane to any other', () => {
  const next = new Map<string, string[]>(), back = new Map<string, string[]>();
  const add = (a: string, b: string) => { (next.get(a) ?? next.set(a, []).get(a)!).push(b); (back.get(b) ?? back.set(b, []).get(b)!).push(a); };
  for (const j of map.junctions) for (const l of j.links) add(l.from, l.to);
  for (const r of map.roads) for (const a of r.lanes) for (const b of r.lanes) if (a !== b && a.direction === b.direction) add(a.id, b.id);
  const all = map.roads.flatMap((r) => r.lanes.map((l) => l.id));
  for (const g of [next, back]) {
    const seen = new Set([all[0]]), todo = [all[0]];
    while (todo.length) for (const n of g.get(todo.pop()!) ?? []) if (!seen.has(n)) { seen.add(n); todo.push(n); }
    assert.deepEqual(all.filter((l) => !seen.has(l)), []);
  }
});

test('the four cities are linked by motorway alone and by rail', () => {
  const reach = (links: [string, string][]) => {
    const seen = new Set([links[0][0]]);
    for (let n = 0; n !== seen.size;) { n = seen.size; for (const [a, b] of links) if (seen.has(a) || seen.has(b)) seen.add(a).add(b); }
    return seen;
  };
  const motorways = map.roads.filter((r) => r.class === 'motorway');
  const m = reach(motorways.map((r) => [r.from, r.to]));
  for (const c of map.cities) assert.ok(motorways.some((r) => m.has(r.from) && r.points.some((p) => far(p, c.at) < c.radius + 4_000)), c.name);
  const t = reach(map.railways.map((r) => [r.from, r.to]));
  assert.ok(map.railways.every((r) => t.has(r.from)));
  for (const c of map.cities) assert.ok(map.railways.some((r) => far(r.points[0], c.at) < 2_000 || far(r.points.at(-1)!, c.at) < 2_000), c.name);
});

test('every road crossing is a junction or a recorded bridge', () => {
  const lines = map.roads.map((r) => ({ points: r.points, tag: r.id }));
  const bad = intersections(lines, lines).filter((x) => x.a < x.b
    && !map.junctions.some((j) => far(j.at, x.at) < 5 && j.roads.includes(x.a) && j.roads.includes(x.b))
    && !map.crossings.some((c) => c.kind === 'road-over-road' && far(c.at, x.at) < 200));
  assert.deepEqual(bad.map((b) => `${b.a} x ${b.b} at ${b.at.map(Math.round)}`), []);
});

test('names are unique', () => {
  const names = [...map.cities, ...map.villages, ...map.airports, ...map.lakes, ...map.rivers].map((n) => n.name);
  assert.equal(new Set(names).size, names.length);
});

test('roads do not run along the railway', () => {
  const rail = map.railways.flatMap((r) => r.points);
  const pts = map.roads.filter((r) => r.class !== 'city').flatMap((r) => r.points);
  const close = pts.filter((p) => rail.some((q) => far(p, q) < 300)).length;
  assert.ok(close / pts.length < 0.05, `${close} of ${pts.length} points`);
});

test('routes stay on land, keep off runways and are not too steep', () => {
  const limit = { motorway: 0.046, primary: 0.081, secondary: 0.081, city: 0.081 };
  const check = (id: string, points: P3[], max: number) => {
    points.forEach((p, i) => {
      assert.ok(onLand(p), `${id} in the sea at ${p}`);
      for (const a of map.airports) {
        const t = (a.heading * Math.PI) / 180, dx = p[0] - a.at[0], dz = p[1] - a.at[1];
        assert.ok(Math.abs(dx * Math.sin(t) - dz * Math.cos(t)) > a.lengthM / 2 || Math.abs(dx * Math.cos(t) + dz * Math.sin(t)) > a.widthM / 2, `${id} crosses ${a.code}`);
      }
      if (i > 0) assert.ok(Math.abs(p[2] - points[i - 1][2]) <= max * far(p, points[i - 1]) + 0.3, `${id} too steep`);
    });
  };
  for (const r of map.roads) check(r.id, r.points, limit[r.class]);
  for (const r of map.railways) check(r.id, r.points, 0.021);
});
