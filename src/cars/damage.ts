import { CARS } from './models.ts';

/** Where a car can be bent. Left is +x. */
export const ZONES = ['front left', 'front right', 'rear left', 'rear right', 'left side', 'right side', 'roof'] as const;
/** What can come off, by number; the number is also its bit in `lost`. */
export const HOOD = 1;
export const FRONT = 2;
export const REAR = 3;
export const TRUNK = 4;
export const DOOR_L = 5;
export const DOOR_R = 6;
/** The four wheels, in the order of the hubs. */
export const WHEEL = 7;
export const LOST_MOST = 2 ** (WHEEL + 4);
/** For the shaders, what is lost and how far the doors are open share one number. */
export const DOOR_STEPS = 63;
export const packed = ({ lost, doors: [l, r] }: Damage): number =>
  lost + LOST_MOST * (Math.round((l / DOOR_WIDE) * DOOR_STEPS) + (DOOR_STEPS + 1) * Math.round((r / DOOR_WIDE) * DOOR_STEPS));

/** How far a door opens, in radians. */
export const DOOR_WIDE = 1.1;
/** How a car moves, as somebody in it feels it: speeding up ahead and to its left in m/s², and its speed. */
export interface Motion { ahead: number; left: number; speed: number }

interface Vec { x: number; y: number; z: number }

/** Speed change in m/s that leaves a mark, and the one that wrecks what it hits. */
const MARKS = 1;
const WRECKS = 12;
/** Scraping along something never does more than scratch. */
const SCRATCHED = 0.2;

const STANDING: Motion = { ahead: 0, left: 0, speed: 0 };
const clip = (v: number) => Math.max(-12, Math.min(12, v));
const clamp = (v: number) => Math.min(1, Math.max(0, v));

/** How far one car is bent, and what has come off it. */
export class Damage {
  /** From 0 to 1 for each zone. */
  readonly zones = new Float32Array(7);
  /** What is drawn: it springs towards the real state, so that panels give way instead of jumping. */
  readonly shown = new Float32Array(7);
  private readonly pace = new Float32Array(7);
  /** One bit for each part that has come off. */
  lost = 0;
  /** How far the left and the right door stand open, in radians. */
  readonly doors = new Float32Array(2);
  private readonly swings = new Float32Array(2);
  /** Goes up whenever a door falls shut. */
  slams = 0;
  private settled = true;

  /** Same state, without the movement. */
  copy(): Damage {
    const d = new Damage();
    d.set(this.zones, this.lost);
    return d;
  }

  set(zones: ArrayLike<number>, lost: number): void {
    this.zones.set(zones);
    this.shown.set(zones);
    this.pace.fill(0);
    this.lost = lost;
    this.doors.fill(0);
    this.swings.fill(0);
  }

  /** Moves towards another state, giving way as after a blow. */
  bend(zones: ArrayLike<number>, lost: number): void {
    for (const d of [0, 1]) if (zones[4 + d] > this.zones[4 + d] + 0.2) this.spring(d, 5);
    this.zones.set(zones);
    this.lost = lost;
    this.settled = false;
  }

  get any(): boolean {
    return this.lost > 0 || this.zones.some((z) => z > 0);
  }

  /**
   * A blow at a point of the car, given in its own axes from the road up. `push` is the change of speed it caused.
   * Returns the parts that come off because of it. The car somebody drives keeps its wheels.
   */
  hit(model: number, at: Vec, push: Vec, wheels: boolean): number[] {
    const force = Math.hypot(push.x, push.y, push.z);
    if (force < MARKS) return [];
    let blow = (force - MARKS * 0.6) / (WRECKS - MARKS * 0.6);
    const { min, max } = CARS[model];
    const [nx, ny, nz] = [push.x / force, push.y / force, push.z / force];
    const left = clamp(0.5 + (at.x / max[0]) * 0.75);
    const along = ((at.z - min[2]) / (max[2] - min[2])) * 2 - 1;
    const add = (zone: number, share: number) => { this.zones[zone] = clamp(this.zones[zone] + blow * share); };
    if (ny > 0.75) {
      // Coming down on its wheels or floor shakes it, but bends little.
      if (at.y < max[1] * 0.4) blow *= 0.15;
      for (const z of [0, 1, 2, 3]) add(z, 0.35);
    } else if (ny < -0.6) add(6, 1);
    else {
      const endwise = Math.max(Math.abs(nz), Math.abs(along) > 0.85 ? 0.45 : 0);
      if (endwise > 0.4) {
        const front = Math.abs(nz) > 0.4 ? nz < 0 : along > 0;
        add(front ? 0 : 2, endwise * (0.25 + left * 0.85));
        add(front ? 1 : 3, endwise * (0.25 + (1 - left) * 0.85));
      }
      if (Math.abs(nx) > 0.4) {
        add(nx < 0 ? 4 : 5, Math.abs(nx) * (Math.abs(along) > 0.7 ? 0.45 : 1));
        if (Math.abs(along) > 0.55) add((along > 0 ? 0 : 2) + (nx < 0 ? 0 : 1), Math.abs(nx) * 0.5);
      }
      if (at.y > max[1] * 0.85) add(6, 0.5);
    }
    this.settled = false;
    // The lock of a door gives way when its side is pushed in, or when the whole car is stopped very hard.
    for (const d of [0, 1]) if ((nx < -0.4 && d === 0) || (nx > 0.4 && d === 1) ? force > 5 : force > 10 && (left > 0.5) === (d === 0)) this.spring(d, Math.min(8, 3 + force * 0.3));
    return this.shed(wheels);
  }

  private spring(door: number, speed: number): void {
    this.swings[door] = Math.max(this.swings[door], speed);
  }

  /** Rubbing along something for `dt` seconds at `speed`. */
  scrape(model: number, at: Vec, speed: number, dt: number): void {
    const { min, max } = CARS[model];
    const along = ((at.z - min[2]) / (max[2] - min[2])) * 2 - 1;
    const side = at.x > 0 ? 0 : 1;
    const list = at.y > max[1] * 0.85 ? [6] : Math.abs(along) > 0.9 ? [(along > 0 ? 0 : 2) + side] : Math.abs(along) > 0.5 ? [4 + side, (along > 0 ? 0 : 2) + side] : [4 + side];
    for (const z of list) if (this.zones[z] < SCRATCHED) this.zones[z] = Math.min(SCRATCHED, this.zones[z] + dt * 0.012 * speed);
    this.settled = false;
  }

  /** The pressure wave of an explosion coming from the direction (x, z) as the car sees it. */
  blast(x: number, z: number, power: number): number[] {
    const far = Math.hypot(x, z) || 1;
    const [ax, az] = [x / far, z / far];
    const add = (zone: number, facing: number) => { this.zones[zone] = clamp(this.zones[zone] + power * (0.25 + 0.75 * clamp(facing))); };
    add(0, az * 0.8 + ax * 0.5);
    add(1, az * 0.8 - ax * 0.5);
    add(2, -az * 0.8 + ax * 0.5);
    add(3, -az * 0.8 - ax * 0.5);
    add(4, ax);
    add(5, -ax);
    add(6, 0.1);
    this.settled = false;
    for (const d of [0, 1]) if (power > 0.25) this.spring(d, 4 + power * 4);
    return this.shed(true);
  }

  /** What no longer holds at this state. */
  private shed(wheels: boolean): number[] {
    const [fl, fr, rl, rr, l, r] = this.zones;
    const off: number[] = [];
    const check = (part: number, state: number, holds: number) => {
      if (state < holds || this.lost & (1 << part)) return;
      this.lost |= 1 << part;
      off.push(part);
    };
    check(FRONT, Math.max(fl, fr), 0.42);
    check(REAR, Math.max(rl, rr), 0.42);
    check(HOOD, (fl + fr) / 2, 0.68);
    check(TRUNK, (rl + rr) / 2, 0.7);
    check(DOOR_L, l, 0.85);
    check(DOOR_R, r, 0.85);
    if (wheels) [Math.max(fl, l * 0.85), Math.max(fr, r * 0.85), Math.max(rl, l * 0.85), Math.max(rr, r * 0.85)].forEach((s, i) => check(WHEEL + i, s, 0.97));
    return off;
  }

  /** Doors hang from hinges at their front edge: speeding up and the wind throw them shut, braking and bends throw them open. */
  private swing(dt: number, { ahead, left, speed }: Motion): void {
    for (const d of [0, 1]) {
      if (this.doors[d] <= 0 && this.swings[d] <= 0) continue;
      const out = d === 0 ? left : -left;
      const at = this.doors[d];
      const wind = 0.03 * speed * Math.abs(speed) * Math.sin(at);
      // Even on a standing car it falls shut in the end.
      const force = -1.4 * (clip(out) * Math.cos(at) + clip(ahead) * Math.sin(at)) - wind - 2.2 - this.swings[d] * 0.9;
      this.swings[d] += force * dt;
      this.doors[d] = at + this.swings[d] * dt;
      if (this.doors[d] >= DOOR_WIDE) {
        this.doors[d] = DOOR_WIDE;
        this.swings[d] *= -0.35;
      } else if (this.doors[d] <= 0) {
        this.doors[d] = this.swings[d] = 0;
        this.slams++;
      }
    }
  }

  /** Lets the bodywork give way, a little too far at first and then back. */
  step(dt: number, motion: Motion = STANDING): void {
    this.swing(dt, motion);
    if (this.settled) return;
    let still = true;
    for (let i = 0; i < 7; i++) {
      const off = this.zones[i] - this.shown[i];
      this.pace[i] += (off * 900 - this.pace[i] * 34) * dt;
      this.shown[i] = Math.min(1.1, Math.max(0, this.shown[i] + this.pace[i] * dt));
      if (Math.abs(off) > 0.001 || Math.abs(this.pace[i]) > 0.01) still = false;
    }
    if (still) {
      this.shown.set(this.zones);
      this.pace.fill(0);
      this.settled = true;
    }
  }
}
