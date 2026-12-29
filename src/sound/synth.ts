/** All sounds of cars, worked out as samples. No recordings: nothing to download and nobody else's rights in them. */
export type Samples = Float32Array<ArrayBuffer>;
type Random = () => number;

/** How an engine is built, as far as one can hear it. */
export interface EngineKind {
  cylinders: number;
  /** Share of the exhaust pulse that differs from cylinder to cylinder: the burble of a big V8. */
  uneven: number;
  /** Resonances of exhaust and body, in Hz, with their share. */
  pipes: [hz: number, share: number, q: number][];
  /** How sharp every single bang is, and how much hiss and rattle there is. */
  bite: number;
  hiss: number;
  idle: number;
  red: number;
  /** Whistle of a turbocharger, 0 to 1. */
  turbo: number;
}
/** In the order of CARS: straight six with turbos, V12, two old V8s, sixteen cylinders with four turbos, and two diesels: van and truck. */
export const ENGINES: EngineKind[] = [
  { cylinders: 6, uneven: 0.1, pipes: [[130, 1, 1.2], [340, 0.8, 1.8], [820, 0.5, 2.5], [2_300, 0.25, 2]], bite: 0.55, hiss: 0.22, idle: 850, red: 7_400, turbo: 0.5 },
  { cylinders: 12, uneven: 0.05, pipes: [[210, 0.7, 1.2], [620, 1, 1.7], [1_450, 0.8, 2.3], [3_300, 0.45, 2]], bite: 0.8, hiss: 0.18, idle: 1_000, red: 9_000, turbo: 0 },
  { cylinders: 8, uneven: 0.55, pipes: [[75, 1.2, 1.4], [170, 1, 1.5], [420, 0.55, 2], [1_300, 0.2, 2]], bite: 0.45, hiss: 0.3, idle: 700, red: 5_600, turbo: 0 },
  { cylinders: 8, uneven: 0.45, pipes: [[85, 1.2, 1.4], [205, 1, 1.5], [520, 0.6, 2], [1_600, 0.25, 2]], bite: 0.5, hiss: 0.28, idle: 750, red: 6_000, turbo: 0 },
  { cylinders: 16, uneven: 0.08, pipes: [[110, 1.1, 1.2], [290, 1, 1.6], [700, 0.6, 2], [1_900, 0.3, 2]], bite: 0.6, hiss: 0.25, idle: 800, red: 6_800, turbo: 0.8 },
  { cylinders: 4, uneven: 0.12, pipes: [[95, 1.1, 1.2], [240, 0.9, 1.6], [700, 0.4, 2], [1_900, 0.25, 2]], bite: 0.6, hiss: 0.35, idle: 800, red: 4_600, turbo: 0.45 },
  { cylinders: 6, uneven: 0.14, pipes: [[60, 1.3, 1.3], [140, 1, 1.5], [390, 0.6, 2], [1_300, 0.25, 2]], bite: 0.55, hiss: 0.4, idle: 600, red: 2_200, turbo: 0.6 },
];

export function dice(seed: number): Random {
  let s = seed;
  return () => {
    s = (s + 0x6d2b79f5) | 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 2 ** 32;
  };
}

/** Lets through what lies around `hz`. Going round twice, the end of a loop runs into its beginning without a click. */
function band(input: Float32Array, hz: number, q: number, rate: number, loop: boolean): Float32Array {
  const w = (2 * Math.PI * Math.min(hz, rate * 0.45)) / rate;
  const alpha = Math.sin(w) / (2 * q);
  const [b0, a0, a1, a2] = [alpha, 1 + alpha, -2 * Math.cos(w), 1 - alpha];
  const out = new Float32Array(input.length);
  let [x1, x2, y1, y2] = [0, 0, 0, 0];
  for (let round = loop ? 0 : 1; round < 2; round++) {
    for (let i = 0; i < input.length; i++) {
      const x = input[i];
      const y = (b0 * (x - x2) - a1 * y1 - a2 * y2) / a0;
      [x2, x1, y2, y1] = [x1, x, y1, y];
      out[i] = y;
    }
  }
  return out;
}

/** To the same loudness, with soft corners where it would be too loud. */
function level(a: Float32Array, rms: number): Samples {
  let sum = 0;
  for (const v of a) sum += v * v;
  const gain = rms / (Math.sqrt(sum / a.length) || 1);
  return Float32Array.from(a, (v) => Math.tanh(v * gain * 1.1) / 1.1);
}

/** An engine running at a steady speed, as a loop of whole turns. `load` is the pedal, from 0 to 1. */
export function engineLoop(kind: EngineKind, rpm: number, load: number, rate: number): Samples {
  const random = dice(kind.cylinders * 1_000 + Math.round(rpm) + Math.round(load * 10));
  // All cylinders fire once in two turns.
  const cycle = (120 / rpm) * rate;
  const cycles = Math.max(6, Math.round((1.5 * rate) / cycle));
  const n = Math.round(cycles * cycle);
  const raw = new Float32Array(n);
  const own = Array.from({ length: kind.cylinders }, (_, i) => ({
    loud: 1 + (random() - 0.5) * 2 * kind.uneven,
    // The two banks of an old V8 do not take turns evenly.
    late: kind.uneven > 0.3 ? [0, 0.03, -0.1, 0.02, 0.08, -0.03, 0.11, -0.06][i % 8] * kind.uneven : (random() - 0.5) * 0.02,
  }));
  const gap = cycle / kind.cylinders;
  const decay = Math.min(gap * 0.9, rate * (0.0032 - 0.0018 * kind.bite)) * (1.25 - 0.35 * load);
  for (let c = 0; c < cycles; c++) {
    own.forEach(({ loud, late }, i) => {
      const start = c * cycle + (i + late) * gap;
      const strong = loud * (1 + (random() - 0.5) * 0.14);
      const length = Math.min(n, Math.ceil(decay * 6));
      for (let k = 0; k < length; k++) {
        const t = k / decay;
        const bang = Math.exp(-t) * Math.min(1, k / (rate * 0.0002)) - 0.35 * Math.exp(-t * 0.45);
        raw[(Math.floor(start) + k + n) % n] += strong * (bang + (random() - 0.5) * kind.hiss * (0.5 + load) * Math.exp(-t * 0.8));
      }
    });
  }
  const out = new Float32Array(n);
  for (const [hz, share, q] of kind.pipes) {
    const part = band(raw, hz, q, rate, true);
    // On the gas the high notes open up.
    const open = share * (hz > 500 ? 0.35 + 0.9 * load : 1);
    for (let i = 0; i < n; i++) out[i] += part[i] * open;
  }
  const mean = raw.reduce((a, b) => a + b, 0) / n;
  for (let i = 0; i < n; i++) out[i] += (raw[i] - mean) * 0.05 * (0.4 + load);
  return level(out, 0.2);
}

/** Noise around some notes, as a loop: tyres, wind, metal on concrete. */
export function hissLoop(seconds: number, bands: [hz: number, share: number, q: number][], flutter: number, rate: number, seed: number): Samples {
  const random = dice(seed);
  const n = Math.round(seconds * rate);
  const raw = Float32Array.from({ length: n }, () => random() * 2 - 1);
  const out = new Float32Array(n);
  for (const [hz, share, q] of bands) {
    const part = band(raw, hz, q, rate, true);
    // Narrow bands let less through: bring each to its share.
    const gain = share * Math.sqrt(q * (4_000 / hz));
    const beats = 3 + Math.floor(random() * 9);
    const phase = random() * 6.28;
    for (let i = 0; i < n; i++) out[i] += part[i] * gain * (1 - flutter * (0.5 + 0.5 * Math.sin((i / n) * beats * 6.283 + phase)));
  }
  return level(out, 0.18);
}

/** A crash: the thud, metal folding, parts ringing on and, when hard, glass. `size` from 0 to 1. */
export function crashSound(size: number, rate: number, seed: number): Samples {
  const random = dice(seed);
  const n = Math.round((0.45 + 1.5 * size) * rate);
  const out = new Float32Array(n);
  // The thud of two heavy bodies.
  for (let i = 0; i < Math.min(n, rate * 0.35); i++) {
    const t = i / rate;
    out[i] += Math.sin(6.283 * (48 * t + 3.2 * (1 - Math.exp(-t * 22)))) * Math.exp(-t * (15 - 6 * size)) * (0.5 + 0.9 * size) * Math.min(1, t * 900);
  }
  // Sheet metal folding: many short tears, thinning out.
  const folds = Math.round(6 + 34 * size);
  const noise = Float32Array.from({ length: n }, () => random() * 2 - 1);
  const [low, mid, high] = [band(noise, 380, 0.9, rate, false), band(noise, 1_250, 1, rate, false), band(noise, 3_600, 0.9, rate, false)];
  for (let f = 0; f < folds; f++) {
    const start = f === 0 ? 0 : random() ** 2.2 * (0.12 + 0.75 * size);
    const long = 0.012 + random() * 0.06 * (0.5 + size);
    const loud = (f === 0 ? 1.7 : 0.35 + random() * 0.8) * Math.exp(-start * 2.2);
    const [a, b, c] = [random() + 0.4, random() + 0.3, random() * 0.8];
    const from = Math.floor(start * rate);
    for (let i = from; i < Math.min(n, from + long * 6 * rate); i++) {
      const t = (i - from) / rate;
      out[i] += (low[i] * a * 2.2 + mid[i] * b * 1.6 + high[i] * c) * loud * Math.exp(-t / long) * Math.min(1, t * 2_500);
    }
  }
  // Panels ring at notes that do not go together.
  for (let k = 0; k < 10 + 12 * size; k++) {
    const hz = 190 * 2 ** (random() * 4.3);
    const start = random() ** 2 * 0.3 * size;
    const fade = 5 + random() * 22 + hz / 400;
    const loud = (0.05 + random() * 0.12) * (0.5 + size * 0.7) * (500 / (hz + 300)) ** 0.4;
    const from = Math.floor(start * rate);
    for (let i = from; i < n; i++) {
      const t = (i - from) / rate;
      const e = Math.exp(-t * fade);
      if (e < 0.001) break;
      out[i] += Math.sin(6.283 * hz * t * (1 + 0.004 * Math.exp(-t * 30))) * e * loud;
    }
  }
  if (size > 0.35) {
    // Glass: a burst, then splinters raining down.
    for (let k = 0; k < 110 * size; k++) {
      const start = k < 25 ? random() * 0.05 : 0.05 + random() ** 1.6 * (n / rate - 0.15);
      const hz = 2_600 + random() * 6_500;
      const fade = 45 + random() * 120;
      const loud = (0.03 + random() * 0.07) * (k < 25 ? 1.6 : 1) * Math.exp(-start * 1.3);
      const from = Math.floor(start * rate);
      for (let i = from; i < Math.min(n, from + rate * 0.12); i++) {
        const t = (i - from) / rate;
        out[i] += Math.sin(6.283 * hz * t) * Math.exp(-t * fade) * loud;
      }
    }
  }
  let peak = 0;
  for (const v of out) peak = Math.max(peak, Math.abs(v));
  const tail = rate * 0.04;
  return Float32Array.from(out, (v, i) => Math.tanh((v / peak) * 1.8) * 0.95 * Math.min(1, (n - i) / tail));
}

/** A loose part hitting the road. */
export function clatterSound(rate: number, seed: number): Samples {
  const random = dice(seed);
  const n = Math.round(0.4 * rate);
  const out = new Float32Array(n);
  const notes = Array.from({ length: 9 }, () => ({ hz: 320 + random() ** 1.5 * 4_200, fade: 14 + random() * 45, loud: 0.3 + random() }));
  for (const knock of [0, 0.045 + random() * 0.05, 0.13 + random() * 0.08]) {
    for (const { hz, fade, loud } of notes) {
      const from = Math.floor(knock * rate);
      for (let i = from; i < n; i++) {
        const t = (i - from) / rate;
        out[i] += (Math.sin(6.283 * hz * t) * loud + (random() - 0.5) * Math.exp(-t * 200)) * Math.exp(-t * fade) * Math.exp(-knock * 9);
      }
    }
  }
  let peak = 0;
  for (const v of out) peak = Math.max(peak, Math.abs(v));
  return Float32Array.from(out, (v, i) => (v / peak) * 0.8 * Math.min(1, (n - i) / (rate * 0.03)));
}

/** The wail of a police siren, up and down once, as a loop. */
export function sirenLoop(rate: number): Samples {
  const long = 3.2;
  const n = Math.round(rate * long);
  const pitch = (i: number) => 640 + 760 * (0.5 - 0.5 * Math.cos((2 * Math.PI * i) / n)) ** 0.8;
  let turns = 0;
  for (let i = 0; i < n; i++) turns += pitch(i) / rate;
  // Whole turns only, so that the end runs into the beginning.
  const fit = Math.round(turns) / turns;
  const out = new Float32Array(n);
  let t = 0;
  for (let i = 0; i < n; i++) {
    t += (pitch(i) / rate) * fit * 2 * Math.PI;
    out[i] = Math.sin(t) + 0.45 * Math.sin(2 * t) + 0.3 * Math.sin(3 * t) + 0.12 * Math.sin(5 * t);
  }
  return level(out, 0.3);
}

/** Clutch, gears and the turning engine: only for the ear. */
export class Gearbox {
  gear = 1;
  rpm = 800;
  /** Seconds left of a gear change, with the engine off the load. */
  shifting = 0;
  /** Set for one moment when the driver lets go of the pedal at high revs. */
  popping = false;
  /** How far the turbos are up to speed. */
  boost = 0;
  private pedal = 0;

  /** `top` is the top speed of the car; speeds in m/s. */
  update(dt: number, kind: EngineKind, top: number, speed: number, throttle: number): void {
    const pace = Math.abs(speed);
    // The speed at which each gear reaches the red line.
    const reach = (g: number) => top * [0.17, 0.29, 0.43, 0.59, 0.78, 1.04][g - 1];
    const at = (g: number) => (kind.red * pace) / reach(g);
    this.shifting = Math.max(0, this.shifting - dt);
    if (speed < -0.3) this.gear = 1;
    else if (!this.shifting) {
      const up = kind.red * (0.5 + 0.45 * throttle);
      if (this.gear < 6 && at(this.gear) > up) this.change(1);
      else if (this.gear > 1 && at(this.gear - 1) < up * 0.74) this.change(-1);
    }
    // Pulling away, the clutch slips and the engine runs ahead of the wheels.
    const slip = this.gear === 1 ? (kind.idle + throttle * kind.red * 0.38) * Math.max(0, 1 - pace / (reach(1) * 0.6)) : 0;
    const want = Math.min(kind.red * 1.01, Math.max(kind.idle, at(this.gear), slip));
    this.rpm += (want - this.rpm) * (1 - Math.exp(-dt * (this.shifting ? 16 : 11)));
    this.popping = this.pedal > 0.5 && throttle < 0.2 && this.rpm > kind.red * 0.55;
    this.pedal = throttle;
    this.boost += ((throttle * this.rpm) / kind.red - this.boost) * (1 - Math.exp(-dt * (throttle ? 1.6 : 5)));
  }

  private change(by: number): void {
    this.gear += by;
    this.shifting = 0.16;
  }
}
