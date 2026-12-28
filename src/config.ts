/** 1 unit = 1 metre everywhere. World X/Z run from -HALF_MAP to +HALF_MAP. */
export const SEED = 7_071_997;

export const MAP_SIZE = 500_000;
export const HALF_MAP = MAP_SIZE / 2;

export const BLOCK_SIZE = 250;
/** Block indices run from -HALF_MAP_BLOCKS to HALF_MAP_BLOCKS - 1. */
export const HALF_MAP_BLOCKS = HALF_MAP / BLOCK_SIZE;
/** A power of two keeps vertex spacing (3.90625 m) exact in binary, so block edges match. */
export const BLOCK_SEGMENTS = 64;

/** Blocks load within this many blocks of the player... */
export const LOAD_RADIUS = 7;
/** ...and unload beyond this one. The gap stops blocks flickering at the boundary. */
export const UNLOAD_RADIUS = 8.5;

/** Shift the scene back to the centre once the camera is this far from the origin. */
export const REBASE_DISTANCE = 500;

export const SEA_LEVEL = 0;
