import type { WorldMap } from '../map/types.ts';

export interface Place {
  group: string;
  name: string;
  x: number;
  z: number;
  /** Metres above the ground or sea. */
  above: number;
  yaw: number;
  pitch: number;
}

/** Everything on the map plan worth jumping to, cities first. */
export function listPlaces(map: WorldMap): Place[] {
  const at = (group: string, name: string, p: readonly number[], above: number, pitch = -0.2): Place =>
    ({ group, name, x: p[0], z: p[1], above, yaw: 0.46, pitch });
  const middle = (l: readonly (readonly number[])[]) =>
    [0, 1].map((k) => (Math.min(...l.map((p) => p[k])) + Math.max(...l.map((p) => p[k]))) / 2);
  return [
    ...map.cities.map((c) => at('Cities', c.name, [c.at[0] + 900, c.at[1] + 1_800], 300, -0.14)),
    // Stand back from each summit, looking at it.
    ...map.mountains.map((m) => at('Mountains', m.name, [m.peak.at[0] + 2_200, m.peak.at[1] + 4_400], 500, 0.02)),
    ...map.airports.map((a) => at('Airport sites', a.name, [a.at[0] + 900, a.at[1] + 1_800], 250)),
    ...map.lakes.slice(0, 10).map((l) => at('Lakes', l.name, middle(l.outline), 250)),
    ...map.rivers.slice(0, 8).map((r) => at('Rivers', r.name, r.points[Math.floor(r.points.length * 0.8)], 160)),
    ...map.villages.map((v) => at('Village sites', v.name, v.at, 120)).sort((a, b) => a.name.localeCompare(b.name)),
  ];
}
