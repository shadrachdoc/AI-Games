import { type Flat, nextTurn, progress, type Route, Routes } from '../map/route.ts';
import type { WorldMap } from '../map/types.ts';
import { cityNear } from '../world/land.ts';
import { lines } from '../world/lines.ts';
import { isPaved, LOT } from '../world/terrain.ts';

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const SEA = '#26465c';
const STREET = '#76828a';
const ROADS: Record<string, [colour: string, wide: number]> = { motorway: ['#e9b45c', 3], primary: ['#f2efe6', 2.2], secondary: ['#c3c8ca', 1.5], city: ['#e4e6e6', 1.4] };
const WAY = '#c04bff';
/** Pictures of the small map a second. */
const EVERY = 80;

export interface Here { x: number; z: number; /** Where the view looks, as the yaw of the camera, and where the arrow points. */ yaw: number; heading: number; speed: number; others: { x: number; z: number; police: boolean }[] }
interface Goal { name: string; at: Flat; kind: 'city' | 'village' | 'airport' }
interface Box { x0: number; z0: number; x1: number; z1: number }

const km = (m: number) => (m < 950 ? `${Math.max(10, Math.round(m / 10) * 10)} m` : `${(m / 1000).toFixed(m < 9_950 ? 1 : 0)} km`);

/** The small map in the corner, the big one to choose a goal on, and the way there. */
export class MapView {
  route: Route | null = null;
  private readonly routes: Routes;
  private readonly small = $<HTMLCanvasElement>('minimap');
  private readonly big = $<HTMLCanvasElement>('bigmap');
  private readonly page = $('map');
  private readonly guide = $('guide');
  private readonly goals: Goal[];
  private readonly land: HTMLCanvasElement;
  private readonly size: number;
  private readonly roads: { line: (typeof lines)[number]; look: [string, number]; box: Box }[] = [];
  private readonly rivers: Flat[][];
  private here: Here = { x: 0, z: 0, yaw: 0, heading: 0, speed: 0, others: [] };
  private goal: Goal | null = null;
  private next = 0;
  private lost = 0;
  private zoom = 450;
  /** The big map: its middle, and metres to a pixel. */
  private view = { x: 0, z: 0, scale: 1 };
  private readonly distances: { goal: Goal; far: HTMLElement }[] = [];

  constructor(map: WorldMap, elevation: Int16Array) {
    this.routes = new Routes(map);
    this.size = map.sizeM;
    this.goals = [
      ...map.cities.map((c): Goal => ({ name: c.name, at: map.junctions.find((j) => j.id === c.junction)?.at ?? c.at, kind: 'city' })),
      ...map.airports.map((a): Goal => ({ name: a.name, at: map.junctions.find((j) => j.id === a.junction)?.at ?? a.at, kind: 'airport' })),
      ...map.villages.map((v): Goal => ({ name: v.name, at: v.at, kind: 'village' })),
    ];
    this.rivers = map.rivers.map((r) => r.points);
    const kinds = new Map(map.roads.map((r) => [r.id, r.class as string]));
    for (const line of lines) {
      if (line.kind === 'rail') continue;
      const look: [string, number] = line.kind === 'ramp' ? ['#c9a263', 1.6] : ROADS[kinds.get(line.id) ?? 'secondary'] ?? ROADS.secondary;
      const [xs, zs] = [Array.from(line.x), Array.from(line.z)];
      this.roads.push({ line, look, box: { x0: Math.min(...xs), x1: Math.max(...xs), z0: Math.min(...zs), z1: Math.max(...zs) } });
    }
    // Minor roads first, so that the big ones lie on top.
    this.roads.sort((a, b) => a.look[1] - b.look[1]);
    this.land = this.paintLand(map.elevation.nodes, elevation);

    const list = $('map-cities');
    for (const goal of this.goals.filter((g) => g.kind !== 'village')) {
      const button = document.createElement('button');
      button.type = 'button';
      const far = document.createElement('span');
      button.append(goal.name, far);
      button.addEventListener('click', () => this.go(goal));
      list.append(button);
      this.distances.push({ goal, far });
    }
    this.small.addEventListener('click', () => this.open());
    $('map-close').addEventListener('click', () => this.close());
    $('map-clear').addEventListener('click', () => {
      this.clear();
      this.paintBig();
    });
    window.addEventListener('keydown', (e) => { if (e.code === 'Escape' && this.shown) this.close(); });
    window.addEventListener('resize', () => { if (this.shown) this.paintBig(); });
    this.listen();
  }

  get shown(): boolean {
    return !this.page.hidden;
  }

  toggle(): void {
    if (this.shown) this.close();
    else this.open();
  }

  private open(): void {
    document.exitPointerLock();
    this.page.hidden = false;
    const { clientWidth: w, clientHeight: h } = this.big;
    // The whole land at first.
    this.view = { x: 0, z: 0, scale: (this.size * 1.02) / Math.min(w, h) };
    for (const { goal, far } of this.distances) far.textContent = km(Math.hypot(goal.at[0] - this.here.x, goal.at[1] - this.here.z));
    this.paintBig();
  }

  private close(): void {
    this.page.hidden = true;
    (document.activeElement as HTMLElement | null)?.blur();
  }

  /** Shows the way to a goal from where the player is. */
  private go(goal: Goal): void {
    this.goal = goal;
    this.find();
    $('map-note').textContent = this.route ? `${goal.name}: ${km(this.route.length)} by road. Follow the purple line.` : `No road leads to ${goal.name}.`;
    this.paintBig();
  }

  private find(): void {
    this.route = this.goal && this.routes.find([this.here.x, this.here.z], this.goal.at, this.goal.name);
    this.lost = 0;
  }

  private clear(): void {
    this.route = this.goal = null;
    this.guide.textContent = $('map-note').textContent = '';
  }

  private listen(): void {
    let from: { x: number; y: number; vx: number; vz: number; moved: boolean } | null = null;
    this.big.addEventListener('pointerdown', (e) => {
      this.big.setPointerCapture(e.pointerId);
      from = { x: e.offsetX, y: e.offsetY, vx: this.view.x, vz: this.view.z, moved: false };
    });
    this.big.addEventListener('pointermove', (e) => {
      if (!from) return;
      const [dx, dy] = [e.offsetX - from.x, e.offsetY - from.y];
      if (Math.hypot(dx, dy) > 5) from.moved = true;
      if (!from.moved) return;
      Object.assign(this.view, { x: from.vx - dx * this.view.scale, z: from.vz - dy * this.view.scale });
      this.paintBig();
    });
    this.big.addEventListener('pointerup', (e) => {
      if (from && !from.moved) this.pick(e.offsetX, e.offsetY);
      from = null;
    });
    this.big.addEventListener('wheel', (e) => {
      e.preventDefault();
      const { clientWidth: w, clientHeight: h } = this.big;
      const [x, z] = [this.view.x + (e.offsetX - w / 2) * this.view.scale, this.view.z + (e.offsetY - h / 2) * this.view.scale];
      const scale = Math.min((this.size * 1.3) / Math.min(w, h), Math.max(2, this.view.scale * (e.deltaY < 0 ? 0.77 : 1.3)));
      // What is under the mouse stays there.
      this.view = { scale, x: x - (e.offsetX - w / 2) * scale, z: z - (e.offsetY - h / 2) * scale };
      this.paintBig();
    }, { passive: false });
  }

  /** The place nearest to a click, or the very spot if there is none close by. */
  private pick(px: number, py: number): void {
    const { clientWidth: w, clientHeight: h } = this.big;
    const { x, z, scale } = this.view;
    const at: Flat = [x + (px - w / 2) * scale, z + (py - h / 2) * scale];
    let [best, least] = [null as Goal | null, Infinity];
    for (const g of this.goals) {
      if (g.kind === 'village' && !this.villages) continue;
      const d = Math.hypot(g.at[0] - at[0], g.at[1] - at[1]) / scale / (g.kind === 'city' ? 2 : 1);
      if (d < least) [least, best] = [d, g];
    }
    this.go(best && least < 16 ? best : { name: 'the chosen place', at, kind: 'village' });
  }

  private get villages(): boolean {
    return this.view.scale < 330;
  }

  /** The land as a picture, one dot for every point of the plan. */
  private paintLand(nodes: number, elevation: Int16Array): HTMLCanvasElement {
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = nodes;
    const g = canvas.getContext('2d')!;
    const image = g.createImageData(nodes, nodes);
    for (let i = 0; i < nodes * nodes; i++) {
      const h = elevation[i];
      // Lit from the north-west.
      const slope = i % nodes ? Math.max(-1, Math.min(1, (h - elevation[i - 1]) / 140)) : 0;
      const t = Math.min(1, Math.max(0, h / 1_800));
      const rgb = h <= 0 ? [38, 70, 92] : [58 + 78 * t, 84 + 38 * t, 56 + 60 * t].map((v) => v * (1 + slope * 0.3));
      image.data.set([...rgb, 255], i * 4);
    }
    g.putImageData(image, 0, 0);
    return canvas;
  }

  /** Every frame. */
  update(now: number, dt: number, here: Here): void {
    this.here = here;
    if (this.route) this.follow(dt);
    if (now < this.next) return;
    this.next = now + EVERY;
    this.paintSmall();
  }

  private follow(dt: number): void {
    const route = this.route!;
    const { s, off } = progress(route, [this.here.x, this.here.z]);
    this.lost = off > 90 ? this.lost + dt : 0;
    if (this.lost > 2.5) this.find();
    const left = route.length - s;
    if (left < 45 && off < 90) {
      this.clear();
      this.guide.textContent = `You have arrived: ${route.name}`;
      return;
    }
    const turn = nextTurn(route, s);
    const what = !turn ? `Straight on for ${km(Math.min(left, 3_000))}` : turn.in < 25 ? `Turn ${turn.left ? 'left' : 'right'} now` : `${turn.left ? '↰ Left' : '↱ Right'} in ${km(turn.in)}`;
    this.guide.textContent = `${what}\n${route.name} ${km(left)}`;
  }

  /** Draws roads, rivers and the way. `m` pixels to a metre. */
  private paint(g: CanvasRenderingContext2D, box: Box, m: number, thick: number): void {
    const out = (b: Box) => b.x1 < box.x0 || b.x0 > box.x1 || b.z1 < box.z0 || b.z0 > box.z1;
    const path = (points: Iterable<readonly [number, number]>) => {
      g.beginPath();
      for (const [x, z] of points) g.lineTo(x, z);
      g.stroke();
    };
    g.lineJoin = g.lineCap = 'round';
    g.strokeStyle = SEA;
    g.lineWidth = Math.max(60, 1.2 / m);
    for (const r of this.rivers) path(r);
    if (m > 0.05) this.paintStreets(g, box, m);
    for (const { line, look: [colour, wide], box: b } of this.roads) {
      if (out(b) || (m < 0.01 && line.kind === 'ramp')) continue;
      const step = Math.max(1, Math.floor(1.5 / m / 25));
      g.strokeStyle = colour;
      g.lineWidth = Math.max(m > 0.05 ? line.half * 2 : 0, (wide * thick) / m);
      g.beginPath();
      for (let i = 0; i < line.x.length; i += step) g.lineTo(line.x[i], line.z[i]);
      g.lineTo(line.x[line.x.length - 1], line.z[line.z.length - 1]);
      g.stroke();
    }
    if (!this.route) return;
    g.strokeStyle = WAY;
    g.lineWidth = (4.5 * thick) / m;
    path(this.route.points);
  }

  private paintStreets(g: CanvasRenderingContext2D, box: Box, m: number): void {
    if (!cityNear((box.x0 + box.x1) / 2, (box.z0 + box.z1) / 2)) return;
    g.strokeStyle = STREET;
    g.lineWidth = Math.max(11, 1.2 / m);
    g.beginPath();
    for (let x = Math.floor(box.x0 / LOT); x <= box.x1 / LOT; x++) {
      for (let z = Math.floor(box.z0 / LOT); z <= box.z1 / LOT; z++) {
        const [px, pz] = [x * LOT, z * LOT];
        if (isPaved(px + LOT / 2, pz)) { g.moveTo(px, pz); g.lineTo(px + LOT, pz); }
        if (isPaved(px, pz + LOT / 2)) { g.moveTo(px, pz); g.lineTo(px, pz + LOT); }
      }
    }
    g.stroke();
  }

  private paintSmall(): void {
    const { small, here } = this;
    const sharp = Math.min(2, window.devicePixelRatio);
    const [w, h] = [small.clientWidth, small.clientHeight];
    if (!w) return;
    if (small.width !== Math.round(w * sharp)) [small.width, small.height] = [Math.round(w * sharp), Math.round(h * sharp)];
    const g = small.getContext('2d')!;
    // Further out the faster one goes.
    this.zoom += (330 + Math.min(900, Math.abs(here.speed) * 16) - this.zoom) * 0.06;
    const m = w / this.zoom;
    g.setTransform(sharp, 0, 0, sharp, 0, 0);
    g.fillStyle = SEA;
    g.fillRect(0, 0, w, h);
    g.translate(w / 2, h * 0.64);
    // The way one looks is up.
    g.rotate(here.yaw);
    g.scale(m, m);
    g.translate(-here.x, -here.z);
    const reach = this.zoom * 0.9;
    const box = { x0: here.x - reach, x1: here.x + reach, z0: here.z - reach, z1: here.z + reach };
    const cell = this.size / (this.land.width - 1);
    g.drawImage(this.land, -this.size / 2 - cell / 2, -this.size / 2 - cell / 2, this.size + cell, this.size + cell);
    this.paint(g, box, m, 1);
    for (const o of here.others) {
      g.fillStyle = o.police ? (Math.floor(performance.now() / 250) % 2 ? '#ff3b30' : '#3b82ff') : '#ffffff';
      g.beginPath();
      g.arc(o.x, o.z, 5 / m, 0, Math.PI * 2);
      g.fill();
    }
    this.arrow(g, m, 1);
  }

  private arrow(g: CanvasRenderingContext2D, m: number, big: number): void {
    const { x, z, heading } = this.here;
    g.save();
    g.translate(x, z);
    g.rotate(Math.PI - heading);
    g.scale(big / m, big / m);
    g.beginPath();
    for (const [a, b] of [[0, -10], [7, 8], [0, 4], [-7, 8]]) g.lineTo(a, b);
    g.closePath();
    g.fillStyle = '#ffd54a';
    g.strokeStyle = '#10181e';
    g.lineWidth = 2;
    g.stroke();
    g.fill();
    g.restore();
  }

  private paintBig(): void {
    const { big } = this;
    const sharp = Math.min(2, window.devicePixelRatio);
    const [w, h] = [big.clientWidth, big.clientHeight];
    [big.width, big.height] = [Math.round(w * sharp), Math.round(h * sharp)];
    const g = big.getContext('2d')!;
    const { x, z, scale } = this.view;
    const m = 1 / scale;
    g.setTransform(sharp, 0, 0, sharp, 0, 0);
    g.fillStyle = SEA;
    g.fillRect(0, 0, w, h);
    g.translate(w / 2, h / 2);
    g.scale(m, m);
    g.translate(-x, -z);
    const cell = this.size / (this.land.width - 1);
    g.drawImage(this.land, -this.size / 2 - cell / 2, -this.size / 2 - cell / 2, this.size + cell, this.size + cell);
    this.paint(g, { x0: x - (w / 2) * scale, x1: x + (w / 2) * scale, z0: z - (h / 2) * scale, z1: z + (h / 2) * scale }, m, 0.75);
    this.arrow(g, m, 1.2);
    // Names last and always the same size.
    g.setTransform(sharp, 0, 0, sharp, 0, 0);
    g.textAlign = 'center';
    g.lineJoin = 'round';
    for (const { name, at, kind } of [...this.goals].reverse()) {
      if (kind === 'village' && !this.villages) continue;
      const [px, py] = [(at[0] - x) * m + w / 2, (at[1] - z) * m + h / 2];
      if (px < -80 || px > w + 80 || py < -20 || py > h + 20) continue;
      const chosen = this.goal?.name === name;
      g.beginPath();
      g.arc(px, py, kind === 'city' ? 8 : 4.5, 0, Math.PI * 2);
      g.fillStyle = chosen ? WAY : kind === 'city' ? '#ffffff' : kind === 'airport' ? '#8fd3ff' : '#dfe5e8';
      g.strokeStyle = '#10181e';
      g.lineWidth = 2;
      g.fill();
      g.stroke();
      g.font = kind === 'city' ? '700 17px system-ui, sans-serif' : '500 12px system-ui, sans-serif';
      g.lineWidth = 4;
      // Airports lie close to their cities: their names go below.
      const down = kind === 'airport' ? 18 : -12;
      g.strokeText(name, px, py + down);
      g.fillStyle = '#ffffff';
      g.fillText(name, px, py + down);
    }
  }
}
