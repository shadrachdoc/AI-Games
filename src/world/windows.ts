import { SEED } from '../config.ts';
import { hash } from './noise.ts';

export const FLOOR = 3.6;
export const BAY = 3.5;
/** Windows per texture repeat, each way. */
export const TILE = 8;

/** One window of the wall texture: whether a lamp is on behind it, and how bright the pane is, from 0 to 1. Row 0 is the lowest. */
export function windowCell(column: number, row: number): { lit: boolean; bright: number } {
  const n = 2 * ((TILE - 1 - (row % TILE)) * TILE + (column % TILE));
  return { lit: hash(n, 2, SEED) / 2 ** 32 < 0.08, bright: hash(n + 1, 2, SEED) / 2 ** 32 };
}
