import type * as THREE from 'three';
import type { FloatingOrigin } from '../engine/FloatingOrigin.ts';
import { CARS } from '../cars/models.ts';
import type { FlyCamera } from '../engine/FlyCamera.ts';
import type { Physics } from '../physics/Physics.ts';
import type { TileStreamer } from '../world/TileStreamer.ts';
import type { Place } from './places.ts';

const REFRESH_MS = 500;
const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const num = (v: number, digits = 0) =>
  v.toLocaleString('en-US', { minimumFractionDigits: digits, maximumFractionDigits: digits });

export class Hud {
  private readonly fps = $('fps');
  private readonly stats = $('stats');
  private frames = 0;
  private worst = 0;
  private since = performance.now();

  constructor(onTeleport: (x: number, z: number) => void, places: Place[], onPlace: (place: Place) => void) {
    const form = $<HTMLFormElement>('teleport');
    const [x, z] = form.querySelectorAll('input');
    form.addEventListener('submit', (e) => {
      e.preventDefault();
      onTeleport(x.valueAsNumber || 0, z.valueAsNumber || 0);
      (document.activeElement as HTMLElement | null)?.blur();
    });
    const list = $<HTMLSelectElement>('places');
    for (const group of new Set(places.map((p) => p.group))) {
      const section = document.createElement('optgroup');
      section.label = group;
      places.forEach((p, i) => {
        if (p.group === group) section.append(new Option(p.name, String(i)));
      });
      list.append(section);
    }
    list.value = '0';
    list.addEventListener('change', () => {
      onPlace(places[Number(list.value)]);
      list.blur();
    });
    window.addEventListener('keydown', (e) => {
      if (e.code !== 'KeyT' || e.target instanceof HTMLInputElement) return;
      e.preventDefault();
      document.exitPointerLock();
      x.focus();
      x.select();
    });
  }

  update(
    now: number,
    frameMs: number,
    fly: FlyCamera,
    origin: FloatingOrigin,
    tiles: TileStreamer,
    renderer: THREE.WebGLRenderer,
    physics: Physics,
    road: { ref: string; kmh: number } | null,
  ): void {
    this.frames++;
    this.worst = Math.max(this.worst, frameMs);
    const elapsed = now - this.since;
    if (elapsed < REFRESH_MS) return;

    this.fps.textContent = `${Math.round((this.frames * 1000) / elapsed)} FPS`;
    const car = physics.car?.driven ? physics.car : null;
    this.stats.textContent = [
      ...(car ? [CARS[car.model].name, `${num(Math.abs(car.speed) * 3.6)} km/h  ${road ? `${road.ref}, limit ${road.kmh}` : ''}`] : []),
      `slowest frame ${num(this.worst, 1)} ms`,
      `x ${num(fly.world.x, 1)}  z ${num(fly.world.z, 1)}`,
      `height ${num(fly.world.y, 1)} m  ${car ? 'driving' : physics.walking ? (physics.waiting ? 'landing' : 'on foot') : `speed ${num(fly.speed)} m/s`}`,
      `origin ${num(origin.x)}, ${num(origin.z)}`,
      `tiles ${tiles.shown.size} shown, ${tiles.pending} loading`,
      `triangles ${num(renderer.info.render.triangles)}`,
    ].join('\n');
    this.frames = 0;
    this.worst = 0;
    this.since = now;
  }
}
