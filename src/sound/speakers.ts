interface Speakers { audio: BaseAudioContext; out: BiquadFilterNode; volume: GainNode }
let made: (Speakers & { audio: AudioContext }) | null = null;
/** Used instead of the real ones while the sound of a film is worked out. */
let borrowed: Speakers | null = null;
let muted = false;
const CLEAR = 20_000;

function outlet(audio: BaseAudioContext): { out: BiquadFilterNode; volume: GainNode } {
  const out = audio.createBiquadFilter();
  out.type = 'lowpass';
  out.frequency.value = CLEAR;
  const volume = audio.createGain();
  out.connect(volume).connect(audio.destination);
  return { out, volume };
}

/** Speakers of their own for a film. What runs inside `use` is heard there and nowhere else. */
export function filmSpeakers(audio: BaseAudioContext): (use: () => void) => void {
  const own: Speakers = { audio, ...outlet(audio) };
  return (use) => {
    borrowed = own;
    try {
      use();
    } finally {
      borrowed = null;
    }
  };
}

/** Silence while the game waits, without changing what the player chose. */
export function hush(on: boolean): void {
  made?.volume.gain.setTargetAtTime(on || muted ? 0 : 1, made.audio.currentTime, 0.05);
}

/** The one way out for all sound. Browsers keep it silent until the player has clicked or typed something. */
export function speakers(): { audio: BaseAudioContext; out: AudioNode } {
  if (borrowed) return borrowed;
  if (!made) {
    const audio = new AudioContext();
    made = { audio, ...outlet(audio) };
    made.volume.gain.value = muted ? 0 : 1;
  }
  if (made.audio.state === 'suspended') void made.audio.resume();
  return made;
}

/** For films: in slow motion everything sounds dull and far away; `pace` is how fast time runs. */
export function dull(pace: number): void {
  borrowed?.out.frequency.setTargetAtTime(pace > 0.95 ? CLEAR : 500 + 3_000 * pace, borrowed.audio.currentTime, 0.08);
}

/** Turns all sound off or on again; returns whether it is on now. */
export function toggleSound(): boolean {
  muted = !muted;
  if (made) made.volume.gain.setTargetAtTime(muted ? 0 : 1, made.audio.currentTime, 0.03);
  return !muted;
}
