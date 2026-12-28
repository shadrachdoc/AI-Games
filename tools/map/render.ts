import { deflateSync } from 'node:zlib';
import type { P2, P3, RoadClass, WorldMap } from '../../src/map/types.ts';
import { N } from './land.ts';

function png(w: number, hgt: number, rgb: Uint8Array): Buffer {
  const crcOf = (b: Buffer) => { let c = ~0; for (const v of b) { c ^= v; for (let k = 0; k < 8; k++) c = (c >>> 1) ^ (c & 1 ? 0xedb88320 : 0); } return ~c >>> 0; };
  const chunk = (type: string, data: Buffer) => { const body = Buffer.concat([Buffer.from(type), data]), o = Buffer.alloc(body.length + 8); o.writeUInt32BE(data.length, 0); body.copy(o, 4); o.writeUInt32BE(crcOf(body), body.length + 4); return o; };
  const head = Buffer.alloc(13); head.writeUInt32BE(w, 0); head.writeUInt32BE(hgt, 4); head[8] = 8; head[9] = 2;
  const raw = Buffer.alloc((w * 3 + 1) * hgt);
  for (let y = 0; y < hgt; y++) raw.set(rgb.subarray(y * w * 3, (y + 1) * w * 3), y * (w * 3 + 1) + 1);
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', head), chunk('IDAT', deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}

const RAMP: [number, number[]][] = [[0, [206, 219, 178]], [150, [218, 226, 186]], [400, [231, 223, 180]], [800, [214, 194, 150]], [1400, [186, 163, 132]], [2000, [196, 188, 180]], [2600, [250, 250, 250]]];
const STYLE: Record<RoadClass, [string, number, string, number]> = { motorway: ['#1f4fa3', 1.9, '#5b8fe0', 1.15], primary: ['#8a3d12', 1.15, '#f08a3c', 0.7], secondary: ['#5f5642', 0.8, '#fff6c8', 0.4], city: ['#555', 0.3, '#555', 0.3] };
const FONT = "font-family='Segoe UI, Arial, sans-serif'";

export function render(map: WorldMap, height: (i: number) => number, wet: (i: number) => number): string {
  const rgb = new Uint8Array(N * N * 3);
  for (let i = 0; i < N * N; i++) {
    let c: number[];
    if (wet(i) === 1) { const t = Math.min(1, -height(i) / 200); c = [158 - 50 * t, 200 - 42 * t, 222 - 26 * t]; }
    else if (wet(i) === 2) c = [140, 188, 216];
    else {
      const h = height(i), k = Math.max(1, RAMP.findIndex((r) => r[0] > h) === -1 ? RAMP.length - 1 : RAMP.findIndex((r) => r[0] > h));
      const [a, b] = [RAMP[k - 1], RAMP[k]], t = Math.min(1, Math.max(0, (h - a[0]) / (b[0] - a[0])));
      const e = i % N < N - 1 && !wet(i + 1) ? i + 1 : i, s = i + N < N * N && !wet(i + N) ? i + N : i;
      const shade = Math.min(1.2, Math.max(0.55, 1 + (height(e) - h) * 0.0028 + (height(s) - h) * 0.0028));
      c = a[1].map((v, q) => (v + (b[1][q] - v) * t) * shade);
    }
    for (let q = 0; q < 3; q++) rgb[i * 3 + q] = Math.min(255, c[q]);
  }
  const X = (v: number) => (v / 1000 + 250).toFixed(2);
  const path = (p: readonly (P2 | P3)[], close = false) => `M${p.map((q) => `${X(q[0])} ${X(q[1])}`).join('L')}${close ? 'Z' : ''}`;
  const out: string[] = [];
  const line = (d: string, color: string, width: number, extra = '') => out.push(`<path d='${d}' fill='none' stroke='${color}' stroke-width='${width}' stroke-linejoin='round' stroke-linecap='round' ${extra}/>`);
  const text = (x: number, y: number, s: string, size: number, extra = '') => `<text x='${x.toFixed(2)}' y='${y.toFixed(2)}' font-size='${size}' ${extra}>${s}</text>`;
  const HALO = "stroke='#fff' stroke-width='0.9' stroke-opacity='0.85' paint-order='stroke' stroke-linejoin='round'";

  out.push(`<image x='-0.25' y='-0.25' width='500.5' height='500.5' preserveAspectRatio='none' href='data:image/png;base64,${png(N, N, rgb).toString('base64')}'/>`);
  for (let k = 50; k < 500; k += 50) out.push(`<path d='M${k} 0V500M0 ${k}H500' stroke='#234' stroke-opacity='0.13' stroke-width='0.25'/>`);
  out.push(`<path d='${map.coastline.map((l) => path(l, true)).join('')}' fill='none' stroke='#2d6180' stroke-width='0.6'/>`);
  for (const l of map.lakes) out.push(`<path d='${path(l.outline, true)}' fill='#8cbcd8' stroke='#3b7ea3' stroke-width='0.35'/>`);
  for (const r of map.rivers) for (let i = 0; i < r.points.length - 1; i += 12) line(path(r.points.slice(i, i + 13)), '#3b86b5', 0.3 + r.widths[i] / 130);
  out.push(`<clipPath id='land'><path d='${map.coastline.map((l) => path(l, true)).join('')}'/></clipPath>`);
  for (const c of map.cities) out.push(`<circle clip-path='url(#land)' cx='${X(c.at[0])}' cy='${X(c.at[1])}' r='${c.radius / 1000}' fill='#d9a7a0' fill-opacity='0.85' stroke='#8d3b34' stroke-width='0.4'/>`);
  for (const pass of [0, 2]) for (const cls of ['secondary', 'primary', 'motorway'] as const) line(map.roads.filter((r) => r.class === cls).map((r) => path(r.points)).join(''), STYLE[cls][pass] as string, STYLE[cls][pass + 1] as number);
  line(map.roads.filter((r) => r.class === 'city').map((r) => path(r.points)).join(''), '#6b3a35', 0.28);
  const rail = map.railways.map((r) => path(r.points)).join('');
  line(rail, '#222', 1.15); line(rail, '#fff', 0.65, "stroke-dasharray='2.4 2.4' style='stroke-linecap:butt'");
  for (const j of map.junctions) if (j.kind === 'interchange' || j.kind === 'motorway-junction') out.push(`<circle cx='${X(j.at[0])}' cy='${X(j.at[1])}' r='0.85' fill='#fff' stroke='#1f4fa3' stroke-width='0.4'/>`);
  for (const s of map.stations) out.push(`<rect x='${+X(s.at[0]) - 0.9}' y='${+X(s.at[1]) - 0.9}' width='1.8' height='1.8' fill='#fff' stroke='#111' stroke-width='0.5'/>`);
  for (const a of map.airports) {
    out.push(`<g transform='translate(${X(a.at[0])} ${X(a.at[1])}) rotate(${a.heading})'><rect x='${-a.widthM / 2000}' y='${-a.lengthM / 2000}' width='${a.widthM / 1000}' height='${a.lengthM / 1000}' fill='#c9c3dd' stroke='#4b3b86' stroke-width='0.4'/></g>`);
    for (const r of a.runways) line(path([r.from, r.to]), '#2b2350', 0.45);
  }

  // Labels, most important first; each takes the first spot that hits nothing already placed.
  const boxes: number[][] = [];
  const labels: string[] = [];
  const free = (b: number[]) => b[0] > 1 && b[1] > 1 && b[2] < 499 && b[3] < 499 && !boxes.some((o) => b[0] < o[2] && b[2] > o[0] && b[1] < o[3] && b[3] > o[1]);
  const place = (x: number, y: number, r: number, s: string, size: number, extra: string, must = false) => {
    const w = s.length * size * 0.56, spots = [[r + 1, size * 0.35], [-r - 1 - w, size * 0.35], [-w / 2, -r - 1.2], [-w / 2, r + size], [r, -r - 0.5], [r, r + size], [-w - r, -r - 0.5], [-w - r, r + size]];
    const at = spots.map(([dx, dy]) => [x + dx, y + dy]).find(([a, b]) => free([a, b - size * 0.85, a + w, b + size * 0.25])) ?? (must ? [x + r + 1, y] : null);
    if (!at) return;
    boxes.push([at[0], at[1] - size * 0.85, at[0] + w, at[1] + size * 0.25]);
    labels.push(text(at[0], at[1], s, size, extra));
  };
  const K = (p: P2) => [+X(p[0]), +X(p[1])];
  for (const c of map.cities) { const [x, y] = K(c.at); boxes.push([x - 5, y - 5, x + 5, y + 5]); }
  for (const a of map.airports) { const [x, y] = K(a.at); boxes.push([x - 3, y - 3, x + 3, y + 3]); }
  for (const v of map.villages) { const [x, y] = K(v.at); labels.push(`<circle cx='${x}' cy='${y}' r='1.15' fill='#fff' stroke='#222' stroke-width='0.5'/>`); boxes.push([x - 1.2, y - 1.2, x + 1.2, y + 1.2]); }
  for (const c of map.cities) { const [x, y] = K(c.at); place(x, y, c.radius / 1000 + 3, c.name, 8.5, `font-weight='700' fill='#4c120d' ${HALO}`, true); }
  for (const a of map.airports) { const [x, y] = K(a.at); place(x, y, 3, `✈ ${a.code}`, 4.6, `font-weight='700' fill='#4b3b86' ${HALO}`, true); }
  for (const m of map.mountains) {
    const [px, py] = K(m.peak.at);
    labels.push(`<path d='M${px} ${py - 1.8}l1.7 3h-3.4Z' fill='#3d2a1c'/>`);
    place(px, py, 2, `${m.peak.height.toLocaleString('en-US')} m`, 3.4, `fill='#3d2a1c' ${HALO}`, true);
    const [x, y] = K(m.ridge[m.ridge.length >> 1]);
    place(x, y, 4, m.name, 5.4, `font-style='italic' font-weight='600' fill='#5b3c22' letter-spacing='0.3' ${HALO}`, true);
  }
  for (const ref of ['M1', 'M2', 'M3']) {
    const own = map.roads.filter((r) => r.ref === ref).toSorted((a, b) => b.lengthM - a.lengthM).slice(0, ref === 'M1' ? 2 : 1);
    for (const r of own) { const [x, y] = K([r.points[r.points.length >> 1][0], r.points[r.points.length >> 1][1]]); boxes.push([x - 4, y - 3, x + 4, y + 3]); labels.push(`<rect x='${x - 3.8}' y='${y - 2.5}' width='7.6' height='5' rx='1' fill='#1f4fa3' stroke='#fff' stroke-width='0.4'/>${text(x, y + 1.35, ref, 3.9, "fill='#fff' font-weight='700' text-anchor='middle'")}`); }
  }
  for (const v of map.villages) { const [x, y] = K(v.at); place(x, y, 1.2, v.name, 3.3, `fill='#1c1c1c' ${HALO}`); }
  for (const l of map.lakes) { const c = l.outline.reduce((s, p) => [s[0] + p[0] / l.outline.length, s[1] + p[1] / l.outline.length], [0, 0]); const [x, y] = K(c as P2); place(x, y, 1, l.name, 3.1, `font-style='italic' fill='#1d5a80' ${HALO}`); }
  for (const r of map.rivers.toSorted((a, b) => b.lengthM - a.lengthM).slice(0, 14)) { const [x, y] = K(r.points[Math.floor(r.points.length * 0.6)]); place(x, y, 1, r.name, 3.1, `font-style='italic' fill='#1d5a80' ${HALO}`); }

  // Frame, scale bar, legend
  const frame: string[] = [];
  for (let k = 0; k <= 500; k += 50) { frame.push(text(k, -2.5, `${k - 250}`, 3.4, "text-anchor='middle' fill='#445'"), text(-2.5, k + 1.2, `${k - 250}`, 3.4, "text-anchor='end' fill='#445'")); }
  const bar = `<g transform='translate(12 478)'><rect x='-5' y='-9' width='118' height='23' rx='2' fill='#fff' fill-opacity='0.88'/>${[0, 25, 50, 75].map((k, i) => `<rect x='${k}' y='0' width='25' height='3' fill='${i % 2 ? '#fff' : '#111'}' stroke='#111' stroke-width='0.4'/>`).join('')}${[0, 25, 50, 75, 100].map((k) => text(k, -2, String(k), 4, "text-anchor='middle'")).join('')}${text(50, 9.5, 'kilometres', 4, "text-anchor='middle'")}</g>`;
  const north = `<g transform='translate(484 20)'><circle r='10' fill='#fff' fill-opacity='0.88'/><path d='M0 -7L3.4 5L0 2.6L-3.4 5Z' fill='#111'/>${text(0, 9.2, 'N', 4, "text-anchor='middle' font-weight='700'")}</g>`;
  const total = (c: RoadClass) => Math.round(map.roads.filter((r) => r.class === c).reduce((s, r) => s + r.lengthM, 0) / 1000).toLocaleString('en-US');
  const railKm = Math.round(map.railways.reduce((s, r) => s + r.lengthM, 0) / 1000).toLocaleString('en-US');
  let y = 6;
  const key: string[] = [];
  const row = (symbol: string, name: string, note: string) => { key.push(`<g transform='translate(0 ${y})'>${symbol}${text(20, 0, name, 4.4, "font-weight='600'")}${text(20, 4.6, note, 3.5, "fill='#556'")}</g>`); y += 12.5; };
  const sw = (cls: RoadClass) => `<path d='M0 0H15' stroke='${STYLE[cls][0]}' stroke-width='${STYLE[cls][1] * 1.3}'/><path d='M0 0H15' stroke='${STYLE[cls][2]}' stroke-width='${STYLE[cls][3] * 1.3}'/>`;
  row(sw('motorway'), 'Motorway', `${total('motorway')} km · 2-3 lanes each way · 120 km/h`);
  row("<circle cx='7' cy='0' r='1.6' fill='#fff' stroke='#1f4fa3' stroke-width='0.7'/>", 'Motorway interchange', 'the only places to join or leave');
  row(sw('primary'), 'Main road (A)', `${total('primary')} km · 1-2 lanes each way · 90 km/h`);
  row(sw('secondary'), 'Small road (B)', `${total('secondary')} km · 1 lane each way · 70 km/h`);
  row("<path d='M0 0H15M4 -3V3M11 -3V3' stroke='#6b3a35' stroke-width='0.6'/>", 'City main street', `${total('city')} km · 2 lanes each way · 50 km/h`);
  row("<path d='M0 0H15' stroke='#222' stroke-width='1.7'/><path d='M0 0H15' stroke='#fff' stroke-width='1' stroke-dasharray='2.4 2.4'/>", 'Railway', `${railKm} km · twin track · 200 km/h`);
  row("<rect x='5.5' y='-1.6' width='3.2' height='3.2' fill='#fff' stroke='#111' stroke-width='0.7'/>", 'Station', `${map.stations.length} stations`);
  row("<circle cx='7' cy='0' r='4.5' fill='#d9a7a0' stroke='#8d3b34' stroke-width='0.5'/>", 'City', `${map.cities.length} cities`);
  row("<circle cx='7' cy='0' r='1.6' fill='#fff' stroke='#222' stroke-width='0.7'/>", 'Village', `${map.villages.length} villages`);
  row("<rect x='4' y='-4' width='6' height='8' fill='#c9c3dd' stroke='#4b3b86' stroke-width='0.5'/><path d='M7 -3V3' stroke='#2b2350' stroke-width='0.7'/>", 'Airport', 'one near each city');
  row("<path d='M0 1Q4 -4 8 0T15 -1' fill='none' stroke='#3b86b5' stroke-width='1.2'/>", 'River', `${map.rivers.length} rivers, ${map.lakes.length} lakes`);
  y += 2;
  key.push(text(0, y, 'Land height (m)', 4.4, "font-weight='600'"));
  RAMP.slice(0, -1).concat([RAMP.at(-1)!]).forEach(([v, c], i) => key.push(`<rect x='${i * 13}' y='${y + 3}' width='13' height='5' fill='rgb(${c})' stroke='#777' stroke-width='0.2'/>${text(i * 13 + 6.5, y + 12, String(v), 3.2, "text-anchor='middle' fill='#556'")}`));
  y += 28;
  for (const c of map.cities) { key.push(text(0, y, c.name, 5, "font-weight='700' fill='#4c120d'"), text(0, y + 5, c.role, 3.7, "fill='#445'"), text(0, y + 9.6, `${c.population.toLocaleString('en-US')} people · ${map.airports.find((a) => a.city === c.id)!.name} (${map.airports.find((a) => a.city === c.id)!.code})`, 3.3, "fill='#667'")); y += 18; }
  key.push(text(0, 494, 'Grid squares are 50 km. Edge numbers are km from the', 3.3, "fill='#667'"), text(0, 498.5, 'centre: × 1000 for teleport X and Z.', 3.3, "fill='#667'"));

  return `<svg xmlns='http://www.w3.org/2000/svg' viewBox='-14 -26 632 534' ${FONT}><rect x='-14' y='-26' width='632' height='534' fill='#f7f6f2'/>${text(0, -12, 'World plan', 10, "font-weight='700' fill='#1b2530'")}${text(56, -12, '500 × 500 km · 2D plan for approval', 5, "fill='#556'")}<svg x='0' y='0' width='500' height='500' viewBox='0 0 500 500'>${out.join('')}${labels.join('')}${bar}${north}</svg><rect width='500' height='500' fill='none' stroke='#223' stroke-width='0.6'/>${frame.join('')}<g transform='translate(511 4)'>${key.join('')}</g></svg>`;
}
