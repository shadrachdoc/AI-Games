import type { WorldMap } from '../map/types.ts';
import { DETAILED } from '../street/dress.ts';
import { LOT } from '../world/terrain.ts';
import { type Line, lines, pads, TUNNEL, typesOf } from '../world/lines.ts';

export interface Place {
  group: string;
  name: string;
  x: number;
  z: number;
  /** Metres above the ground or sea. */
  above: number;
  /** Exact height, for places inside or under something. */
  y?: number;
  yaw: number;
  pitch: number;
}

/** A viewpoint `back` metres along a line before sample `i`, looking the way it runs. */
function beside(line: Line, i: number, back: number, side: number): Pick<Place, 'x' | 'z' | 'yaw'> {
  const [tx, tz] = [line.tx[i], line.tz[i]];
  const x = line.x[i] - tx * back - tz * side;
  const z = line.z[i] - tz * back + tx * side;
  return { x, z, yaw: Math.atan2(x - line.x[i], z - line.z[i]) };
}

function routePlaces(map: WorldMap): Place[] {
  const group = 'Roads and railway';
  const out: Place[] = [];
  const byId = new Map(lines.map((l) => [l.id, l]));
  const nearest = (l: Line, p: readonly number[]) => {
    let best = 0;
    for (let i = 1; i < l.x.length; i++) if (Math.hypot(l.x[i] - p[0], l.z[i] - p[1]) < Math.hypot(l.x[best] - p[0], l.z[best] - p[1])) best = i;
    return best;
  };
  const motorwayAt = (id: string) => map.roads.find((r) => r.class === 'motorway' && (r.from === id || r.to === id))!;
  const spot = (name: string, l: Line, p: readonly number[], back: number, side: number, above: number, pitch: number) =>
    out.push({ group, name, ...beside(l, nearest(l, p), back, side), above, pitch });

  const fork = map.junctions.find((j) => j.kind === 'motorway-junction');
  if (fork) spot('Motorway fork', byId.get(motorwayAt(fork.id).id)!, fork.at, 100, 700, 380, -0.45);
  const open = map.junctions.find((j) => j.kind === 'interchange' && !map.cities.some((c) => Math.hypot(c.at[0] - j.at[0], c.at[1] - j.at[1]) < c.radius + 8_000));
  if (open) spot('Motorway interchange', byId.get(motorwayAt(open.id).id)!, open.at, 330, 260, 170, -0.4);
  const width = (id: string) => Math.max(...map.rivers.find((r) => r.id === id)!.widths);
  const bridges = map.crossings.filter((c) => c.kind === 'river-bridge').sort((a, b) => width(b.b) - width(a.b));
  const road = bridges.find((c) => byId.get(c.a)?.group === 'motorway');
  if (road) spot('Motorway river bridge', byId.get(road.a)!, road.at, 260, 190, 60, -0.15);
  const rail = bridges.find((c) => byId.get(c.a)?.group === 'rail');
  if (rail) spot('Railway river bridge', byId.get(rail.a)!, rail.at, 240, 160, 50, -0.15);
  for (const [name, kind] of [['Motorway tunnel', 'motorway'], ['Railway tunnel', 'rail']] as const) {
    let longest = 0;
    let at: [Line, number] | null = null;
    for (const l of lines) {
      if (l.group !== kind) continue;
      const type = typesOf(l);
      for (let i = 0; i < type.length; i++) {
        if (type[i] !== TUNNEL || type[i - 1] === TUNNEL) continue;
        let k = i;
        while (type[k + 1] === TUNNEL) k++;
        if (k - i > longest) [longest, at] = [k - i, [l, i]];
      }
    }
    if (at) out.push({ group, name, ...beside(at[0], at[1], 110, 0), above: 0, y: at[0].y[Math.max(0, at[1] - 4)] + 9, pitch: 0 });
  }
  const level = map.crossings.find((c) => {
    const [a, b] = [byId.get(c.a), byId.get(c.b)];
    return c.kind === 'level-crossing' && a && b && Math.abs(a.y[nearest(a, c.at)] - b.y[nearest(b, c.at)]) < 1.5;
  });
  if (level) spot('Level crossing', byId.get(level.a)!, level.at, 90, 50, 25, -0.2);
  const round = pads.find((p) => p.kind === 'roundabout');
  if (round) out.push({ group, name: 'Roundabout', x: round.x + 50, z: round.z + 100, above: 45, yaw: 0.46, pitch: -0.4 });
  for (const s of map.stations.filter((q) => q.kind === 'city')) {
    const l = byId.get(map.railways.find((r) => Math.hypot(r.points[0][0] - s.at[0], r.points[0][1] - s.at[1]) < 50)?.id ?? '');
    if (l) out.push({ group, name: s.name, ...beside(l, 6, 230, 40), above: 0, y: l.y[3] + 75, pitch: -0.3 });
  }
  return out;
}

/** Everything on the map plan worth jumping to, cities first. */
export function listPlaces(map: WorldMap): Place[] {
  const at = (group: string, name: string, p: readonly number[], above: number, pitch = -0.2): Place =>
    ({ group, name, x: p[0], z: p[1], above, yaw: 0.46, pitch });
  const middle = (l: readonly (readonly number[])[]) =>
    [0, 1].map((k) => (Math.min(...l.map((p) => p[k])) + Math.max(...l.map((p) => p[k]))) / 2);
  const [gx, gz] = DETAILED[0];
  return [
    ...map.cities.slice(0, 1).map((c) => at('Cities', c.name, [c.at[0] + 900, c.at[1] + 1_800], 300, -0.14)),
    // Across the street from it, on the sunny side.
    { group: 'Cities', name: 'Detailed block', x: (gx + 0.72) * LOT, z: (gz + 1) * LOT + 6, above: 1.8, yaw: 0.75, pitch: 0.08 },
    ...map.cities.slice(1).map((c) => at('Cities', c.name, [c.at[0] + 900, c.at[1] + 1_800], 300, -0.14)),
    ...routePlaces(map),
    // Stand back from each summit, looking at it.
    ...map.mountains.map((m) => at('Mountains', m.name, [m.peak.at[0] + 2_200, m.peak.at[1] + 4_400], 500, 0.02)),
    ...map.airports.map((a) => at('Airport sites', a.name, [a.at[0] + 900, a.at[1] + 1_800], 250)),
    ...map.lakes.slice(0, 10).map((l) => at('Lakes', l.name, middle(l.outline), 250)),
    ...map.rivers.slice(0, 8).map((r) => at('Rivers', r.name, r.points[Math.floor(r.points.length * 0.8)], 160)),
    ...map.villages.map((v) => at('Village sites', v.name, v.at, 120)).sort((a, b) => a.name.localeCompare(b.name)),
  ];
}
