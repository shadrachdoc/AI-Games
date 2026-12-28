import { BLOCK_SIZE, REBASE_DISTANCE } from '../config.ts';

/**
 * GPUs work in 32-bit floats, which are only accurate to about 1-3 cm at 250 km. World
 * positions are therefore kept as 64-bit numbers, and the scene is drawn relative to this
 * origin, which follows the camera so everything nearby has small coordinates.
 *
 * It only moves in whole blocks, so shifting is exact and adds no rounding error.
 * Height needs no shift: it never gets large enough to matter.
 */
export class FloatingOrigin {
  x = 0;
  z = 0;
  private readonly listeners: (() => void)[] = [];

  /** Called after the origin moves. Anything placed in the scene must reposition itself. */
  onShift(listener: () => void): void {
    this.listeners.push(listener);
  }

  follow(worldX: number, worldZ: number): void {
    if (
      Math.abs(worldX - this.x) <= REBASE_DISTANCE &&
      Math.abs(worldZ - this.z) <= REBASE_DISTANCE
    ) {
      return;
    }
    this.x = Math.round(worldX / BLOCK_SIZE) * BLOCK_SIZE;
    this.z = Math.round(worldZ / BLOCK_SIZE) * BLOCK_SIZE;
    for (const listener of this.listeners) listener();
  }
}
