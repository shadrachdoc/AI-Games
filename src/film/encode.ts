import { mp4, type Sample, type Track } from './mp4.ts';

export const FILM = { wide: 1920, high: 1080, rate: 30 };
const BITS = 16_000_000;
const SOUND_RATE = 48_000;
const VIDEO: VideoEncoderConfig = { codec: 'avc1.640028', width: FILM.wide, height: FILM.high, bitrate: BITS, framerate: FILM.rate, avc: { format: 'avc' } };
const AUDIO: AudioEncoderConfig = { codec: 'mp4a.40.2', sampleRate: SOUND_RATE, numberOfChannels: 2, bitrate: 192_000 };

/** Why no film can be made here, or an empty text. */
export async function unable(): Promise<string> {
  if (!isSecureContext) return 'Films can only be made on the computer the game runs on, at http://localhost.';
  if (typeof VideoEncoder === 'undefined' || typeof AudioEncoder === 'undefined') return 'This browser cannot make MP4 films. Use Chrome or Edge.';
  const able = await Promise.all([VideoEncoder.isConfigSupported(VIDEO), AudioEncoder.isConfigSupported(AUDIO)]).catch(() => []);
  return able.length && able.every((a) => a.supported) ? '' : 'This browser cannot make MP4 films. Use Chrome or Edge.';
}

const bytes = (b: AllowSharedBufferSource): Uint8Array => (ArrayBuffer.isView(b) ? new Uint8Array(b.buffer, b.byteOffset, b.byteLength) : new Uint8Array(b)).slice();
/** Lets the page breathe; unlike a timer it does not slow down while the page is out of sight. */
export const breathe = () => new Promise<void>((done) => {
  const { port1, port2 } = new MessageChannel();
  port1.onmessage = () => {
    port1.close();
    done();
  };
  port2.postMessage(0);
});

function collector(each: number, scale: number, picture: Track['picture']) {
  const track: Track = { scale, each, samples: [], about: new Uint8Array(), picture };
  const failed: { why: Error | null } = { why: null };
  const output = (chunk: EncodedVideoChunk | EncodedAudioChunk, more?: { decoderConfig?: { description?: AllowSharedBufferSource } }) => {
    const data = new Uint8Array(chunk.byteLength);
    chunk.copyTo(data);
    track.samples.push({ data, key: chunk.type === 'key', at: Math.round((chunk.timestamp / 1e6) * scale / each) * each } satisfies Sample);
    if (more?.decoderConfig?.description) track.about = bytes(more.decoderConfig.description);
  };
  return { track, failed, output, error: (e: Error) => { failed.why ??= e; } };
}

/** Turns pictures drawn one by one on a canvas, and the sound that goes with them, into a film. */
export class Film {
  private readonly canvas: HTMLCanvasElement;
  private readonly picture = collector(1_000, FILM.rate * 1_000, FILM);
  private readonly encoder: VideoEncoder;
  private count = 0;

  constructor(canvas: HTMLCanvasElement) {
    this.canvas = canvas;
    this.encoder = new VideoEncoder(this.picture);
    this.encoder.configure(VIDEO);
  }

  /** Takes what is on the canvas now; to be called right after drawing. */
  async add(): Promise<void> {
    const frame = new VideoFrame(this.canvas, { timestamp: Math.round((this.count * 1e6) / FILM.rate), duration: Math.round(1e6 / FILM.rate) });
    this.encoder.encode(frame, { keyFrame: this.count++ % (FILM.rate * 2) === 0 });
    frame.close();
    while (this.encoder.encodeQueueSize > 3 && !this.picture.failed.why) await new Promise((r) => { this.encoder.addEventListener('dequeue', r, { once: true }); setTimeout(r, 50); });
    if (this.picture.failed.why) throw this.picture.failed.why;
  }

  /** Works out the sound by calling `play` for every picture, at its time, and puts the film together. */
  async finish(play: (audio: OfflineAudioContext, frame: number) => void): Promise<Blob> {
    await this.encoder.flush();
    const audio = new OfflineAudioContext(2, Math.ceil((this.count / FILM.rate) * SOUND_RATE), SOUND_RATE);
    let wrong: unknown = null;
    const cue = (i: number) => {
      try {
        play(audio, i);
      } catch (e) {
        wrong ??= e;
      }
    };
    cue(0);
    for (let i = 1; i < this.count; i++) void audio.suspend(i / FILM.rate).then(() => {
      cue(i);
      return audio.resume();
    });
    const sound = await audio.startRendering();
    if (wrong) throw wrong;
    const heard = collector(1_024, SOUND_RATE, null);
    const encoder = new AudioEncoder(heard);
    encoder.configure(AUDIO);
    const [left, right] = [sound.getChannelData(0), sound.getChannelData(1)];
    const piece = SOUND_RATE / 5;
    for (let at = 0; at < sound.length; at += piece) {
      const n = Math.min(piece, sound.length - at);
      const data = new Float32Array(n * 2);
      data.set(left.subarray(at, at + n));
      data.set(right.subarray(at, at + n), n);
      const part = new AudioData({ format: 'f32-planar', sampleRate: SOUND_RATE, numberOfChannels: 2, numberOfFrames: n, timestamp: Math.round((at / SOUND_RATE) * 1e6), data });
      encoder.encode(part);
      part.close();
    }
    await encoder.flush();
    encoder.close();
    if (heard.failed.why) throw heard.failed.why;
    return mp4([this.picture.track, heard.track]);
  }

  close(): void {
    if (this.encoder.state !== 'closed') this.encoder.close();
  }
}

/** Puts a file among the player's downloads. */
export function save(film: Blob): string {
  const now = new Date();
  const two = (n: number) => String(n).padStart(2, '0');
  const name = `GTA7 ${now.getFullYear()}-${two(now.getMonth() + 1)}-${two(now.getDate())} ${two(now.getHours())}-${two(now.getMinutes())}-${two(now.getSeconds())}.mp4`;
  const link = document.createElement('a');
  link.href = URL.createObjectURL(film);
  link.download = name;
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 600_000);
  return name;
}
