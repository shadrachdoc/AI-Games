import { CARS } from '../cars/models.ts';
import { speakers } from './speakers.ts';
import { clatterSound, crashSound, ENGINES, engineLoop, Gearbox, hissLoop, type Samples, sirenLoop } from './synth.ts';

interface Place { x: number; y: number; z: number }
export interface Driven { model: number; speed: number; throttle: number; handbrake: boolean; /** Sideways slide in m/s. */ slide: number; grounded: boolean }
export interface Ear extends Place { rx: number; rz: number }
export interface Passing extends Place { id: object; model: number; speed: number; truck: boolean; siren?: boolean }

/** Engine speeds, as shares of the red line, at which each engine is worked out; in between two are mixed. */
const STEPS = [0.14, 0.34, 0.62, 0.95];
const VOICES = 5;
const HEARD = 90;
const SOUND_SPEED = 340;

interface Engine { nodes: { sources: AudioBufferSourceNode[]; on: GainNode; off: GainNode; rpm: number }[]; out: GainNode; stop(): void }
interface Loop { gain: GainNode; source: AudioBufferSourceNode }
interface Voice { id: object | null; source: AudioBufferSourceNode; gain: GainNode; tyres: GainNode; pan: StereoPannerNode; tone: BiquadFilterNode }

/** What the player hears of cars: the own engine through its gears, tyres, wind, passing cars, crashes and falling parts. */
export class CarSounds {
  /** Can be shared: they are always the same. */
  readonly buffers: Map<string, AudioBuffer>;
  /** How fast time runs; slower means deeper. */
  private tempo = 1;
  private engine: (Engine & { model: number }) | null = null;
  private readonly loops = new Map<string, Loop>();
  private readonly voices: Voice[] = [];
  private readonly sirens: { id: object | null; source: AudioBufferSourceNode; gain: GainNode; pan: StereoPannerNode }[] = [];
  private readonly box = new Gearbox();
  private lastCrash = { time: -1, force: 0 };
  private rubbing = 0;
  private ear: Ear = { x: 0, y: 0, z: 0, rx: 1, rz: 0 };
  private ready = false;

  constructor(buffers = new Map<string, AudioBuffer>()) {
    this.buffers = buffers;
  }

  /** Nothing can sound before the player has clicked; call this once that has happened. */
  start(): void {
    if (this.ready) return;
    try {
      speakers();
      this.ready = true;
      // The rest is worked out before the first crash, not during it.
      for (const size of [0.12, 0.45, 1]) for (let i = 0; i < 3; i++) this.buffer(`crash${size}/${i}`, (r) => crashSound(size, r, i + size * 100));
      for (let i = 0; i < 4; i++) this.buffer(`clatter${i}`, (r) => clatterSound(r, i + 7));
    } catch (e) {
      console.warn('No sound:', e);
    }
  }

  private buffer(key: string, make: (rate: number) => Samples): AudioBuffer {
    let b = this.buffers.get(key);
    if (!b) {
      const { audio } = speakers();
      const data = make(audio.sampleRate);
      b = audio.createBuffer(1, data.length, audio.sampleRate);
      b.copyToChannel(data, 0);
      this.buffers.set(key, b);
    }
    return b;
  }

  private play(b: AudioBuffer, to: AudioNode, loop: boolean, when = 0): AudioBufferSourceNode {
    const source = speakers().audio.createBufferSource();
    source.buffer = b;
    source.loop = loop;
    source.connect(to);
    source.start(when, loop ? Math.random() * b.duration : 0);
    return source;
  }

  private makeEngine(model: number): Engine & { model: number } {
    const { audio, out: to } = speakers();
    const kind = ENGINES[model];
    const out = audio.createGain();
    out.gain.value = 0;
    out.connect(to);
    const nodes = STEPS.map((share) => {
      const rpm = kind.red * share;
      const [on, off] = [1, 0.1].map((load) => {
        const gain = audio.createGain();
        gain.gain.value = 0;
        gain.connect(out);
        return { gain, source: this.play(this.buffer(`engine${model}/${share}/${load}`, (r) => engineLoop(kind, rpm, load, r)), gain, true) };
      });
      return { sources: [on.source, off.source], on: on.gain, off: off.gain, rpm };
    });
    return {
      model, nodes, out,
      stop: () => {
        out.gain.setTargetAtTime(0, audio.currentTime, 0.05);
        nodes[0].sources[0].onended = () => out.disconnect();
        for (const n of nodes) for (const s of n.sources) s.stop(audio.currentTime + 0.4);
      },
    };
  }

  /** A sound that is always there and only gets louder and softer. */
  private loop(name: string, make: (rate: number) => Samples, loudness: number, pitch = 1): void {
    let l = this.loops.get(name);
    if (!l) {
      if (loudness < 0.002) return;
      const { audio, out } = speakers();
      const gain = audio.createGain();
      gain.gain.value = 0;
      gain.connect(out);
      l = { gain, source: this.play(this.buffer(name, make), gain, true) };
      this.loops.set(name, l);
    }
    const now = speakers().audio.currentTime;
    l.gain.gain.setTargetAtTime(loudness, now, 0.04);
    l.source.playbackRate.setTargetAtTime(pitch * this.tempo, now, 0.05);
  }

  /** Every frame. `ear` is where one listens, with the direction of its right side; `car` is the one being driven. */
  update(dt: number, ear: Ear, car: Driven | null, passing: Passing[], tempo = 1): void {
    this.ear = ear;
    this.tempo = 0.45 + 0.55 * tempo;
    if (!this.ready) return;
    const { audio } = speakers();
    const now = audio.currentTime;
    if (this.engine && this.engine.model !== car?.model) {
      this.engine.stop();
      this.engine = null;
    }
    if (car) {
      this.engine ??= this.makeEngine(car.model);
      const kind = ENGINES[car.model];
      const { box } = this;
      box.update(dt, kind, CARS[car.model].top, car.speed, Math.abs(car.throttle));
      const load = box.shifting ? 0.05 : Math.abs(car.throttle);
      const share = box.rpm / kind.red;
      const { nodes } = this.engine;
      nodes.forEach((n, i) => {
        // Each step fades into the next.
        const [below, above] = [STEPS[i - 1] ?? -1, STEPS[i + 1] ?? 9];
        const w = share <= STEPS[i] ? (i === 0 ? 1 : Math.max(0, (share - below) / (STEPS[i] - below))) : i === nodes.length - 1 ? 1 : Math.max(0, (above - share) / (above - STEPS[i]));
        const side = Math.sin((w * Math.PI) / 2);
        n.on.gain.setTargetAtTime(side * Math.sqrt(load), now, 0.03);
        n.off.gain.setTargetAtTime(side * Math.sqrt(1 - load) * 0.75, now, 0.03);
        for (const s of n.sources) s.playbackRate.setTargetAtTime((box.rpm / n.rpm) * this.tempo, now, 0.02);
      });
      this.engine.out.gain.setTargetAtTime(0.32 + 0.38 * share * (0.4 + 0.6 * load), now, 0.05);
      if (box.popping) for (let i = 0; i < 2 + Math.random() * 3; i++) this.shot('clatter0', 0.1 + Math.random() * 0.12, 0.28 + Math.random() * 0.12, 0, now + 0.05 + i * 0.07 + Math.random() * 0.05, 700);
      this.loop('turbo', (r) => hissLoop(1.7, [[3_100, 1, 22], [6_200, 0.3, 20]], 0.15, r, 5), kind.turbo * box.boost ** 2 * 0.1, 0.45 + box.boost * 0.75);
    } else this.loop('turbo', () => new Float32Array(1), 0);
    const pace = car ? Math.abs(car.speed) : 0;
    const sliding = car?.grounded ? Math.min(1, Math.max(0, (Math.abs(car.slide) - 1.6) / 5) + (car.handbrake && pace > 4 ? 0.5 : 0)) : 0;
    this.loop('skid', (r) => hissLoop(2.3, [[880, 1, 18], [1_190, 0.9, 22], [1_760, 0.35, 16], [420, 0.25, 2]], 0.5, r, 11), sliding * 0.42, 0.88 + Math.min(0.3, pace * 0.008));
    this.loop('road', (r) => hissLoop(3.1, [[95, 1, 0.8], [260, 0.6, 0.9], [900, 0.16, 0.8]], 0.2, r, 12), car?.grounded ? Math.min(0.3, pace * 0.0075) : 0, 0.7 + Math.min(0.8, pace * 0.012));
    this.loop('wind', (r) => hissLoop(4.3, [[420, 1, 0.7], [1_300, 0.5, 0.7]], 0.45, r, 13), Math.min(0.4, (pace / 75) ** 2 * 0.4), 0.8 + Math.min(0.6, pace * 0.008));
    this.rubbing = Math.max(0, this.rubbing - dt * 5);
    this.loop('scrape', (r) => hissLoop(1.9, [[1_900, 1, 5], [2_900, 0.8, 9], [4_300, 0.5, 7], [600, 0.5, 1.5]], 0.6, r, 14), this.rubbing * 0.34, 0.9 + this.rubbing * 0.2);
    this.hearOthers(passing, now);
    this.hearSirens(passing, now);
  }

  private hearOthers(passing: Passing[], now: number): void {
    const near = passing.map((p) => ({ p, d: Math.hypot(p.x - this.ear.x, p.y - this.ear.y, p.z - this.ear.z) })).filter(({ d }) => d < HEARD).sort((a, b) => a.d - b.d).slice(0, VOICES);
    while (this.voices.length < Math.min(VOICES, near.length)) this.voices.push(this.makeVoice());
    const wanted = new Set(near.map(({ p }) => p.id));
    for (const v of this.voices) if (v.id && !wanted.has(v.id)) v.id = null;
    for (const { p, d } of near) {
      const v = this.voices.find((q) => q.id === p.id) ?? this.voices.find((q) => q.id === null);
      if (!v) continue;
      v.id = p.id;
      const pace = Math.abs(p.speed);
      const loud = Math.max(0, 5 / (d + 5) - 5 / (HEARD + 5));
      v.gain.gain.setTargetAtTime(loud * (p.truck ? 0.6 : 0.26), now, 0.08);
      v.tyres.gain.setTargetAtTime(loud * Math.min(0.5, pace * 0.022), now, 0.08);
      // A simple gearbox: the note climbs and drops back.
      const step = p.truck ? 5 : 9;
      v.source.playbackRate.setTargetAtTime((p.truck ? 0.42 : 0.62) + 0.55 * ((pace % step) / step) + pace * 0.006, now, 0.12);
      v.tone.frequency.setTargetAtTime(p.truck ? 700 : 1_500, now, 0.1);
      v.pan.pan.setTargetAtTime(this.pan(p, d), now, 0.06);
    }
    for (const v of this.voices) if (!v.id) for (const g of [v.gain, v.tyres]) g.gain.setTargetAtTime(0, now, 0.1);
  }

  /** The two nearest sirens. */
  private hearSirens(passing: Passing[], now: number): void {
    const near = passing.filter((p) => p.siren).map((p) => ({ p, d: Math.hypot(p.x - this.ear.x, p.y - this.ear.y, p.z - this.ear.z) })).filter(({ d }) => d < 420).sort((a, b) => a.d - b.d).slice(0, 2);
    while (this.sirens.length < near.length) {
      const { audio, out } = speakers();
      const [gain, pan] = [audio.createGain(), audio.createStereoPanner()];
      gain.gain.value = 0;
      gain.connect(pan).connect(out);
      this.sirens.push({ id: null, gain, pan, source: this.play(this.buffer('siren', sirenLoop), gain, true) });
    }
    for (const s of this.sirens) if (!near.some(({ p }) => p.id === s.id)) s.id = null;
    for (const { p, d } of near) {
      const s = this.sirens.find((q) => q.id === p.id) ?? this.sirens.find((q) => q.id === null);
      if (!s) continue;
      s.id = p.id;
      s.gain.gain.setTargetAtTime(0.3 * Math.min(1, 14 / (d + 10)), now, 0.15);
      s.pan.pan.setTargetAtTime(this.pan(p, d), now, 0.1);
      // Never two in step.
      s.source.playbackRate.setTargetAtTime((this.sirens.indexOf(s) ? 1.13 : 1) * this.tempo, now, 0.05);
    }
    for (const s of this.sirens) if (!s.id) s.gain.gain.setTargetAtTime(0, now, 0.2);
  }

  private makeVoice(): Voice {
    const { audio, out } = speakers();
    const [gain, tyres, pan, tone] = [audio.createGain(), audio.createGain(), audio.createStereoPanner(), audio.createBiquadFilter()];
    gain.gain.value = tyres.gain.value = 0;
    tone.type = 'lowpass';
    const plain = { cylinders: 4, uneven: 0.12, pipes: [[120, 1, 1.2], [300, 0.7, 1.6], [900, 0.25, 2]] as [number, number, number][], bite: 0.4, hiss: 0.3, idle: 800, red: 6_000, turbo: 0 };
    const source = this.play(this.buffer('plain', (r) => engineLoop(plain, 2_200, 0.4, r)), tone, true);
    tone.connect(gain).connect(pan);
    this.play(this.buffer('road', (r) => hissLoop(3.1, [[95, 1, 0.8], [260, 0.6, 0.9], [900, 0.16, 0.8]], 0.2, r, 12)), tyres, true);
    tyres.connect(pan);
    pan.connect(out);
    return { id: null, source, gain, tyres, pan, tone };
  }

  private pan(p: Place, d: number): number {
    return Math.max(-0.85, Math.min(0.85, ((p.x - this.ear.x) * this.ear.rx + (p.z - this.ear.z) * this.ear.rz) / (d + 3)));
  }

  /** One sound, once. */
  private shot(key: string, loudness: number, pitch: number, pan: number, when: number, dull = 0): void {
    const b = this.buffers.get(key);
    if (!b) return;
    const { audio, out } = speakers();
    const [gain, side] = [audio.createGain(), audio.createStereoPanner()];
    gain.gain.value = loudness;
    side.pan.value = pan;
    let to: AudioNode = gain;
    if (dull) {
      const tone = audio.createBiquadFilter();
      tone.type = 'lowpass';
      tone.frequency.value = dull;
      tone.connect(gain);
      to = tone;
    }
    gain.connect(side).connect(out);
    const source = this.play(b, to, false, when);
    source.playbackRate.value = pitch * this.tempo;
    source.onended = () => side.disconnect();
  }

  /** A car hit something with `force` m/s. */
  crash(at: Place, force: number): void {
    if (!this.ready) return;
    const { audio } = speakers();
    const now = audio.currentTime;
    // One crash is felt over several steps; it is one sound unless it gets much harder.
    if (now - this.lastCrash.time < 0.13 && force < this.lastCrash.force * 1.5) return;
    this.lastCrash = { time: now, force };
    const d = Math.hypot(at.x - this.ear.x, at.y - this.ear.y, at.z - this.ear.z);
    const size = force < 3 ? 0.12 : force < 8 ? 0.45 : 1;
    const loud = Math.min(1, 0.25 + force * 0.07) * Math.min(1, 14 / (d + 6));
    this.shot(`crash${size}/${Math.floor(Math.random() * 3)}`, loud, 0.88 + Math.random() * 0.25, this.pan(at, d), now + d / SOUND_SPEED, d > 25 ? 60_000 / d : 0);
  }

  /** Metal rubs along something at `speed`. */
  rub(at: Place, speed: number): void {
    const d = Math.hypot(at.x - this.ear.x, at.y - this.ear.y, at.z - this.ear.z);
    this.rubbing = Math.max(this.rubbing, Math.min(1, speed / 16) * Math.min(1, 12 / (d + 5)));
  }

  clatter(at: Place, force: number): void {
    if (!this.ready) return;
    const d = Math.hypot(at.x - this.ear.x, at.y - this.ear.y, at.z - this.ear.z);
    this.shot(`clatter${Math.floor(Math.random() * 4)}`, Math.min(0.5, force * 0.07) * Math.min(1, 10 / (d + 4)), 0.7 + Math.random() * 0.6, this.pan(at, d), speakers().audio.currentTime + d / SOUND_SPEED);
  }
}
