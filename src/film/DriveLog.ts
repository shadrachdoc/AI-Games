import type * as THREE from 'three';
import { Damage } from '../cars/damage.ts';
import type { Shown } from '../net/Players.ts';
import { type Cinema, look, type Shot } from '../engine/Cinema.ts';
import type { Turn, Wheel } from '../physics/Car.ts';
import type { Point } from '../physics/Physics.ts';

/** Everything about a drive that is needed to show it again, step by step. */
export const STEP = 1 / 60;
/** Longest drive one film is made of, in seconds. */
export const LONGEST = 300;
/** The camera for an accident is there this many steps before the blow; time is slow in the last few of them. */
const BEFORE = 36;
const SLOW_BEFORE = 9;

export interface Posed { p: Point; q: Turn }
export interface OwnCar extends Posed {
  model: number; paint: number; ride: number; wheels: Wheel[]; damage: Damage;
  driven: boolean; braking: boolean; reversing: boolean; speed: number; throttle: number; handbrake: boolean; slide: number; grounded: boolean;
  scrub: number[]; siren: boolean;
  /** The trailer, if it is the truck. */
  tank: Posed | null;
}
/** What moves about a car that somebody drives. */
export interface Live { braking: boolean; spin: number; steer: number; siren: boolean }
export interface LooseCar extends Posed { of: object; model: number; paint: number; damage: Damage; live?: Live }
export interface Part extends Posed { mesh: THREE.Object3D; middle: THREE.Vector3 }
export interface Wreck extends Posed { of: object; half: 'front' | 'trailer' }
export interface Crate extends Posed { of: object }
interface Step { own: OwnCar | null; loose: LooseCar[]; parts: Part[]; wrecks: Wreck[]; crates: Crate[]; gone: number; shot: (Shot & { cut: number }) | null; pace: number }

interface Half extends Point { tx: number; tz: number; slope: number }
export interface StreetCar extends Half { of: object; model: number; paint: number; v: number; braking: boolean; spin: number; steer: number; rig: (Half & { paint: number }) | null }
export interface Person { of: object; s: Shown; damage: Damage }
/** What changes with every picture drawn rather than with every step. */
interface Frame { at: number; cars: StreetCar[]; people: Person[]; signals: number; eye: Shot }
export interface Happening { at: number; run: string; args: unknown[] }

/** One moment of the drive. */
export interface Moment extends Omit<Step, 'shot' | 'pace'> { cars: StreetCar[]; people: Person[]; signals: number; eye: Shot; pace: number; /** In steps from the start. */ at: number; /** Changes when the camera does. */ cut: number }

const mix = (a: number, b: number, t: number) => a + (b - a) * t;
const apart = (a: Point, b: Point) => Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);
/** Further than this in one step is a jump to another place, not a movement. */
const LEAP = 4;
const between = (a: Point, b: Point, t: number): Point => ({ x: mix(a.x, b.x, t), y: mix(a.y, b.y, t), z: mix(a.z, b.z, t) });
function turning(a: Turn, b: Turn, t: number): Turn {
  const s = a.x * b.x + a.y * b.y + a.z * b.z + a.w * b.w < 0 ? -1 : 1;
  const q = { x: mix(a.x, b.x * s, t), y: mix(a.y, b.y * s, t), z: mix(a.z, b.z * s, t), w: mix(a.w, b.w * s, t) };
  const n = Math.hypot(q.x, q.y, q.z, q.w) || 1;
  return { x: q.x / n, y: q.y / n, z: q.z / n, w: q.w / n };
}
const angle = (a: number, b: number, t: number) => a + Math.atan2(Math.sin(b - a), Math.cos(b - a)) * t;
function bent(a: Damage, b: Damage, t: number): Damage {
  if (a === b || t === 0) return a;
  const d = new Damage();
  d.set(a.zones, a.lost);
  a.shown.forEach((v, i) => { d.shown[i] = mix(v, b.shown[i], t); });
  a.doors.forEach((v, i) => { d.doors[i] = mix(v, b.doors[i], t); });
  return d;
}
/** The same thing a little later: what stands still is kept only once. */
const same = (a: Posed, b: Posed) => a.p.x === b.p.x && a.p.y === b.p.y && a.p.z === b.p.z && a.q.x === b.q.x && a.q.y === b.q.y && a.q.z === b.q.z && a.q.w === b.q.w;

/** `T` things found by `key` in both lists, moved on by `t`. */
function moved<T extends Posed>(a: T[], b: T[], key: (v: T) => unknown, t: number, more: (a: T, b: T) => Partial<T> = () => ({})): T[] {
  if (t === 0) return a;
  const next = new Map(b.map((v) => [key(v), v]));
  return a.map((v) => {
    const w = next.get(key(v));
    if (!w || w === v || apart(v.p, w.p) > LEAP) return v;
    return { ...v, p: between(v.p, w.p, t), q: turning(v.q, w.q, t), ...more(v, w) };
  });
}

export class DriveLog {
  readonly steps: Step[] = [];
  readonly frames: Frame[] = [];
  readonly happenings: Happening[] = [];
  /** Film time at which each step begins. */
  private readonly times: number[] = [0];
  private readonly lastStreet = new Map<object, number>();
  private readonly damages = new WeakMap<object, Damage>();
  private open = 0;

  /** Seconds driven. */
  get length(): number {
    return this.steps.length * STEP;
  }

  /** Seconds the film lasts. */
  get filmLength(): number {
    return this.times[Math.max(0, this.steps.length - 1)];
  }

  /** A copy of how a car looks now; the last one again if nothing changed. */
  damage(of: Damage): Damage {
    const old = this.damages.get(of);
    if (old && old.lost === of.lost && old.shown.every((v, i) => v === of.shown[i]) && old.doors.every((v, i) => v === of.doors[i])) return old;
    const d = new Damage();
    d.set(of.zones, of.lost);
    d.shown.set(of.shown);
    d.doors.set(of.doors);
    this.damages.set(of, d);
    return d;
  }

  /** Called after every step of the physics. `traffic` are the cars on the road now. */
  step(s: Omit<Step, 'shot' | 'pace'>, cinema: Cinema, traffic: readonly object[]): void {
    const last = this.steps.at(-1);
    const keep = <T extends Posed & { damage?: Damage }>(list: T[], before: T[] | undefined, key: (v: T) => unknown) => {
      if (!before?.length) return list;
      const old = new Map(before.map((v) => [key(v), v]));
      return list.map((v) => {
        const o = old.get(key(v));
        return o && same(o, v) && o.damage === v.damage && !('live' in v) ? o : v;
      });
    };
    const { own } = s;
    if (own && last?.own && (apart(own.p, last.own.p) > LEAP || own.model !== last.own.model)) cinema.stop();
    const shot = own?.driven && cinema.shot(STEP / cinema.pace, {
      model: own.model, ride: own.ride, speed: own.speed, grounded: own.grounded, turn: own.q, at: own.p,
      heading: Math.atan2(2 * (own.q.x * own.q.z + own.q.w * own.q.y), 1 - 2 * (own.q.x * own.q.x + own.q.y * own.q.y)),
    });
    this.steps.push({
      ...s, loose: keep(s.loose, last?.loose, (v) => v.of), parts: keep(s.parts, last?.parts, (v) => v.mesh), wrecks: keep(s.wrecks, last?.wrecks, (v) => v.of), crates: keep(s.crates, last?.crates, (v) => v.of),
      shot: shot ? { ...shot, cut: cinema.cut } : null, pace: shot ? cinema.pace : 1,
    });
    if (shot && cinema.showing === 'accident' && this.open !== cinema.accidentCut) {
      this.open = cinema.accidentCut;
      this.lead(shot, cinema.cut);
    }
    // Cars that left the road since the last picture, because something hit them.
    const now = new Set(traffic);
    for (const { of } of this.frames.at(-1)?.cars ?? []) if (!now.has(of) && !this.lastStreet.has(of)) this.lastStreet.set(of, this.steps.length - 1);
  }

  /** Lets the shot of an accident begin a moment before it. */
  private lead(shot: Shot, cut: number): void {
    const end = this.steps.length - 1;
    const base = this.steps[end].own!.p;
    for (let i = end - 1; i >= Math.max(0, end - BEFORE); i--) {
      const s = this.steps[i];
      if (!s.own || !s.shot || apart(s.own.p, base) > 30) break;
      s.shot = { ...look(shot, s.own.p, shot.fov), cut };
      s.pace = end - i <= SLOW_BEFORE ? Math.min(s.pace, 0.3) : 1;
    }
  }

  /** Called after every picture drawn. `blend` is how far it lies between the last two steps. */
  frame(f: Omit<Frame, 'at'>, blend: number): void {
    this.frames.push({ ...f, at: Math.max(this.frames.at(-1)?.at ?? 0, this.steps.length - 2 + blend) });
  }

  happened(run: string, ...args: unknown[]): void {
    this.happenings.push({ at: Math.max(0, this.steps.length - 1), run, args });
  }

  /** Works out how long every step lasts in the film. To be called once the drive is over. */
  finish(): void {
    this.times.length = 1;
    for (const { pace } of this.steps) this.times.push(this.times.at(-1)! + STEP / pace);
  }

  /** Where in the drive a moment of the film lies, in steps. */
  stepAt(film: number): number {
    let [a, b] = [0, this.steps.length - 1];
    while (b - a > 1) {
      const m = (a + b) >> 1;
      if (this.times[m] <= film) a = m;
      else b = m;
    }
    return Math.min(this.steps.length - 1, a + Math.min(1, Math.max(0, (film - this.times[a]) / (this.times[a + 1] - this.times[a]))));
  }

  moment(step: number): Moment {
    const i = Math.min(this.steps.length - 1, Math.floor(step));
    const t = step - i;
    const [a, b] = [this.steps[i], this.steps[Math.min(i + 1, this.steps.length - 1)]];
    const { cars, people, signals, eye } = this.street(step);
    let own = a.own;
    if (own && b.own && b.own !== own && b.own.model === own.model && apart(own.p, b.own.p) < LEAP) {
      const [o, n] = [own, b.own];
      own = {
        ...o, p: between(o.p, n.p, t), q: turning(o.q, n.q, t), damage: bent(o.damage, n.damage, t), speed: mix(o.speed, n.speed, t),
        wheels: o.wheels.map((w, k) => ({ drop: mix(w.drop, n.wheels[k].drop, t), steer: mix(w.steer, n.wheels[k].steer, t), spin: angle(w.spin, n.wheels[k].spin, t) })),
        tank: o.tank && n.tank && { p: between(o.tank.p, n.tank.p, t), q: turning(o.tank.q, n.tank.q, t) },
      };
    }
    let shot: Shot = eye;
    if (a.shot) {
      shot = a.shot;
      if (b.shot?.cut === a.shot.cut) shot = { ...between(a.shot, b.shot, t), yaw: angle(a.shot.yaw, b.shot.yaw, t), pitch: mix(a.shot.pitch, b.shot.pitch, t), fov: mix(a.shot.fov, b.shot.fov, t) };
    }
    return {
      own, cars, people, signals, eye: shot, at: step, pace: a.pace, cut: a.shot?.cut ?? 0, gone: a.gone,
      loose: moved(a.loose, b.loose, (v) => v.of, t, (v, w) => ({ damage: bent(v.damage, w.damage, t), live: v.live && w.live && { ...v.live, spin: angle(v.live.spin, w.live.spin, t), steer: mix(v.live.steer, w.live.steer, t) } })),
      parts: moved(a.parts, b.parts, (v) => v.mesh, t), wrecks: moved(a.wrecks, b.wrecks, (v) => v.of, t), crates: moved(a.crates, b.crates, (v) => v.of, t),
    };
  }

  /** Traffic and other players, between the two pictures drawn around a step. */
  private street(step: number): Omit<Frame, 'at'> {
    const { frames } = this;
    let [lo, hi] = [0, frames.length - 1];
    while (hi - lo > 1) {
      const m = (lo + hi) >> 1;
      if (frames[m].at <= step) lo = m;
      else hi = m;
    }
    const [a, b] = [frames[lo], frames[hi]];
    const t = b.at > a.at ? Math.min(1, Math.max(0, (step - a.at) / (b.at - a.at))) : 0;
    const next = new Map<object, StreetCar>(b.cars.map((c) => [c.of, c]));
    const half = <H extends Half>(p: H, q: H): H => {
      const [tx, tz] = [mix(p.tx, q.tx, t), mix(p.tz, q.tz, t)];
      const n = Math.hypot(tx, tz) || 1;
      return { ...p, ...between(p, q, t), tx: tx / n, tz: tz / n, slope: mix(p.slope, q.slope, t) };
    };
    const cars = a.cars.filter((c) => (this.lastStreet.get(c.of) ?? Infinity) > step).map((c) => {
      const d = next.get(c.of);
      if (!d || apart(c, d) > 8) return c;
      return { ...half(c, d), spin: angle(c.spin, d.spin, t), steer: mix(c.steer, d.steer, t), rig: c.rig && d.rig && half(c.rig, d.rig) };
    });
    const others = new Map(b.people.map((p) => [p.of, p]));
    const people = a.people.map((p) => {
      const o = others.get(p.of);
      if (!o || apart(p.s.p, o.s.p) > 8) return p;
      const [c, d] = [p.s.car, o.s.car];
      const car = c && d && c.model === d.model && apart(c.p, d.p) < 8 ? { ...c, p: between(c.p, d.p, t), q: turning(c.q, d.q, t), steer: mix(c.steer, d.steer, t) } : c;
      return { ...p, s: { ...p.s, p: between(p.s.p, o.s.p, t), yaw: angle(p.s.yaw, o.s.yaw, t), car } };
    });
    const [e, g] = [a.eye, b.eye];
    const eye = apart(e, g) > 12 ? e : { ...between(e, g, t), yaw: angle(e.yaw, g.yaw, t), pitch: mix(e.pitch, g.pitch, t), fov: e.fov };
    return { cars, people, signals: mix(a.signals, b.signals, t), eye };
  }
}
