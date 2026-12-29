import type { Kind } from './lines.ts';

/** Where each cross-section sits, side by side, in the one road texture. */
export const PX_PER_M = 12;
export const TEXTURE = 2048;
/** Metres of road length per texture repeat. */
export const REPEAT = 12;
const PAD = 12;

export interface Section { lanes: number; lane: number; median: number; shoulder: number }
export const SECTIONS: Record<Exclude<Kind, 'rail'>, Section> = {
  m3: { lanes: 3, lane: 3.65, median: 4, shoulder: 3 },
  m2: { lanes: 2, lane: 3.65, median: 4, shoulder: 3 },
  a2: { lanes: 2, lane: 3.5, median: 1.5, shoulder: 1.5 },
  a1: { lanes: 1, lane: 3.5, median: 0, shoulder: 1.5 },
  b1: { lanes: 1, lane: 3.1, median: 0, shoulder: 0.5 },
  c2: { lanes: 2, lane: 3.25, median: 2, shoulder: 0 },
  ramp: { lanes: 1, lane: 2, median: 0, shoulder: 1 },
};
const halfOf = (k: Kind) => {
  if (k === 'rail') return 5.5;
  const s = SECTIONS[k];
  return s.median / 2 + s.lanes * s.lane + s.shoulder;
};

export const COLUMNS = {} as Record<Kind, { x: number; width: number; u0: number; u1: number; half: number }>;
let x = PAD;
for (const k of ['m3', 'm2', 'a2', 'a1', 'b1', 'c2', 'ramp', 'rail'] as const) {
  const width = Math.round(halfOf(k) * 2 * PX_PER_M);
  COLUMNS[k] = { x, width, u0: (x + 0.5) / TEXTURE, u1: (x + width - 0.5) / TEXTURE, half: halfOf(k) };
  x += width + PAD * 2;
}
/** A strip of plain asphalt for junctions. */
export const ASPHALT_U = (x + 40) / TEXTURE;
export const ASPHALT_X = x;
