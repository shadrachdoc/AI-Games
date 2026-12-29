import { buildLines } from './lines.ts';
import { type LandPlan, usePlan } from './plan.ts';

/** Loads the map plan. Call once on every thread before asking about the world. */
export function useWorld(plan: LandPlan): void {
  usePlan(plan);
  buildLines();
}
