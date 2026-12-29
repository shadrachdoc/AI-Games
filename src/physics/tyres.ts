/** How tyres hold the road. Angles in radians, forces in newtons. */

/** Angle between where a wheel points and where it goes at which it holds best. */
export const BEST = 0.13;
/** Tyres hold a bit better than in the magazines' tests, for a keyboard is no steering wheel. All cars alike. */
export const HOLD = 1.2;

/** Share of its grip a tyre gives sideways at a slip angle; once past the best angle it lets go gently, down to `slide`. */
export function sideways(slip: number, slide: number): number {
  const s = Math.abs(slip) / BEST;
  if (s < 1) return s * (2 - s);
  const t = Math.min(1, (s - 1) / 2.5);
  return 1 - (1 - slide) * t * t * (3 - 2 * t);
}

/** What is left for cornering when a tyre already gives the share `used` to pull or brake. */
export const left = (used: number): number => Math.sqrt(1 - Math.min(0.9, Math.abs(used)) ** 2);
