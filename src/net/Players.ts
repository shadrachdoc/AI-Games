import { Damage } from '../cars/damage.ts';
import type { Turn } from '../physics/Car.ts';
import type { Point } from '../physics/Physics.ts';
import type { AtMessage, Mode, Person } from './protocol.ts';

/** Others are shown this many milliseconds in the past, so that there is nearly always a next position to move towards. */
export const DELAY = 110;
/** When none comes, a car keeps going this long. */
const GUESS = 250;
const KEPT = 40;

export interface ShownCar { model: number; paint: number; p: Point; q: Turn; v: Point; brake: boolean; reverse: boolean; steer: number; harm: number[] }
export interface Shown { mode: Mode; p: Point; yaw: number; car: ShownCar | null }

const point = (p: readonly number[]): Point => ({ x: p[0], y: p[1], z: p[2] });
const mix = (a: number, b: number, t: number) => a + (b - a) * t;
const blend = (a: readonly number[], b: readonly number[], t: number): Point => ({ x: mix(a[0], b[0], t), y: mix(a[1], b[1], t), z: mix(a[2], b[2], t) });
const far = (a: readonly number[], b: readonly number[]) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);

function turning(a: readonly number[], b: readonly number[], t: number): Turn {
  const same = a[0] * b[0] + a[1] * b[1] + a[2] * b[2] + a[3] * b[3] < 0 ? -1 : 1;
  const q = a.map((v, i) => mix(v, b[i] * same, t));
  const n = Math.hypot(...q) || 1;
  return { x: q[0] / n, y: q[1] / n, z: q[2] / n, w: q[3] / n };
}

/** Somebody else in the game. */
export class Player {
  readonly id: number;
  readonly name: string;
  /** The state of this player's car as shown here. */
  damage = new Damage();
  /** The model that state belongs to. */
  damaged = -1;
  private readonly heard: AtMessage[] = [];
  /** From this player's clock to ours, for the messages that came through fastest. */
  private offset = NaN;

  constructor({ id, name, at }: Person, now: number) {
    this.id = id;
    this.name = name;
    if (at) this.hear(at, now);
  }

  hear(m: AtMessage, now: number): void {
    const last = this.heard.at(-1);
    const off = now - m.at;
    // A clock that jumped, such as after the computer slept, starts afresh.
    if (Number.isNaN(this.offset) || Math.abs(off - this.offset) > 2_000 || (last && m.at < last.at)) {
      this.offset = off;
      this.heard.length = 0;
    } else this.offset = Math.min(off, this.offset + 0.02);
    this.heard.push(m);
    if (this.heard.length > KEPT) this.heard.shift();
  }

  /** The newest known place, for distances. */
  get last(): AtMessage | null {
    return this.heard.at(-1) ?? null;
  }

  /** Where to show this player at a moment of our own clock. */
  shown(now: number): Shown | null {
    const { heard } = this;
    if (!heard.length) return null;
    const time = now - this.offset - DELAY;
    let i = heard.length - 1;
    while (i > 0 && heard[i].at > time) i--;
    const a = heard[i];
    const b = heard[i + 1];
    if (!b) return this.onward(a, time - a.at);
    const span = b.at - a.at;
    const t = Math.min(1, Math.max(0, (time - a.at) / (span || 1)));
    // Nobody drives that fast: a jump to another place, not a movement.
    const leap = (p: readonly number[], q: readonly number[], v: number) => far(p, q) > 4 + (v * 1.5 * span) / 1000;
    const drive = a.car && b.car && a.car.model === b.car.model ? [a.car, b.car] as const : null;
    const speed = drive ? Math.max(...drive.map((c) => Math.hypot(...c.v))) : 0;
    const carLeaps = drive !== null && leap(drive[0].p, drive[1].p, speed);
    const car: ShownCar | null = drive && !carLeaps ? {
      ...drive[t < 0.5 ? 0 : 1], p: blend(drive[0].p, drive[1].p, t), q: turning(drive[0].q, drive[1].q, t), v: blend(drive[0].v, drive[1].v, t), steer: mix(drive[0].steer, drive[1].steer, t),
    } : this.onward(a, 0).car;
    const p = leap(a.p, b.p, a.mode === 'fly' ? 25_000 : 100) || carLeaps ? point(a.p) : blend(a.p, b.p, t);
    const swing = Math.atan2(Math.sin(b.yaw - a.yaw), Math.cos(b.yaw - a.yaw));
    return { mode: a.mode, p, yaw: a.yaw + swing * t, car };
  }

  /** Past the last thing heard: straight on for a moment, then still. */
  private onward(m: AtMessage, late: number): Shown {
    const dt = Math.min(GUESS, Math.max(0, late)) / 1000;
    const { car } = m;
    const still = late > GUESS;
    return {
      mode: m.mode, p: point(m.p), yaw: m.yaw,
      car: car && {
        ...car, p: { x: car.p[0] + car.v[0] * dt, y: car.p[1] + car.v[1] * dt, z: car.p[2] + car.v[2] * dt }, q: turning(car.q, car.q, 0),
        v: still ? { x: 0, y: 0, z: 0 } : point(car.v),
      },
    };
  }
}

/** Everybody else in the game. */
export class Players {
  readonly all = new Map<number, Player>();

  /** Starts over with the people who are there on joining. */
  reset(people: Person[], now: number): void {
    this.all.clear();
    for (const p of people) this.all.set(p.id, new Player(p, now));
  }

  add(id: number, name: string): void {
    this.all.set(id, new Player({ id, name, at: null }, 0));
  }
}
