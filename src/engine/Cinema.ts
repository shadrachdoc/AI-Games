import { CARS } from '../cars/models.ts';
import type { Turn } from '../physics/Car.ts';
import { plus, rotate } from '../physics/crash.ts';
import type { Point } from '../physics/Physics.ts';

/** Where the camera stands, where it looks, and its angle of view in degrees. */
export interface Shot extends Point { yaw: number; pitch: number; fov: number }
export type Kind = 'orbit' | 'wheel' | 'side' | 'front' | 'low' | 'drone' | 'flyby';
type Mood = 'still' | 'turn' | 'fast' | 'cruise';
interface Subject { model: number; ride: number; heading: number; speed: number; grounded: boolean; turn: Turn; at: Point }
type Reach = (from: Point, way: Point, max: number) => number;

/** Change of speed in m/s from which a crash gets its own shot; a tap on a bumper does not. */
const WORTH = 3;
const CRASH = { length: 5, far: 7.5, up: 0.22 };
/** How far a car may slide before the camera goes with it. */
const SLIDE = 2.5;
const TANKER = { length: 8, far: 62, up: 0.25 };
/** Tankers blowing up further away than this are not shown. */
const TANKER_NEAR = 220;

/** What suits each way of driving, in turn. */
const PLANS: Record<Mood, Kind[]> = {
  still: ['orbit', 'side', 'orbit', 'drone'],
  turn: ['side', 'wheel', 'drone'],
  fast: ['wheel', 'flyby', 'low', 'side', 'orbit', 'front'],
  cruise: ['side', 'flyby', 'wheel', 'drone', 'orbit', 'front'],
};
/** Seconds each shot lasts if nothing changes. A circle is always finished. */
const LASTS: Record<Kind, number> = { orbit: 8, wheel: 4.5, side: 4.5, front: 3.5, low: 4, drone: 5, flyby: 9 };
/** No shot is cut shorter than this, or the film gets restless. */
const SHORTEST = 1.6;
/** Turning, in radians a second, and speed, in m/s, from which the camera takes notice. */
const TURNING = 0.2;
const FAST = 23;
/** How fast time runs in slow motion: in a crash, as the car comes by, in a fast turn and in the air. */
const SLOW = { crash: 0.2, flyby: 0.3, turn: 0.45, jump: 0.35 };
/** Seconds of slow motion in a crash and in a turn. */
const CRASH_SLOW = 2.8;
const TURN_SLOW = 2;
/** Seconds a camera may have its view blocked. */
const BLOCKED = 0.35;
const FOV = 65;

const clamp = (v: number, a: number, b: number) => Math.min(b, Math.max(a, v));
const bend = (a: number) => Math.atan2(Math.sin(a), Math.cos(a));
export const look = (from: Point, to: Point, fov = FOV): Shot => {
  const [x, y, z] = [to.x - from.x, to.y - from.y, to.z - from.z];
  return { ...from, yaw: Math.atan2(-x, -z), pitch: Math.atan2(y, Math.hypot(x, z)), fov };
};
const around = (angle: number, up: number): Point => {
  const flat = Math.sqrt(1 - up * up);
  return { x: Math.sin(angle) * flat, y: up, z: Math.cos(angle) * flat };
};

interface Take { kind: Kind; mood: Mood; time: number; side: number; angle: number; far: number; blocked: number; spot: Point; last: number }

/** Films the car being driven, choosing by itself which camera suits the moment. */
export class Cinema {
  on = false;
  /** Goes up with every change of camera; `accidentCut` is its value at the last accident. */
  cut = 0;
  accidentCut = 0;
  /** How fast time runs now, 1 being normal. */
  pace = 1;
  private air = 0;

  private readonly reach: Reach;
  private accident: { anchor: Point; angle: number; time: number; tanker: boolean } | null = null;
  private take: Take | null = null;
  private readonly next: Record<Mood, number> = { still: 0, turn: 0, fast: 0, cruise: 0 };
  private heading = NaN;
  /** Turning speed, evened out; positive to the left. */
  private turning = 0;
  private sinceTurn = 9;
  private turnSide = 1;
  /** Direction the travelling cameras follow, a little behind the car's. */
  private rig = 0;
  private side = 1;

  constructor(reach: Reach) {
    this.reach = reach;
  }

  /** What is being filmed now. */
  get showing(): Kind | 'accident' | null {
    return this.accident ? 'accident' : (this.take?.kind ?? null);
  }

  /** The car hit something. `at` is the car. */
  crashed(at: Point, heading: number, force: number): void {
    if (!this.on || this.accident || force < WORTH) return;
    // From above the cars' roofs, so that the other car is not in the way.
    this.start({ x: at.x, y: at.y + 1.3, z: at.z }, heading, false);
  }

  /** A tanker blew up at `at`. */
  exploded(at: Point, eye: Point): void {
    if (!this.on || this.accident?.tanker || Math.hypot(at.x - eye.x, at.z - eye.z) > TANKER_NEAR) return;
    this.start({ x: at.x, y: at.y + 5, z: at.z }, Math.atan2(at.x - eye.x, at.z - eye.z), true);
  }

  /** Forgets the shot being taken; the next one starts afresh. */
  stop(): void {
    this.accident = null;
    this.take = null;
    this.heading = NaN;
    this.pace = 1;
    for (const mood of Object.keys(this.next) as Mood[]) this.next[mood] = 0;
  }

  private start(anchor: Point, heading: number, tanker: boolean): void {
    const { far, up } = tanker ? TANKER : CRASH;
    let [best, most] = [0, -Infinity];
    for (let i = 0; i < 12; i++) {
      const angle = heading + (i / 12) * Math.PI * 2;
      // The clearest way out, and if there are several, the one across the road.
      const score = this.reach(anchor, around(angle, up), far) / far + Math.abs(Math.sin(angle - heading)) * 0.25;
      if (score > most + 1e-6) [best, most] = [angle, score];
    }
    this.accident = { anchor, angle: best, time: 0, tanker };
    this.pace = SLOW.crash;
    this.accidentCut = ++this.cut;
  }

  /** The camera for this moment, or null for the usual one behind the car. */
  shot(dt: number, car: Subject): Shot | null {
    if (!this.on) return null;
    // Time in the game, which turns are measured by.
    const passed = dt * this.pace;
    this.air = car.grounded ? 0 : this.air + passed;
    this.pace += (this.wanted(car) - this.pace) * (1 - Math.exp(-dt * 5));
    const { accident: a } = this;
    if (a) {
      a.time += dt;
      const { length, far, up } = a.tanker ? TANKER : CRASH;
      const [dx, dz] = [car.at.x - a.anchor.x, car.at.z - a.anchor.z];
      const gone = Math.hypot(dx, dz);
      // Put somewhere else, or driving on after the crash: no more to see.
      const over = !a.tanker && (gone > 26 || (a.time > CRASH_SLOW + 0.7 && Math.abs(car.speed) > 9));
      if (a.time < length && !over) {
        if (!a.tanker && gone > SLIDE) {
          // The wreck slides on; the camera travels along.
          const along = 1 - SLIDE / gone;
          a.anchor = { x: a.anchor.x + dx * along, y: car.at.y + 1.3, z: a.anchor.z + dz * along };
        }
        const way = around(a.angle + a.time * 0.1, up);
        const d = Math.max(1, this.reach(a.anchor, way, far) - 0.4);
        this.heading = car.heading;
        return look(plus(a.anchor, { x: way.x * d, y: way.y * d, z: way.z * d }), a.tanker ? plus(a.anchor, { x: 0, y: 4, z: 0 }) : car.at);
      }
      this.accident = null;
      this.take = null;
    }
    this.watch(passed, car);
    const mood = this.mood(car.speed);
    const t = this.take;
    if (t) {
      t.time += dt;
      const changed = t.mood !== mood && t.time > SHORTEST && (t.kind !== 'orbit' || (mood === 'turn' && t.mood !== 'still'));
      if (t.time > LASTS[t.kind] || changed || t.blocked > BLOCKED || (t.kind === 'flyby' && this.passed(t, car))) this.take = null;
    }
    if (!this.take) {
      this.take = this.choose(mood, car, t?.kind ?? null);
      this.cut++;
    }
    return this.frame(this.take, dt, car);
  }

  /** How fast time should run now. */
  private wanted({ at, speed }: Subject): number {
    if (this.accident) return this.accident.time < CRASH_SLOW ? SLOW.crash : 1;
    if (this.air > 0.3 && speed > 8) return SLOW.jump;
    const t = this.take;
    if (t?.kind === 'flyby' && Math.hypot(at.x - t.spot.x, at.z - t.spot.z) < 9 + speed * 0.12) return SLOW.flyby;
    if (t?.mood === 'turn' && this.sinceTurn === 0 && t.time < TURN_SLOW && speed > 9) return SLOW.turn;
    return 1;
  }

  private watch(dt: number, { heading, speed }: Subject): void {
    if (Number.isNaN(this.heading)) {
      this.heading = this.rig = heading;
      this.turning = 0;
    }
    if (dt > 0) this.turning += (bend(heading - this.heading) / dt - this.turning) * (1 - Math.exp(-dt * 5));
    this.heading = heading;
    this.rig += bend(heading - this.rig) * (1 - Math.exp(-dt * 3.5));
    const now = Math.abs(this.turning) > TURNING && Math.abs(speed) > 3;
    if (now) this.turnSide = Math.sign(this.turning);
    this.sinceTurn = now ? 0 : this.sinceTurn + dt;
  }

  private mood(speed: number): Mood {
    // Stays with a turn for a moment, to see the car come out of it.
    if (this.sinceTurn < 0.7) return 'turn';
    return Math.abs(speed) < 3 ? 'still' : speed > FAST ? 'fast' : 'cruise';
  }

  /** The next camera on the plan that has a clear view. */
  private choose(mood: Mood, car: Subject, before: Kind | null): Take {
    const plan = PLANS[mood];
    for (let i = 0; i < plan.length; i++) {
      const kind = plan[(this.next[mood] + i) % plan.length];
      if (kind === before && plan.length > 1) continue;
      // In a turn the side camera stands outside and the wheel camera inside, where the front wheel swings out. Otherwise they take turns.
      this.side = mood !== 'turn' ? -this.side : kind === 'wheel' ? this.turnSide : -this.turnSide;
      for (const side of [this.side, -this.side]) {
        const take = this.set(kind, mood, side, car);
        if (!take) continue;
        this.side = side;
        // Every turn starts with the side or the wheel; the view from above is for long bends.
        this.next[mood] = mood === 'turn' && before !== null && kind !== 'side' ? 0 : (this.next[mood] + i + 1) % plan.length;
        return take;
      }
    }
    return this.make('orbit', mood, this.side, car);
  }

  private make(kind: Kind, mood: Mood, side: number, { at, heading }: Subject): Take {
    this.rig = heading;
    return { kind, mood, time: 0, side, angle: heading + Math.PI, far: Infinity, blocked: 0, spot: at, last: Infinity };
  }

  private set(kind: Kind, mood: Mood, side: number, car: Subject): Take | null {
    const take = this.make(kind, mood, side, car);
    if (kind === 'flyby') {
      const spot = this.roadside(side, car);
      return spot && { ...take, spot };
    }
    this.frame(take, 0, car);
    if (take.blocked > 0) return null;
    return { ...take, blocked: 0, time: 0 };
  }

  /** A place beside the road ahead with a clear view of the car coming. */
  private roadside(side: number, { at, heading, ride, speed }: Subject): Point | null {
    if (speed < 7) return null;
    const ahead = clamp(speed * 1.7, 16, 48);
    const [sin, cos] = [Math.sin(heading), Math.cos(heading)];
    const x = at.x + sin * ahead + cos * side * 4.6;
    const z = at.z + cos * ahead - sin * side * 4.6;
    const down = this.reach({ x, y: at.y + 5, z }, { x: 0, y: -1, z: 0 }, 12);
    if (down < 1.5 || down >= 12) return null;
    const spot = { x, y: at.y + 5 - down + 1.1, z };
    // Never under the road the car is on.
    if (spot.y < at.y - ride - 2) return null;
    const to = { x: at.x - spot.x, y: at.y + 0.6 - spot.y, z: at.z - spot.z };
    const far = Math.hypot(to.x, to.y, to.z);
    return this.reach(spot, { x: to.x / far, y: to.y / far, z: to.z / far }, far) >= far - 3 ? spot : null;
  }

  /** Whether the car has gone by, or will not come. */
  private passed(t: Take, { at }: Subject): boolean {
    const far = Math.hypot(at.x - t.spot.x, at.z - t.spot.z);
    const leaving = far > t.last + 1e-3;
    t.last = far;
    return far > 60 || (leaving && far > 24) || (t.time > 2.5 && !leaving && this.mood(0) === 'turn');
  }

  private frame(t: Take, dt: number, car: Subject): Shot {
    const { at, ride } = car;
    const pace = Math.abs(car.speed);
    const part = clamp(t.time / LASTS[t.kind], 0, 1);
    switch (t.kind) {
      case 'wheel':
        return this.wheel(t, dt, car);
      case 'flyby': {
        const far = Math.hypot(at.x - t.spot.x, at.y - t.spot.y, at.z - t.spot.z);
        return look(t.spot, at, clamp((Math.atan(3.6 / Math.max(1, far)) * 360) / Math.PI, 24, 62));
      }
      case 'orbit': {
        // Once around, sinking and rising on the way.
        const angle = t.angle + t.side * part * Math.PI * 2;
        return this.around(t, dt, car, angle, 6.6, 0.16 + 0.12 * Math.cos(part * Math.PI * 2), 1, 58);
      }
      case 'side':
        // From the front quarter back to the door, as if the car slowly pulled ahead.
        return this.around(t, dt, car, this.rig + t.side * (1.05 + part * 0.75), 5.8, 0.08, 1, 58);
      case 'front':
        return this.around(t, dt, car, this.rig + t.side * (0.42 - part * 0.3), 6.4, 0.05, 0.55, 55);
      case 'low':
        return this.around(t, dt, car, this.rig + Math.PI + t.side * 0.22, 5.4, 0.02, 0.75 - ride + 0.45, 68 + clamp(pace * 0.1, 0, 6));
      case 'drone':
        return this.around(t, dt, car, this.rig + Math.PI + t.side * (0.7 - part * 1.4), 21 + pace * 0.1, 0.8, 1.2, 55);
    }
  }

  /** A camera travelling with the car, `far` from it in a direction on the map. */
  private around(t: Take, dt: number, { at }: Subject, angle: number, far: number, up: number, above: number, fov: number): Shot {
    const way = around(angle, up);
    const from = { x: at.x, y: at.y + above, z: at.z };
    const free = Math.max(0.8, this.reach(from, way, far + 0.4) - 0.4);
    this.see(t, dt, free > far * 0.6);
    // Out of the way at once, and gently back.
    t.far = t.far === Infinity ? free : Math.min(free, t.far + (free - t.far) * (1 - Math.exp(-dt * 2)));
    return look(plus(from, { x: way.x * t.far, y: way.y * t.far, z: way.z * t.far }), { x: at.x, y: at.y + 0.15, z: at.z }, fov);
  }

  private see(t: Take, dt: number, clear: boolean): void {
    t.blocked = clear ? 0 : t.blocked + Math.max(dt, 1e-3);
  }

  /** Low beside the car, behind the front wheel. */
  private wheel(t: Take, dt: number, { model, ride, turn, at }: Subject): Shot {
    const { max, hubs } = CARS[model];
    const hub = hubs[0];
    const to = rotate(turn, { x: t.side * (max[0] + 0.75), y: 0.72 - ride, z: hub[2] - 1.55 });
    const far = Math.hypot(to.x, to.y, to.z);
    this.see(t, dt, this.reach(at, { x: to.x / far, y: to.y / far, z: to.z / far }, far + 0.3) >= far + 0.29);
    return look(plus(at, to), plus(at, rotate(turn, { x: t.side * max[0] * 0.95, y: 0.42 - ride, z: hub[2] + 0.25 })), 62);
  }
}
