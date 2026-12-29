import { mkdirSync, writeFileSync } from 'node:fs';
import { HALF_MAP, MAP_SIZE, SEED } from '../../src/config.ts';
import type { Airport, City, Crossing, Junction, Lane, LaneLink, P2, P3, Railway, Road, RoadClass, Station, Village, WorldMap } from '../../src/map/types.ts';
import { fbm, hash } from '../../src/world/noise.ts';
import { at, contour, DIRS, inner, makeElevation, makeWater, N, nodeAt, STEP } from './land.ts';
import { CITIES, LAKE_NAMES, MOTORWAYS, NAME_END, NAME_START, RAILWAYS, RANGES, RIVER_NAMES } from './layout.ts';
import { intersections, Net, opposite, profile, relax, route, structures } from './network.ts';
import { render } from './render.ts';

const t0 = Date.now();
const log = (s: string) => console.log(`${((Date.now() - t0) / 1000).toFixed(1)}s`, s);
const r1 = (v: number) => Math.round(v * 10) / 10;
const p2 = (p: readonly number[]): P2 => [r1(p[0]), r1(p[1])];
const far = (a: readonly number[], b: readonly number[]) => Math.hypot(a[0] - b[0], a[1] - b[1]);
let seq = 0;
const rnd = () => hash(seq++, 77, SEED + 900) / 2 ** 32;

// ---------- Land and water
const h = makeElevation();
const water = makeWater(h);
const { ocean, lake, mainland, riverAt } = water;
log(`land and water: ${water.rivers.length} rivers, ${water.lakeLevel.length - 1} lakes`);
const surface = (i: number) => (lake[i] ? water.lakeLevel[lake[i]] : h[i]);
const ground = (p: readonly number[]): number => {
  const fx = (p[0] + HALF_MAP) / STEP, fz = (p[1] + HALF_MAP) / STEP;
  const x = Math.min(N - 2, Math.floor(fx)), z = Math.min(N - 2, Math.floor(fz)), i = z * N + x, u = fx - x, v = fz - z;
  return (surface(i) * (1 - u) + surface(i + 1) * u) * (1 - v) + (surface(i + N) * (1 - u) + surface(i + N + 1) * u) * v;
};
const dry = (i: number) => !ocean[i] && !lake[i];
const ringPts = (p: P2, r: number, n: number): P2[] => Array.from({ length: n }, (_, k) => [p[0] + r * Math.cos((k / n) * 2 * Math.PI), p[1] + r * Math.sin((k / n) * 2 * Math.PI)]);

// ---------- Cities
const cities: City[] = CITIES.map((c) => {
  let best = Infinity, spot: P2 = [0, 0], level = 0;
  for (let dz = -34; dz <= 34; dz += 2) for (let dx = -34; dx <= 34; dx += 2) {
    const p: P2 = [(c.hint[0] + dx) * 1000, (c.hint[1] + dz) * 1000];
    if (!mainland[nodeAt(...p)] || !dry(nodeAt(...p))) continue;
    const s = [p, ...ringPts(p, c.radius * 0.5, 8), ...ringPts(p, c.radius, 16)].map((q) => nodeAt(...q));
    const wet = s.filter((i) => !dry(i)).length / s.length;
    const hs = s.filter(dry).map((i) => h[i]);
    const relief = Math.max(...hs) - Math.min(...hs);
    const river = s.some((i) => riverAt[i]) || DIRS.some((d) => riverAt[nodeAt(...p) + d * 3]) ? 0 : 40;
    const coast = c.port ? Math.abs(wet - 0.2) * 900 : wet * 2_000;
    const score = relief + coast + river + Math.hypot(dx, dz) * 1.5;
    if (score < best) { best = score; spot = p; level = Math.round(hs.reduce((a, b) => a + b) / hs.length); }
  }
  return { id: c.id, name: c.name, role: c.role, at: spot, radius: c.radius, level, population: c.population, junction: '' };
});
const cityOf = (id: string) => cities.find((c) => c.id === id)!;
const cityAround = (p: P2, extra = 0) => cities.find((c) => far(c.at, p) <= c.radius + extra);
const level = (p: P2, radius: number, y: number) => {
  for (let i = nodeAt(p[0] - radius * 1.7, p[1] - radius * 1.7); i < N * N; i++) {
    const q = at(i);
    if (q[1] > p[1] + radius * 1.7) break;
    const d = far(p, q);
    if (d > radius * 1.6 || !dry(i)) continue;
    const t = Math.min(1, Math.max(0, (d - radius) / (radius * 0.6)));
    h[i] = y + (h[i] - y) * (0.12 + 0.88 * t * t * (3 - 2 * t));
  }
};
for (const c of cities) level(c.at, c.radius, c.level);

// ---------- Airports: flat, dry, just outside the city's ring motorway
const RING = 2_500;
const blocked = new Uint8Array(N * N);
const inSite = (p: P2, a: { at: P2; heading: number }, len: number, wid: number) => {
  const t = (a.heading * Math.PI) / 180, dx = p[0] - a.at[0], dz = p[1] - a.at[1];
  return Math.abs(dx * Math.sin(t) - dz * Math.cos(t)) <= len / 2 && Math.abs(dx * Math.cos(t) + dz * Math.sin(t)) <= wid / 2;
};
const airportGate = new Map<string, number>();
const airports: Airport[] = cities.map((c, k) => {
  const lengthM = 5_000, widthM = 3_000;
  let best = Infinity, site = { at: [0, 0] as P2, heading: 0 }, y = 0;
  for (let r = c.radius + 6_500; r <= c.radius + 15_000; r += 1_000) for (const q of ringPts(c.at, r, 48)) for (const heading of [0, 45, 90, 135]) {
    const a = { at: [Math.round(q[0] / STEP) * STEP, Math.round(q[1] / STEP) * STEP] as P2, heading };
    const cells: number[] = [];
    for (let dz = -6; dz <= 6; dz++) for (let dx = -6; dx <= 6; dx++) {
      const p: P2 = [a.at[0] + dx * STEP, a.at[1] + dz * STEP];
      if (inSite(p, a, lengthM + 1_000, widthM + 1_000)) cells.push(nodeAt(...p));
    }
    if (cells.some((i) => !inner(i) || !dry(i) || riverAt[i] || !mainland[i])) continue;
    const hs = cells.map((i) => h[i]);
    const score = Math.max(...hs) - Math.min(...hs) + (r - c.radius) / 400;
    if (score < best) { best = score; site = a; y = Math.round(hs.reduce((m, v) => m + v) / hs.length); }
  }
  const t = (site.heading * Math.PI) / 180, along: P2 = [Math.sin(t), -Math.cos(t)], side: P2 = [Math.cos(t), Math.sin(t)];
  const pt = (a: number, s: number): P2 => p2([site.at[0] + along[0] * a + side[0] * s, site.at[1] + along[1] * a + side[1] * s]);
  const pairs = k < 2 ? [-900, 900] : [0];
  const num = (d: number) => String(Math.round(((d + 360) % 360) / 10) || 36).padStart(2, '0');
  for (let i = 0; i < N * N; i++) if (Math.abs(at(i)[1] - site.at[1]) < 5_000 && inSite(at(i), site, lengthM + 300, widthM + 300)) { blocked[i] = 1; h[i] = y; }
  const s = Math.sign((c.at[0] - site.at[0]) * side[0] + (c.at[1] - site.at[1]) * side[1]) || 1;
  let gate = nodeAt(...pt(0, s * (widthM / 2 + 500)));
  if (blocked[gate]) gate = nodeAt(...pt(0, s * (widthM / 2 + 900)));
  airportGate.set(CITIES[k].code, gate);
  return {
    id: `airport-${c.id}`, name: CITIES[k].airport, code: CITIES[k].code, city: c.id, at: site.at, level: y, heading: site.heading, lengthM, widthM,
    runways: pairs.map((o, i) => ({ name: `${num(site.heading)}${pairs.length > 1 ? 'LR'[i] : ''}/${num(site.heading + 180)}${pairs.length > 1 ? 'RL'[i] : ''}`, from: pt(-1_750, o), to: pt(1_750, o), widthM: 45 })),
    junction: '',
  };
});

// ---------- Villages
const kinds = new Set<string>();
const villages: Village[] = [];
const villageNode = new Map<string, number>();
for (let tries = 0; tries < 9_000 && villages.length < 72; tries++) {
  const i = Math.floor(rnd() * N) * N + Math.floor(rnd() * N);
  if (!inner(i) || !mainland[i] || !dry(i) || riverAt[i] || blocked[i] || h[i] > 850) continue;
  const p = at(i);
  if (cityAround(p, 13_000) || airports.some((a) => far(a.at, p) < 9_000) || villages.some((v) => far(v.at, p) < 17_000)) continue;
  const rel = DIRS.map((d) => Math.abs(h[i + d] - h[i]));
  if (Math.max(...rel) > 45) continue;
  const near = (test: (j: number) => boolean) => DIRS.some((d) => [1, 2, 3, 4].some((m) => i + d * m > 0 && i + d * m < N * N && test(i + d * m)));
  const type = near((j) => ocean[j] === 1) ? 'coast' : near((j) => riverAt[j] === 1) ? 'river' : h[i] > 350 ? 'high' : 'plain';
  if (type === 'plain' && rnd() < 0.55) continue;
  let name = '';
  do name = NAME_START[Math.floor(rnd() * NAME_START.length)] + NAME_END[type][Math.floor(rnd() * NAME_END[type].length)]; while (kinds.has(name));
  kinds.add(name);
  const population = Math.round((400 + rnd() * rnd() * 7_600) / 50) * 50;
  const id = `village-${villages.length + 1}`;
  villageNode.set(id, i);
  villages.push({ id, name, at: p, radius: Math.round(250 + Math.sqrt(population) * 9), population, junction: '' });
}
log(`${villages.length} villages; cities at ${cities.map((c) => `${c.name} ${c.at.map((v) => v / 1000)}`).join('; ')}`);

// ---------- Railway
type RoadData = { cls: RoadClass; ref: string; lanes: number };
const rail = new Net<string>(), motor = new Net<RoadData>(), roads = new Net<RoadData>();
const grade = (a: number, b: number, len: number) => Math.abs(surface(a) - surface(b)) / len;
// Uneven ground the height grid is too coarse to show; it gives routes natural bends instead of straight diagonals.
const obstacles = Float32Array.from({ length: N * N }, (_, i) => { const [x, z] = at(i); return 1 + 1.6 * Math.max(0, 0.35 + fbm(x, z, 14_000, 3, SEED + 950)); });
const steepCap = 3.2; // beyond this a tunnel or viaduct is cheaper than a detour
const terrain = (a: number, b: number, len: number, ideal: number, crossRiver: number, cap = steepCap) => {
  if (blocked[b] || !mainland[b]) return Infinity;
  const s = grade(a, b, len) / ideal;
  return len * (obstacles[b] + Math.min(cap, s * s * 0.8) + (lake[b] ? 40 : 0)) + (riverAt[b] ? crossRiver : 0);
};
const crosses = (net: Net<unknown>, a: number, b: number) => { const o = opposite(a, b); return o !== null && net.get(o[0], o[1]) !== undefined; };
const addPath = <T>(net: Net<T>, path: number[], data: T, keep: (old: T) => boolean) => {
  for (let k = 1; k < path.length; k++) { const old = net.get(path[k - 1], path[k]); if (old === undefined || !keep(old)) net.add(path[k - 1], path[k], data); }
};
const centre = (id: string) => nodeAt(...cityOf(id).at);
const problems: string[] = [];
const nearVillage = new Uint8Array(N * N);
for (const v of villages) for (let dz = -6; dz <= 6; dz++) for (let dx = -6; dx <= 6; dx++) if (Math.hypot(dx, dz) <= 6) nearVillage[villageNode.get(v.id)! + dz * N + dx] = Math.hypot(dx, dz) <= 1.5 ? 2 : 1;
for (const [name, a, b] of RAILWAYS) {
  const path = route(centre(a) + N + 1, centre(b) + N + 1, (i, j, len) => crosses(rail, i, j) ? Infinity : terrain(i, j, len, 0.02, 1_500) * (rail.get(i, j) ? 0.75 : 1) * (nearVillage[j] === 1 ? 0.5 : 1) + (nearVillage[j] === 2 ? 3_000 : 0), 0.5);
  if (path) addPath(rail, path, name, () => true); else problems.push(`no rail route ${name}`);
}
// Keep motorways off the tracks: they may cross the railway, but not run along it.
const nearRail = new Uint8Array(N * N);
for (const n of rail.adj.keys()) for (let dz = -3; dz <= 3; dz++) for (let dx = -3; dx <= 3; dx++) nearRail[n + dz * N + dx] = 1;
log('railway');

// ---------- Motorways: a ring round each city, then links between the rings
const motorCost = (i: number, j: number, len: number) => {
  if (crosses(motor, i, j) || cityAround(at(j), RING - 900)) return Infinity;
  return motor.get(i, j) ? len * 0.7 : terrain(i, j, len, 0.035, 1_500) + (nearRail[j] ? len * 4 : 0) + (nearVillage[j] ? 3_000 : 0);
};
const ringNodes = new Map<string, number[]>();
cities.forEach((c, k) => {
  const pts = ringPts(c.at, c.radius + RING, 16).map((p) => nodeAt(...p));
  const good = (i: number) => inner(i) && mainland[i] && !blocked[i] && dry(i);
  const used = new Set<number>();
  for (let i = 0; i < 16; i++) {
    const a = pts[i], b = pts[(i + 1) % 16];
    if (!good(a) || !good(b)) continue;
    const path = route(a, b, motorCost, 0.7);
    if (!path || path.length > 40) continue;
    addPath(motor, path, { cls: 'motorway', ref: `M${10 * (k + 1)}`, lanes: 3 }, () => true);
    used.add(a).add(b);
  }
  ringNodes.set(c.id, [...used]);
});
for (const [ref, a, b, lanes] of MOTORWAYS) {
  const pick = (from: string, to: string) => ringNodes.get(from)!.toSorted((p, q) => far(at(p), cityOf(to).at) - far(at(q), cityOf(to).at))[0];
  const path = route(pick(a, b), pick(b, a), motorCost, 0.7);
  if (path) addPath(motor, path, { cls: 'motorway', ref, lanes }, () => true); else problems.push(`no motorway ${ref}`);
}
log('motorways');

// ---------- City main streets: a 2 km grid. Smaller streets are filled in between them later.
const GRID = 4;
for (const c of cities) {
  const o = nodeAt(...c.at), R = Math.floor(c.radius / STEP), tag = CITIES.find((q) => q.id === c.id)!.code;
  const ok = (i: number) => dry(i) && mainland[i] && !blocked[i] && far(at(i), c.at) <= c.radius;
  const local = new Net<RoadData>();
  for (let u = -Math.floor(R / GRID) * GRID; u <= R; u += GRID) for (const [run1, across, side] of [[1, N, 'E'], [N, 1, 'N']]) {
    const data: RoadData = { cls: 'city', ref: `${tag}-${side}${u / GRID + 10}`, lanes: 2 };
    for (let v = -R; v < R; v++) { const a = o + (u as number) * (across as number) + v * (run1 as number); if (ok(a) && ok(a + (run1 as number))) local.add(a, a + (run1 as number), data); }
  }
  for (let again = true; again;) { again = false; for (const [n, l] of [...local.adj]) if (l.size === 1) { local.remove(n, [...l.keys()][0]); again = true; } }
  const seen = new Set([o]), stack = [o];
  while (stack.length) for (const m of local.adj.get(stack.pop()!)?.keys() ?? []) if (!seen.has(m)) { seen.add(m); stack.push(m); }
  for (const [n, l] of local.adj) if (seen.has(n)) for (const [m, d] of l) roads.add(n, m, d);
}

// ---------- Primary and secondary roads
const roadCost = (ideal: number) => (i: number, j: number, len: number) => {
  if (motor.get(i, j) || crosses(motor, i, j)) return Infinity;
  if (roads.get(i, j)) return len * 0.45;
  if (crosses(roads, i, j)) return Infinity;
  return terrain(i, j, len, ideal, 900, 60) * (cityAround(at(j)) ? 5 : 1) + (motor.has(j) ? 2_500 : 0) + (rail.has(j) ? 1_200 : 0) + (nearRail[j] && !cityAround(at(j)) ? len * 1.5 : 0);
};
const rank = { motorway: 3, city: 3, primary: 2, secondary: 1 };
const link = (a: number, b: number, data: RoadData, ideal: number) => {
  const path = route(a, b, roadCost(ideal), 0.45);
  if (!path) { problems.push(`no road ${data.ref}`); return; }
  addPath(roads, path, data, (old) => rank[old.cls] >= rank[data.cls]);
};
const neighbours = (pts: { n: number; p: P2 }[]) => {
  const out: [number, number][] = [];
  for (let i = 0; i < pts.length; i++) for (let j = i + 1; j < pts.length; j++) {
    const d = far(pts[i].p, pts[j].p);
    if (!pts.some((c, k) => k !== i && k !== j && Math.max(far(c.p, pts[i].p), far(c.p, pts[j].p)) < d)) out.push([pts[i].n, pts[j].n]);
  }
  return out.sort((a, b) => far(at(a[0]), at(a[1])) - far(at(b[0]), at(b[1])));
};
airports.forEach((a, k) => link(airportGate.get(a.code)!, centre(a.city), { cls: 'primary', ref: `A${90 + k}`, lanes: 2 }, 0.05));
const cityPts = cities.map((c) => ({ n: nodeAt(...c.at), p: c.at }));
const vPts = villages.map((v) => ({ n: villageNode.get(v.id)!, p: v.at, pop: v.population }));
const large = vPts.toSorted((a, b) => b.pop - a.pop).slice(0, 24);
neighbours([...cityPts, ...large]).forEach(([a, b], k) => link(a, b, { cls: 'primary', ref: `A${k + 1}`, lanes: 1 }, 0.05));
neighbours([...cityPts, ...vPts]).forEach(([a, b], k) => link(a, b, { cls: 'secondary', ref: `B${100 + k}`, lanes: 1 }, 0.07));
log('roads');

// ---------- Interchanges: where a road may join the motorway. Elsewhere it passes over.
const placeNodes = new Set([...cityPts, ...vPts].map((p) => p.n).concat([...airportGate.values()]));
const shared = [...motor.adj.keys()].filter((n) => roads.has(n));
const interchange = new Set<number>();
const weight = (n: number) => Math.max(...[...roads.adj.get(n)!.values()].map((d) => rank[d.cls] + (d.ref.startsWith('A9') ? 2 : 0)));
const sameSide = (n: number) => {
  const [a, b] = [...motor.adj.get(n)!.keys()].map(at), o = at(n);
  if (!b) return true;
  const ang = (p: P2) => Math.atan2(p[1] - o[1], p[0] - o[0]), base = ang(a);
  const turn = (p: P2) => (ang(p) - base + 4 * Math.PI) % (2 * Math.PI);
  const sides = [...roads.adj.get(n)!.keys()].map((m) => turn(at(m)) < turn(b));
  return sides.every((s) => s === sides[0]);
};
for (const n of shared.toSorted((a, b) => weight(b) - weight(a) || a - b)) {
  const gap = weight(n) >= 2 ? 4_000 : 14_000;
  if (motor.degree(n) <= 2 && (sameSide(n) || roads.degree(n) !== 2 || ![...interchange].some((m) => far(at(n), at(m)) < gap))) interchange.add(n);
}
for (let again = true; again;) { again = false; for (const [n, l] of [...motor.adj]) if (l.size === 1 && !interchange.has(n)) { motor.remove(n, [...l.keys()][0]); again = true; } }

// ---------- Geometry
const isCityStreet = (n: number) => [...(roads.adj.get(n)?.values() ?? [])].some((d) => d.cls === 'city');
const allowed = (p: P2) => !airports.some((a) => inSite(p, a, a.lengthM + 400, a.widthM + 400))
  && [[0, 0], [200, 0], [-200, 0], [0, 200], [0, -200]].every(([dx, dz]) => ground([p[0] + dx, p[1] + dz]) > 0.5);
const motorPos = relax(motor, 14, new Map(), 900, () => false, allowed);
const roadPos = relax(roads, 5, new Map([...motorPos].filter(([n]) => roads.has(n))), 600, (n) => isCityStreet(n) || placeNodes.has(n) || DIRS.some((d) => blocked[n + d]), allowed);
const railPos = relax(rail, 18, new Map(), 900, (n) => cities.some((c) => centre(c.id) + N + 1 === n), allowed);
const motorY = profile(motor, motorPos, ground, 0.06, 30), roadY = profile(roads, roadPos, ground, 0.09, 20), railY = profile(rail, railPos, ground, 0.035, 30);

const roadList: Road[] = [], junctionNodes = new Map<number, Road[]>();
const EDGE = { motorway: { width: 3.65, median: 4, shoulder: 3, speed: 120 }, primary: { width: 3.5, median: 0, shoulder: 1.5, speed: 90 }, secondary: { width: 3.1, median: 0, shoulder: 0.5, speed: 70 }, city: { width: 3.25, median: 2, shoulder: 0, speed: 50 } };
const makeRoads = (net: Net<RoadData>, pos: Map<number, P2>, ys: Map<number, number>, stop: (n: number) => boolean) => {
  for (const { nodes, data } of net.chains(stop)) {
    const points = nodes.map((n): P3 => [...p2(pos.get(n)!), r1(ys.get(n)!)]);
    const id = `r${roadList.length + 1}`, e = EDGE[data.cls], median = data.lanes > 1 ? Math.max(e.median, 1.5) : 0;
    const lanes: Lane[] = [];
    for (const direction of ['forward', 'backward'] as const) for (let index = 0; index < data.lanes; index++)
      lanes.push({ id: `${id}:${direction[0]}${index}`, direction, index, width: e.width, offset: (direction === 'forward' ? 1 : -1) * r1(median / 2 + e.width * (index + 0.5)) });
    const zones: Road['speedZones'] = [];
    let d = 0;
    for (let k = 1; k < points.length; k++) {
      const len = far(points[k - 1], points[k]), mid: P2 = [(points[k][0] + points[k - 1][0]) / 2, (points[k][1] + points[k - 1][1]) / 2];
      let kmh = e.speed as number;
      if (data.cls === 'motorway') { if (cityAround(mid, RING + 1_500)) kmh = 100; }
      else if (cityAround(mid) || villages.some((v) => far(v.at, mid) < Math.max(500, v.radius))) kmh = 50;
      const last = zones.at(-1);
      if (kmh !== e.speed) { if (last && last.kmh === kmh && last.toM === Math.round(d)) last.toM = Math.round(d + len); else zones.push({ fromM: Math.round(d), toM: Math.round(d + len), kmh }); }
      d += len;
    }
    const road: Road = { id, ref: data.ref, class: data.cls, from: `j${nodes[0]}`, to: `j${nodes.at(-1)}`, points, lengthM: Math.round(d), medianM: median, shoulderM: e.shoulder, speedKmh: e.speed, speedZones: zones, lanes, structures: structures(points, ground) };
    roadList.push(road);
    for (const n of new Set([nodes[0], nodes.at(-1)!])) { if (!junctionNodes.has(n)) junctionNodes.set(n, []); junctionNodes.get(n)!.push(road); }
  }
};
const changes = (net: Net<RoadData>, n: number) => { const l = [...net.adj.get(n)!.values()]; return l.length !== 2 || l[0].ref !== l[1].ref || l[0].cls !== l[1].cls; };
makeRoads(motor, motorPos, motorY, (n) => changes(motor, n) || interchange.has(n));
makeRoads(roads, roadPos, roadY, (n) => changes(roads, n) || interchange.has(n) || placeNodes.has(n));

// ---------- Junctions: which lane may continue into which
// A motorway junction and a road junction can share a spot without meeting; keep those apart.
const junctions: Junction[] = [];
const groups: { id: string; n: number; list: Road[] }[] = [];
for (const [n, list] of junctionNodes) {
  const m = list.filter((r) => r.class === 'motorway'), s = list.filter((r) => r.class !== 'motorway');
  if (m.length && s.length && !interchange.has(n)) {
    groups.push({ id: `j${n}`, n, list: s }, { id: `j${n}m`, n, list: m });
    for (const r of m) { if (r.from === `j${n}`) r.from += 'm'; if (r.to === `j${n}`) r.to += 'm'; }
  } else groups.push({ id: `j${n}`, n, list });
}
for (const { id, n, list } of groups) {
  type Arm = { road: Road; ang: number; into: Lane[]; out: Lane[] };
  const arms: Arm[] = [];
  for (const road of list) for (const end of ['from', 'to'] as const) {
    if (road[end] !== id) continue;
    const [a, b] = end === 'from' ? [road.points[0], road.points[1]] : [road.points.at(-1)!, road.points.at(-2)!];
    const arrive = end === 'to' ? 'forward' : 'backward';
    arms.push({ road, ang: Math.atan2(b[1] - a[1], b[0] - a[0]), into: road.lanes.filter((l) => l.direction === arrive), out: road.lanes.filter((l) => l.direction !== arrive) });
  }
  const hasMotor = arms.some((a) => a.road.class === 'motorway'), hasRoad = arms.some((a) => a.road.class !== 'motorway');
  const only = (c: RoadClass) => arms.every((a) => a.road.class === c);
  const kind: Junction['kind'] = arms.length === 1 ? 'terminus' : hasMotor && hasRoad ? 'interchange' : arms.length === 2 ? 'join' : hasMotor ? 'motorway-junction'
    : arms.some((a) => a.road.class === 'city') ? 'signals' : arms.length >= 4 || only('primary') ? 'roundabout' : 'priority';
  const links: LaneLink[] = [];
  const speed = (r: Road, s: Road) => Math.min(r.speedKmh, s.speedKmh);
  for (const A of arms) for (const B of arms) {
    if (A === B) { if (arms.length === 1) links.push({ from: A.into[0].id, to: A.out[0].id, turn: 'u-turn', ramp: false, speedKmh: 15 }); continue; }
    // Bearing change from travelling in along A to travelling out along B; positive is right (z points south).
    const bend = ((B.ang - (A.ang + Math.PI)) % (2 * Math.PI) + 3 * Math.PI) % (2 * Math.PI) - Math.PI;
    const turn: LaneLink['turn'] = arms.length === 2 || Math.abs(bend) < 0.6 ? 'straight' : bend > 0 ? 'right' : 'left';
    const mixed = (A.road.class === 'motorway') !== (B.road.class === 'motorway');
    if (mixed || (hasMotor && A.road.class === 'motorway' && turn !== 'straight')) links.push({ from: A.into.at(-1)!.id, to: B.out.at(-1)!.id, turn, ramp: true, speedKmh: 60 });
    else if (turn === 'straight') for (let k = 0; k < Math.max(A.into.length, B.out.length); k++) links.push({ from: A.into[Math.min(k, A.into.length - 1)].id, to: B.out[Math.min(k, B.out.length - 1)].id, turn, ramp: false, speedKmh: speed(A.road, B.road) });
    else links.push({ from: (turn === 'right' ? A.into.at(-1)! : A.into[0]).id, to: (turn === 'right' ? B.out.at(-1)! : B.out[0]).id, turn, ramp: false, speedKmh: 30 });
  }
  const top = Math.max(...arms.map((a) => rank[a.road.class]));
  const pos = motorPos.get(n) ?? roadPos.get(n)!;
  junctions.push({ id, kind, at: p2(pos), roads: list.map((r) => r.id), priorityRoads: kind === 'priority' || kind === 'join' ? list.filter((r) => rank[r.class] === top).map((r) => r.id) : [], links });
}
for (const c of cities) c.junction = `j${centre(c.id)}`;
for (const v of villages) v.junction = `j${villageNode.get(v.id)}`;
for (const a of airports) a.junction = `j${airportGate.get(a.code)}`;

// ---------- Railway lines and stations
const railStop = new Set(cities.map((c) => centre(c.id) + N + 1));
const stations: Station[] = cities.map((c) => ({ id: `station-${c.id}`, name: `${c.name} Central`, at: p2(railPos.get(centre(c.id) + N + 1)!), kind: 'city', place: c.id }));
for (const v of villages) {
  let best = 3_600, n = -1;
  for (const [k, p] of railPos) { const d = far(p, v.at); if (d < best) { best = d; n = k; } }
  if (n < 0 || rail.degree(n) !== 2) continue;
  stations.push({ id: `station-${v.id}`, name: v.name, at: p2(railPos.get(n)!), kind: 'village', place: v.id });
}
const railways: Railway[] = rail.chains((n) => rail.degree(n) !== 2 || railStop.has(n)).map(({ nodes, data }, k) => {
  const points = nodes.map((n): P3 => [...p2(railPos.get(n)!), r1(railY.get(n)!)]);
  let len = 0;
  for (let i = 1; i < points.length; i++) len += far(points[i - 1], points[i]);
  return { id: `rail${k + 1}`, name: data, points, lengthM: Math.round(len), tracks: 2, speedKmh: 200, structures: structures(points, ground), from: `rn${nodes[0]}`, to: `rn${nodes.at(-1)}` };
});

// ---------- Rivers
const spare = new Set([...RIVER_NAMES, ...LAKE_NAMES.map((n) => n.slice(5))]);
const spareName = (): string => {
  const name = NAME_START[Math.floor(rnd() * NAME_START.length)] + ['en', 'ow', 'a', 'eth', 'in'][Math.floor(rnd() * 5)];
  return spare.has(name) ? spareName() : (spare.add(name), name);
};
const rivers = water.rivers.map((r, k) => {
  let pts = r.cells.map(at);
  for (let s = 0; s < 4; s++) pts = pts.map((p, i) => (i === 0 || i === pts.length - 1 ? p : [(pts[i - 1][0] + 2 * p[0] + pts[i + 1][0]) / 4, (pts[i - 1][1] + 2 * p[1] + pts[i + 1][1]) / 4]));
  let len = 0;
  for (let i = 1; i < pts.length; i++) len += far(pts[i - 1], pts[i]);
  return { id: `river${k + 1}`, name: `River ${RIVER_NAMES[k] ?? spareName()}`, points: pts.map(p2), widths: r.area.map((a) => Math.round(6 + Math.sqrt(a) * 1.9)), lengthM: Math.round(len), joins: r.joins < 0 ? null : `river${r.joins + 1}` };
});

// ---------- Crossings
const lines = (l: { id: string; points: P3[] }[]) => l.map((r) => ({ points: r.points, tag: r.id }));
const motorRoads = roadList.filter((r) => r.class === 'motorway'), otherRoads = roadList.filter((r) => r.class !== 'motorway');
const byId = new Map(roadList.map((r) => [r.id, r]));
const riverLines = rivers.map((r) => ({ points: r.points, tag: r.id }));
const joined = junctions.filter((j) => j.kind === 'interchange').map((j) => j.at);
const crossings: Crossing[] = [
  ...intersections(lines(otherRoads), lines(motorRoads)).filter((c) => !joined.some((j) => far(j, c.at) < 200)).map((c): Crossing => ({ kind: 'road-over-road', at: p2(c.at), a: c.a, b: c.b })),
  ...intersections(lines(railways), lines(roadList)).map((c): Crossing => ({ kind: byId.get(c.b)!.class === 'secondary' ? 'level-crossing' : 'rail-bridge', at: p2(c.at), a: c.a, b: c.b })),
  ...intersections([...lines(roadList), ...lines(railways)], riverLines).map((c): Crossing => ({ kind: 'river-bridge', at: p2(c.at), a: c.a, b: c.b })),
];

// ---------- Outlines, output
const coastline = contour((i) => (ocean[i] ? Math.min(-0.5, h[i]) : Math.max(h[i], 1)), 0, 60).map((l) => l.map(p2));
const lakes = water.lakeLevel.slice(1).map((lv, k) => {
  const outline = contour((i) => (lake[i] === k + 1 ? 1 : 0), 0.5, 1)[0] ?? [];
  const smooth = outline.map((p, i, l): P2 => { const a = l[(i + l.length - 1) % l.length], b = l[(i + 1) % l.length]; return p2([(a[0] + 2 * p[0] + b[0]) / 4, (a[1] + 2 * p[1] + b[1]) / 4]); });
  return { id: `lake${k + 1}`, name: LAKE_NAMES[k] ?? `Lake ${spareName()}`, level: lv, outline: smooth };
}).filter((l) => l.outline.length > 0);
const mountains = RANGES.map((r) => {
  let top = -1;
  for (let i = 0; i < N * N; i++) { const p = at(i); if (r.ridge.some((q) => far([q[0] * 1000, q[1] * 1000], p) < r.width * 1000) && (top < 0 || h[i] > h[top])) top = i; }
  return { name: r.name, ridge: r.ridge.map((p): P2 => [p[0] * 1000, p[1] * 1000]), widthM: r.width * 1000, peak: { at: at(top), height: Math.round(h[top]) } };
});
const map: WorldMap = {
  version: 1, seed: SEED, sizeM: MAP_SIZE, drivingSide: 'right', elevation: { file: 'elevation.bin', nodes: N, spacingM: STEP },
  coastline, lakes, mountains, rivers, cities, villages, airports, roads: roadList, junctions, railways, stations, crossings,
};
mkdirSync('map', { recursive: true });
writeFileSync('map/map.json', JSON.stringify(map));
writeFileSync('map/elevation.bin', new Int16Array(h.map(Math.round)));
writeFileSync('map/map.svg', render(map, (i) => surface(i), (i) => (ocean[i] ? 1 : lake[i] ? 2 : 0)));
log('written');
const km = (l: { lengthM: number }[]) => Math.round(l.reduce((s, r) => s + r.lengthM, 0) / 1000);
const count = <T extends { kind: string }>(l: T[]) => l.reduce<Record<string, number>>((o, j) => { o[j.kind] = (o[j.kind] ?? 0) + 1; return o; }, {});
console.log({ problems, km: Object.fromEntries((['motorway', 'primary', 'secondary', 'city'] as const).map((c) => [c, km(roadList.filter((r) => r.class === c))])), railKm: km(railways), roads: roadList.length, lanes: roadList.reduce((s, r) => s + r.lanes.length, 0), junctions: count(junctions), crossings: count(crossings), peaks: mountains.map((m) => m.peak.height), stations: stations.length, islands: coastline.length });
