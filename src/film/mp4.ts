/** Writes an ordinary MP4 file: the table of contents first, then picture and sound in turn, half a second at a time. */

const MOVIE_SCALE = 1_000;

export interface Sample { data: Uint8Array; key: boolean; /** When it is shown, in units of its track. */ at: number }
export interface Track {
  /** Units a second, and how many of them one sample lasts. */
  scale: number;
  each: number;
  samples: Sample[];
  /** What the encoder says about itself. */
  about: Uint8Array;
  picture: { wide: number; high: number } | null;
}

const list = (n: number[]): Uint8Array => {
  const a = new Uint8Array(n.length * 4);
  const v = new DataView(a.buffer);
  n.forEach((x, i) => v.setUint32(i * 4, x >>> 0));
  return a;
};
const words = (...n: number[]) => list(n);
/** Numbers of two bytes. */
const pairs = (...n: number[]) => new Uint8Array(n.flatMap((v) => [(v >> 8) & 255, v & 255]));
const text = (s: string) => new TextEncoder().encode(s);
const long = (n: number) => [Math.floor(n / 2 ** 32), n % 2 ** 32];
const MATRIX = [0x10000, 0, 0, 0, 0x10000, 0, 0, 0, 0x40000000];

function box(type: string, ...parts: Uint8Array[]): Uint8Array {
  const a = new Uint8Array(8 + parts.reduce((n, p) => n + p.length, 0));
  a.set(words(a.length));
  a.set(text(type), 4);
  let at = 8;
  for (const p of parts) {
    a.set(p, at);
    at += p.length;
  }
  return a;
}
/** Runs of the same value, as [how many, value]. */
function runs(values: number[]): number[] {
  const out: number[] = [];
  for (const v of values) {
    if (out.length && out.at(-1) === v) out[out.length - 2]++;
    else out.push(1, v);
  }
  return out;
}

function kind({ picture, about, scale }: Track): Uint8Array {
  if (picture) {
    return box('avc1', new Uint8Array(6), pairs(1), new Uint8Array(16), pairs(picture.wide, picture.high), words(0x480000, 0x480000, 0), pairs(1), new Uint8Array(32), pairs(24, 0xffff), box('avcC', about));
  }
  const part = (tag: number, ...bytes: number[]) => [tag, bytes.length, ...bytes];
  const decoder = part(4, 0x40, 0x15, 0, 0, 0, ...words(192_000, 192_000), ...part(5, ...about));
  const esds = box('esds', words(0), new Uint8Array(part(3, 0, 1, 0, ...decoder, ...part(6, 2))));
  return box('mp4a', new Uint8Array(6), pairs(1), new Uint8Array(8), pairs(2, 16, 0, 0), words(scale * 65_536), esds);
}

interface Chunk { track: number; first: number; count: number; size: number; place: number }

function writeTrack(t: Track, id: number, chunks: Chunk[]): Uint8Array {
  const total = t.samples.length * t.each;
  const { picture } = t;
  const shifts = t.samples.map((s, i) => s.at - i * t.each);
  const perChunk: number[] = [];
  chunks.forEach((c, i) => { if (i === 0 || c.count !== chunks[i - 1].count) perChunk.push(i + 1, c.count, 1); });
  const keys = t.samples.flatMap((s, i) => (s.key ? [i + 1] : []));
  const shown = runs(shifts);
  const table = box('stbl',
    box('stsd', words(0, 1), kind(t)),
    box('stts', words(0, 1, t.samples.length, t.each)),
    ...(picture && shifts.some((s) => s) ? [box('ctts', words(0x01000000, shown.length / 2), list(shown))] : []),
    ...(picture ? [box('stss', words(0, keys.length), list(keys))] : []),
    box('stsc', words(0, perChunk.length / 3), list(perChunk)),
    box('stsz', words(0, 0, t.samples.length), list(t.samples.map((s) => s.data.length))),
    box('co64', words(0, chunks.length), list(chunks.flatMap((c) => long(c.place)))));
  return box('trak',
    box('tkhd', words(3, 0, 0, id, 0, Math.round((total / t.scale) * MOVIE_SCALE), 0, 0, 0, picture ? 0 : 0x01000000, ...MATRIX, (picture?.wide ?? 0) * 65_536, (picture?.high ?? 0) * 65_536)),
    box('mdia',
      box('mdhd', words(0x01000000, 0, 0, 0, 0, t.scale, ...long(total), 0x55c40000)),
      box('hdlr', words(0, 0), text(picture ? 'vide' : 'soun'), new Uint8Array(12), text(picture ? 'Picture\0' : 'Sound\0')),
      box('minf', picture ? box('vmhd', words(1, 0, 0)) : box('smhd', words(0, 0)), box('dinf', box('dref', words(0, 1), box('url ', words(1)))), table)));
}

export function mp4(tracks: Track[]): Blob {
  const chunks: Chunk[] = tracks.flatMap((t, track) => {
    const many = Math.max(1, Math.round(t.scale / 2 / t.each));
    return Array.from({ length: Math.ceil(t.samples.length / many) }, (_, i) => {
      const mine = t.samples.slice(i * many, (i + 1) * many);
      return { track, first: i * many, count: mine.length, size: mine.reduce((n, s) => n + s.data.length, 0), place: 0 };
    });
  });
  const when = (c: Chunk) => (c.first * tracks[c.track].each) / tracks[c.track].scale;
  chunks.sort((a, b) => when(a) - when(b) || a.track - b.track);
  const ftyp = box('ftyp', text('isom\0\0\x02\0isomiso2avc1mp41'));
  const seconds = Math.max(...tracks.map((t) => (t.samples.length * t.each) / t.scale));
  const write = () => box('moov',
    box('mvhd', words(0, 0, 0, MOVIE_SCALE, Math.round(seconds * MOVIE_SCALE), 0x10000, 0x01000000, 0, 0, ...MATRIX, 0, 0, 0, 0, 0, 0, tracks.length + 1)),
    ...tracks.map((t, i) => writeTrack(t, i + 1, chunks.filter((c) => c.track === i))));
  // The table's length does not depend on the places in it, so it can be measured first.
  let place = ftyp.length + write().length + 16;
  let all = 16;
  for (const c of chunks) {
    c.place = place;
    place += c.size;
    all += c.size;
  }
  const data = chunks.flatMap((c) => tracks[c.track].samples.slice(c.first, c.first + c.count).map((s) => s.data));
  return new Blob([ftyp, write(), words(1, 0x6d646174, ...long(all)), ...data] as BlobPart[], { type: 'video/mp4' });
}
