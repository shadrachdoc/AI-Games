/** 1 unit = 1 metre everywhere. World X/Z run from -HALF_MAP to +HALF_MAP. */
export const SEED = 7_071_997;

export const MAP_SIZE = 500_000;
export const HALF_MAP = MAP_SIZE / 2;

/** The finest terrain tile. Each level above doubles the size, so level 3 tiles are 2 km. */
export const BLOCK_SIZE = 250;
/** Powers of two keep vertex spacing exact in binary, so tile edges match. */
export const BLOCK_SEGMENTS = 64;
export const FAR_SEGMENTS = 32;
/** The single level 11 tile is 512 km wide and covers the whole map. */
export const TOP_LEVEL = 11;
/** A tile splits into four finer ones when the camera is within this many tile widths. */
export const SPLIT_DISTANCE = 2.5;

/** Shift the scene back to the centre once the camera is this far from the origin. */
export const REBASE_DISTANCE = 500;

export const SEA_LEVEL = 0;
