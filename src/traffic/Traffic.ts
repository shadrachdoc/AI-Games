import { CARS, isPolice, pickCar, POLICE_CAR, POLICE_VAN } from '../cars/models.ts';
import { axisOf, clash, type Entry, lightAt, type Network, type Node, type Pose, type Track } from './network.ts';
import { dragRig, makeRig, type Rig, RIG, RIG_PAINTS, RIG_TAIL } from './rig.ts';

export interface TrafficCar extends Pose {
  model: number;
  paint: number;
  track: Track;
  /** Distance along the track of the middle of the car, and speed in m/s. */
  s: number;
  v: number;
  /** The rest of the route, a few tracks ahead. */
  route: { track: Track; at: number; leave: number }[];
  /** Where to leave this track. */
  leave: number;
  /** Rise of the road ahead, as a slope. */
  slope: number;
  braking: boolean;
  spin: number;
  steer: number;
  /** Everyone keeps to a slightly different share of the limit. */
  pace: number;
  still: number;
  entered: Node | null;
  /** Set when this is a tanker truck: its trailer. `s` is then the middle of the front half, and `model` means nothing. */
  rig: Rig | null;
  /** Junctions the trailer is still in, and how far it has to go. */
  clearing: { node: Node; left: number }[];
}
/** Something in the road that is not traffic, such as the player or a wreck. */
export interface Obstacle { x: number; y: number; z: number; vx: number; vz: number; radius: number }
export interface Viewer { x: number; y: number; z: number; /** Direction of view on the ground. */ dx: number; dz: number }

const PULL = 2.2;
const BRAKE = 3;
const HARD = 8;
const GAP = 2;
const HEADWAY = 1.2;
/** Cars exist within this distance of the viewer, and appear out of sight. */
const REACH = 420;
const APPEAR = 240;
/** City traffic starts out closer in, where buildings hide it and it gets seen. */
const CITY_REACH = 310;
const CITY_LIMIT = 18;
const MOST = 120;
/** Metres of lane for each car. */
const SPACING = { city: 85, main: 110, country: 260 };

/** One in so many is a tanker truck; there is soon one about, and never a whole column of them. */
const TANKERS = 0.05;
const TANKERS_MOST = 6;
const TANKER_LIMIT = 23;
/** Patrols of the police in a city: usually two or three about. */
const POLICE_MOST = 3;

/** From the middle of a car to its front, and to its back. */
const front = (c: TrafficCar) => (c.rig ? RIG.nose : (CARS[c.model].max[2] - CARS[c.model].min[2]) / 2) + 0.1;
const back = (c: TrafficCar) => (c.rig ? RIG_TAIL : (CARS[c.model].max[2] - CARS[c.model].min[2]) / 2) + 0.1;

export class Traffic {
  readonly cars: TrafficCar[] = [];
  time = 0;
  on = true;
  private readonly network: Network;
  private readonly random: () => number;
  private places: Entry[] = [];
  private placesAt = { x: Infinity, z: Infinity };
  private wanted = 0;
  private fresh = true;

  constructor(network: Network, random: () => number = Math.random) {
    this.network = network;
    this.random = random;
  }

  update(dt: number, viewer: Viewer, obstacles: Obstacle[]): void {
    this.time += dt;
    this.populate(viewer);
    // The back of a trailer may still be on a road its front half has left.
    const tails = this.cars.flatMap((c) => (c.rig ? [4, RIG.back - 1].map((d) => ({
      car: c, x: c.rig!.x - c.rig!.tx * d, y: c.rig!.y - c.rig!.slope * d, z: c.rig!.z - c.rig!.tz * d, vx: c.rig!.tx * c.v, vz: c.rig!.tz * c.v, radius: 1.1,
    })) : []));
    for (const car of this.cars) this.think(car, dt, tails.length ? [...obstacles, ...tails.filter((t) => t.car !== car)] : obstacles);
    for (const car of this.cars) this.move(car, dt);
  }

  remove(car: TrafficCar): void {
    const i = this.cars.indexOf(car);
    if (i < 0) return;
    this.cars.splice(i, 1);
    this.leaveTrack(car);
    for (const node of [car.entered, car.track.crossing?.node, ...car.clearing.map((c) => c.node)]) node?.busy.delete(car);
    car.route[0]?.track.crossing?.node.waiting.delete(car);
  }

  // ---- Coming and going
  private populate(viewer: Viewer): void {
    if (Math.hypot(viewer.x - this.placesAt.x, viewer.z - this.placesAt.z) > 60) {
      if (Math.hypot(viewer.x - this.placesAt.x, viewer.z - this.placesAt.z) > REACH) this.fresh = true;
      this.placesAt = { x: viewer.x, z: viewer.z };
      this.places = this.network.near(viewer.x, viewer.z, REACH).filter(({ track, at }) => {
        const p = track.pose(at);
        return Math.hypot(p.x - viewer.x, p.z - viewer.z) < (track.limit(at) < CITY_LIMIT ? CITY_REACH : REACH - 20);
      });
      let sum = 0;
      const seen = new Set<Track>();
      for (const { track } of this.places) {
        if (seen.has(track)) continue;
        seen.add(track);
        const city = track.limit(track.length / 2) < CITY_LIMIT;
        sum += Math.min(track.length, REACH * 1.5) / (city ? SPACING.city : track.main ? SPACING.main : SPACING.country);
      }
      this.wanted = Math.min(MOST, Math.round(sum));
    }
    for (let i = this.cars.length - 1; i >= 0; i--) {
      const c = this.cars[i];
      const d = Math.hypot(c.x - viewer.x, c.z - viewer.z);
      const behind = (c.x - viewer.x) * viewer.dx + (c.z - viewer.z) * viewer.dz < 0;
      if (!this.on || d > REACH + 30 || (c.still > 45 && (behind ? d > 40 : d > 200))) this.remove(c);
    }
    if (!this.on || viewer.y > 900 || !this.places.length) return;
    const tries = this.fresh ? this.wanted * 4 : 2;
    for (let i = 0; i < tries && this.cars.length < this.wanted; i++) this.spawn(viewer);
    this.fresh = false;
  }

  private spawn(viewer: Viewer): void {
    const { track, at } = this.places[Math.floor(this.random() * this.places.length)];
    const p = track.pose(at);
    const d = Math.hypot(p.x - viewer.x, p.z - viewer.z);
    const behind = (p.x - viewer.x) * viewer.dx + (p.z - viewer.z) * viewer.dz < -10;
    if (d < 25 || (!this.fresh && d < (behind ? 90 : APPEAR))) return;
    const near = (c: { x: number; y: number; z: number }, reach: number) => Math.hypot(c.x - p.x, c.z - p.z) < reach && Math.abs(c.y - p.y) < 4;
    if (this.cars.some((c) => near(c, 16) || (c.rig && near(c.rig, 24)))) return;
    const tankers = this.cars.reduce((n, c) => n + Number(c.rig !== null), 0);
    const straight = !track.crossing && at > RIG_TAIL + 2 && at < track.length - 12;
    const tanker = straight && tankers < TANKERS_MOST && this.random() < (tankers || this.cars.length < 8 ? TANKERS : 0.35) && !this.cars.some((c) => near(c, 32));
    const patrols = this.cars.reduce((n, c) => n + Number(!c.rig && isPolice(c)), 0);
    const police = !tanker && track.limit(at) < CITY_LIMIT && patrols < POLICE_MOST && this.random() < (patrols ? 0.05 : 0.2);
    const car: TrafficCar = {
      ...p, ...(police ? (this.random() < 0.35 ? POLICE_VAN : POLICE_CAR) : pickCar(this.random())), track, s: at, v: track.limit(at) * 0.7, route: [], leave: track.length, slope: 0, braking: false,
      spin: 0, steer: 0, pace: 0.85 + this.random() * 0.2, still: 0, entered: null, clearing: [],
      rig: tanker ? makeRig(Math.floor(this.random() * RIG_PAINTS), p, (d) => track.pose(at - d)) : null,
    };
    this.plan(car);
    if (car.leave <= at) return;
    this.cars.push(car);
    track.cars.push(car);
    track.cars.sort((a, b) => a.s - b.s);
  }

  /** Decides the way for the next few hundred metres. */
  private plan(car: TrafficCar): void {
    if (!car.route.length) car.leave = this.choose(car.track, car.s, car);
    for (let i = car.route.length; i < 4; i++) {
      const last = car.route[i - 1];
      if (!last) break;
      const holder = { route: car.route, rig: car.rig };
      last.leave = this.choose(last.track, last.at, holder);
      if (holder.route.length === i) break;
    }
  }

  /** Adds the next track to the route, and returns where the given one is left. */
  private choose(track: Track, from: number, car: { route: TrafficCar['route']; rig: Rig | null }): number {
    const ways = track.onward();
    const exits = track.exits.filter((e) => e.s > from + 30);
    const exit = exits.length && (!ways.length || this.random() < 0.25) ? exits[Math.floor(this.random() * exits.length)] : null;
    if (exit) {
      car.route.push({ track: exit.to, at: 0, leave: exit.to.length });
      return exit.s;
    }
    if (!ways.length) return track.length;
    // A long truck goes round a corner only where it has to.
    const weight = (e: Entry) => (e.track.crossing && e.track.crossing.turn !== 'straight' ? (car.rig ? 0.001 : 1) : 3);
    let r = this.random() * ways.reduce((n, e) => n + weight(e), 0);
    const way = ways.find((e) => (r -= weight(e)) <= 0) ?? ways[0];
    car.route.push({ track: way.track, at: way.at, leave: way.track.length });
    return track.length;
  }

  // ---- Driving
  private think(car: TrafficCar, dt: number, obstacles: Obstacle[]): void {
    const half = front(car);
    const limit = car.rig ? Math.min(TANKER_LIMIT, car.track.limit(car.s) * 0.85) : car.track.limit(car.s) * car.pace;
    const pull = car.rig ? 1.3 : PULL;
    let want = limit;
    // Slow down for bends in the road itself.
    const far = Math.max(8, car.v * 1.6);
    const bend = this.ahead(car, far);
    if (bend) {
      const turn = Math.abs(Math.atan2(car.tx * bend.tz - car.tz * bend.tx, car.tx * bend.tx + car.tz * bend.tz));
      want = Math.min(want, Math.max(4, Math.sqrt(((car.rig ? 1.6 : 3.2) * far) / Math.max(turn, 0.01))));
    }

    let a = pull * (1 - (car.v / Math.max(1, want)) ** 4);
    const follow = (gap: number, speed: number) => {
      const wish = GAP + Math.max(0, car.v * HEADWAY + (car.v * (car.v - speed)) / (2 * Math.sqrt(pull * BRAKE)));
      a = Math.min(a, pull * (1 - (car.v / Math.max(1, want)) ** 4 - (wish / Math.max(0.3, gap)) ** 2));
    };
    /** To come to rest exactly at a line. */
    const stop = (gap: number) => {
      if (gap < 0.4) a = Math.min(a, -HARD);
      else if (gap < car.v * car.v / (2 * BRAKE) + car.v * 0.4 + 1) a = Math.min(a, -(car.v * car.v) / (2 * Math.max(0.3, gap - 0.3)) - (car.v < 0.5 ? 1 : 0));
    };

    const look = 25 + (car.v * car.v) / BRAKE;
    // The car in front, on this track or further along the route.
    let to = 0;
    let track = car.track;
    let from = car.s;
    let leave = car.leave;
    for (let k = -1; k < car.route.length && to < look; k++) {
      if (k >= 0) {
        const next = car.route[k];
        const cross = next.track.crossing;
        const line = to - half;
        if (cross && cross.node.busy.get(car) === next.track && this.isRed(cross.node, next.track) && line > (car.v * car.v) / (2 * HARD * 0.7) + 0.3) cross.node.busy.delete(car);
        if (cross && cross.node.busy.get(car) !== next.track && !this.mayEnter(car, next.track, k, line)) stop(line);
        else if (!cross && (next.at > 0 || track.exits.length === 0) && next.at > 0 && line < 30 && !this.gapFor(car, next.track, next.at)) stop(line);
        // Arrive slowly enough for what comes next.
        const slow = next.track.limit(next.at) * Math.max(1, car.pace);
        if (slow < car.v) a = Math.min(a, -(car.v * car.v - slow * slow) / (2 * Math.max(1, line)) > -1 ? a : -(car.v * car.v - slow * slow) / (2 * Math.max(1, line)));
        [track, from, leave] = [next.track, next.at, next.leave];
      }
      let ahead: TrafficCar | null = null;
      for (const other of track.cars as TrafficCar[]) if (other !== car && other.s > from - (k >= 0 ? 6 : 0) && (other.s > from || k >= 0) && (!ahead || other.s < ahead.s)) ahead = other;
      if (ahead) {
        follow(to + ahead.s - from - half - back(ahead), ahead.v);
        break;
      }
      to += leave - from;
    }
    if (!car.route.length) stop(car.leave - car.s - half);

    // The player, wrecks and anything else standing in the way.
    for (const o of obstacles) {
      const [rx, rz] = [o.x - car.x, o.z - car.z];
      const f = rx * car.tx + rz * car.tz;
      if (f < 0 || f > look + 10 || Math.abs(o.y - car.y) > 3.5) continue;
      const q = this.ahead(car, f) ?? car;
      const side = Math.abs((o.x - q.x) * -q.tz + (o.z - q.z) * q.tx);
      if (side < 1.05 + o.radius && Math.hypot(o.x - q.x, o.z - q.z) < o.radius + 4) follow(f - half - o.radius * 1.3, Math.max(0, o.vx * q.tx + o.vz * q.tz));
    }

    a = Math.max(-HARD, a);
    car.braking = a < -0.6 || (car.v < 0.3 && a < 0.2);
    car.v = Math.max(0, car.v + a * dt);
    car.still = car.v < 0.2 ? car.still + dt : 0;
  }

  private isRed(node: Node, path: Track): boolean {
    return node.kind === 'signals' && node.arms.length > 2 && lightAt(node, this.time) !== axisOf(path.pose(0));
  }

  /** Whether the car may drive onto a path across a junction; if so, the path is kept free for it. */
  private mayEnter(car: TrafficCar, path: Track, k: number, line: number): boolean {
    const { node, turn } = path.crossing!;
    const reach = (car.v * car.v) / (2 * BRAKE) + (car.track.main ? 14 : 5);
    if (line > reach) return true; // too early to decide
    // Too close to stop when the light changes: carry on.
    if (this.isRed(node, path) && line > (car.v * car.v) / (2 * HARD * 0.7)) return false;
    const patience = node.waiting.get(car);
    const hold = () => {
      if (car.v < 1 && !patience) node.waiting.set(car, { path, since: this.time });
      return false;
    };
    for (const [other, taken] of node.busy) if (other !== car && clash(path, taken)) return hold();
    // An endless stream lets those in who have been waiting much longer.
    for (const [other, w] of node.waiting) {
      if (other !== car && this.time - w.since > (car.track.main ? 10 : 5) && w.since < (patience?.since ?? this.time) && clash(path, w.path)) return hold();
    }
    // Nobody waits in the middle of a crossing.
    const beyond = car.route[k + 1];
    if (beyond && turn !== 'u-turn') {
      for (const other of beyond.track.cars as TrafficCar[]) if (other !== car && other.s < 6 + back(car) + (other.rig ? RIG_TAIL - 2 : 0) && other.v < 2) { node.waiting.delete(car); return false; }
      let queued = 0;
      for (const [other, taken] of node.busy) if (other !== car && taken.onward()[0]?.track === beyond.track) queued++;
      if (queued > 1) { node.waiting.delete(car); return false; }
    }
    node.busy.set(car, path);
    node.waiting.delete(car);
    car.entered = node;
    return true;
  }

  /** Room to merge into moving traffic. */
  private gapFor(car: TrafficCar, track: Track, at: number): boolean {
    return !(track.cars as TrafficCar[]).some((o) => o !== car && o.s > at - 8 - o.v * 2 && o.s < at + 4.5 + back(o));
  }

  /** Where the car will be after `d` metres. */
  private ahead(car: TrafficCar, d: number): Pose | null {
    let left = car.s + d;
    if (left <= car.leave) return car.track.pose(left);
    left -= car.leave;
    for (const r of car.route) {
      if (r.at + left <= r.leave) return r.track.pose(r.at + left);
      left -= r.leave - r.at;
    }
    return null;
  }

  private leaveTrack(car: TrafficCar): void {
    const i = car.track.cars.indexOf(car);
    if (i >= 0) car.track.cars.splice(i, 1);
  }

  private move(car: TrafficCar, dt: number): void {
    car.s += car.v * dt;
    for (const c of car.clearing) if ((c.left -= car.v * dt) <= 0) c.node.busy.delete(car);
    if (car.clearing.length) car.clearing = car.clearing.filter((c) => c.left > 0);
    while (car.s >= car.leave) {
      const next = car.route.shift();
      if (!next) {
        car.s = car.leave;
        car.v = 0;
        car.still += 60; // nowhere to go: it disappears once nobody is looking
        break;
      }
      const over = car.s - car.leave;
      const left = car.track.crossing?.node;
      this.leaveTrack(car);
      if (left && car.rig) car.clearing.push({ node: left, left: RIG_TAIL });
      else left?.busy.delete(car);
      if (left && car.entered === left) car.entered = null;
      car.track = next.track;
      car.s = next.at + over;
      car.leave = next.leave;
      car.track.cars.push(car);
      car.track.cars.sort((a, b) => a.s - b.s);
      this.plan(car);
    }
    const p = car.track.pose(car.s);
    const next = this.ahead(car, 1.4);
    if (next) {
      car.slope += ((next.y - p.y) / 1.4 - car.slope) * Math.min(1, dt * 8);
      const turn = Math.atan2(p.tz * next.tx - p.tx * next.tz, p.tx * next.tx + p.tz * next.tz);
      car.steer += (Math.max(-0.6, Math.min(0.6, turn * 2)) - car.steer) * Math.min(1, dt * 10);
    }
    Object.assign(car, p);
    car.spin = (car.spin + (car.v * dt) / (car.rig ? RIG.wheel : CARS[car.model].hubs[0][1])) % (Math.PI * 2);
    if (car.rig) dragRig(car.rig, p, car.slope);
  }
}
