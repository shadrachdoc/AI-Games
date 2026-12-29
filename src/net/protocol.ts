import { LOST_MOST } from '../cars/damage.ts';
import { CARS } from '../cars/models.ts';
import { HALF_MAP } from '../config.ts';

/** What players' browsers and the server say to each other, as JSON over a WebSocket. */
export const SOCKET_PATH = '/players';
export const PLAYERS_MOST = 16;
export const NAME_LONGEST = 20;
/** Milliseconds between two reports of where a player is. */
export const REPORT_EVERY = 50;
/** Players within this many metres hear everything from each other; those further away only where they are, once a second. */
export const EARSHOT = 3_000;
/** The most speed one car can give another, in m/s each way. */
export const BUMP_MOST = 40;

type Three = [number, number, number];
export type Mode = 'fly' | 'walk' | 'drive';
export interface CarState {
  model: number;
  paint: number;
  /** Middle of the body, turn as a quaternion, and speed in m/s. */
  p: Three;
  q: [number, number, number, number];
  v: Three;
  brake: boolean;
  reverse: boolean;
  steer: number;
  /** How bent each zone is, from 0 to 100, and the bits of what has come off. */
  harm: number[];
}
/** Where a player is; `at` is the time on the player's own clock. The car is there also when left standing. */
export interface AtMessage { t: 'at'; at: number; mode: Mode; p: Three; yaw: number; car: CarState | null }
/** A parked car was taken, or knocked away. */
export interface GoneMessage { t: 'gone'; key: string; hit: boolean }
/** One half of a tanker truck on the road: where, which way it faces and its slope. */
export interface HalfPose { x: number; y: number; z: number; tx: number; tz: number; slope: number }
export interface BoomMessage { t: 'boom'; front: HalfPose; rig: HalfPose }
/** Player `to` was hit and gets this much speed from it, in m/s east and south. */
export interface BumpMessage { t: 'bump'; to: number; v: [number, number] }
/** `key` tells a player who lost the connection from somebody new of the same name. */
export interface JoinMessage { t: 'join'; name: string; key: string }
export type ToServer = JoinMessage | AtMessage | GoneMessage | BoomMessage | BumpMessage;

export interface Person { id: number; name: string; at: AtMessage | null }
export type ToPlayer =
  | { t: 'welcome'; id: number; name: string; people: Person[]; gone: string[] }
  | { t: 'full' }
  | { t: 'came'; id: number; name: string }
  | { t: 'left'; id: number }
  | (AtMessage & { id: number })
  | (GoneMessage & { id: number })
  | (BoomMessage & { id: number })
  | (BumpMessage & { id: number });

/** A name fit to show: no invisible or control characters, single spaces, not too long. */
export function cleanName(raw: unknown): string {
  const text = typeof raw === 'string' ? raw.slice(0, 200).normalize('NFC') : '';
  const plain = text.replace(/[\p{Cc}\p{Cf}\p{Co}\p{Cs}\p{Zl}\p{Zp}]/gu, ' ').replace(/\p{M}{3,}/gu, '').replace(/\s+/g, ' ').trim();
  return [...plain].slice(0, NAME_LONGEST).join('').trim() || 'Player';
}

type Bag = Record<string, unknown>;
const bag = (v: unknown): v is Bag => typeof v === 'object' && v !== null && !Array.isArray(v);
const within = (v: unknown, most: number): v is number => typeof v === 'number' && Number.isFinite(v) && Math.abs(v) <= most;
const list = (v: unknown, size: number, most: number) => (Array.isArray(v) && v.length === size && v.every((n) => within(n, most)) ? (v as number[]) : null);
const whole = (v: unknown, below: number): v is number => Number.isInteger(v) && (v as number) >= 0 && (v as number) < below;
const HIGH = 30_000;
const EDGE = HALF_MAP + 1_000;
const place = (v: unknown): Three | null => {
  const p = list(v, 3, EDGE);
  return p && Math.abs(p[1]) <= HIGH ? (p as Three) : null;
};

function readCar(v: unknown): CarState | null {
  if (!bag(v) || !whole(v.model, CARS.length) || !whole(v.paint, CARS[v.model].paints.length)) return null;
  const [p, q, speed] = [place(v.p), list(v.q, 4, 1.01), list(v.v, 3, 500)];
  if (!p || !q || !speed || !within(v.steer, 2)) return null;
  const harm = Array.isArray(v.harm) && v.harm.length === 8 && v.harm.every((h, i) => whole(h, i < 7 ? 101 : LOST_MOST)) ? (v.harm as number[]) : null;
  if (!harm) return null;
  const long = Math.hypot(...q);
  if (long < 0.9 || long > 1.1) return null;
  return { model: v.model, paint: v.paint, p, q: q as CarState['q'], v: speed as Three, brake: v.brake === true, reverse: v.reverse === true, steer: v.steer, harm };
}

function readHalf(v: unknown): HalfPose | null {
  if (!bag(v) || !place([v.x, v.y, v.z]) || !within(v.tx, 1.01) || !within(v.tz, 1.01) || !within(v.slope, 2)) return null;
  if (Math.abs(Math.hypot(v.tx, v.tz) - 1) > 0.05) return null;
  return { x: v.x as number, y: v.y as number, z: v.z as number, tx: v.tx, tz: v.tz, slope: v.slope };
}

/** Reads a message from a player. Anything that is not exactly as expected gives null; nothing extra is passed on. */
export function readMessage(text: string): ToServer | null {
  let m: unknown;
  try {
    m = JSON.parse(text);
  } catch {
    return null;
  }
  if (!bag(m)) return null;
  if (m.t === 'join') return typeof m.key === 'string' && /^[\w-]{8,64}$/.test(m.key) ? { t: 'join', name: cleanName(m.name), key: m.key } : null;
  if (m.t === 'at') {
    const p = place(m.p);
    const car = m.car === null ? null : readCar(m.car);
    if (!p || !within(m.at, 1e13) || !within(m.yaw, 1e6) || (m.car !== null && !car)) return null;
    if (m.mode !== 'fly' && m.mode !== 'walk' && !(m.mode === 'drive' && car)) return null;
    return { t: 'at', at: m.at, mode: m.mode as Mode, p, yaw: m.yaw, car };
  }
  if (m.t === 'gone') return typeof m.key === 'string' && /^-?\d{1,4}\/-?\d{1,4}\/\d{1,5}$/.test(m.key) ? { t: 'gone', key: m.key, hit: m.hit === true } : null;
  if (m.t === 'bump') {
    const v = list(m.v, 2, BUMP_MOST);
    return v && whole(m.to, PLAYERS_MOST) ? { t: 'bump', to: m.to, v: v as [number, number] } : null;
  }
  if (m.t === 'boom') {
    const [front, rig] = [readHalf(m.front), readHalf(m.rig)];
    return front && rig ? { t: 'boom', front, rig } : null;
  }
  return null;
}
