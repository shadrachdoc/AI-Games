/** Measurements of the car models, in metres. The models face +Z and stand on y = 0. */
export interface CarModel {
  id: string;
  name: string;
  /** Wheel middles, front pair first, left before right. */
  hubs: [x: number, y: number, z: number][];
  /** Bodywork: lowest and highest corner. */
  min: [number, number, number];
  max: [number, number, number];
  /** Roof block, for collisions: half width, front and back. */
  cabin: { half: number; front: number; back: number };
  /** Outline seen from above, from back to front: how far the bodywork reaches to each side there. */
  plan: [z: number, half: number][];
  /** Height at which the roof block starts, where that is not where it is on an ordinary car. */
  waist?: number;
  /** In kg, as weighed. */
  mass: number;
  /** Top speed in m/s, pull from standstill in m/s², and power at the wheels in W per kg. */
  top: number;
  pull: number;
  power: number;
  handling: Handling;
  /** Linear paint colours; the first is the one it was modelled in. */
  paints: Rgb[];
}
/** What makes each car feel different. */
export interface Handling {
  /** Sideways hold measured on a test circle, in g, and braking in m/s². */
  grip: number;
  brakes: number;
  /** Share of the weight on the front wheels, and of the power that goes there. */
  nose: number;
  front: number;
  /** Hold of the back wheels against the front ones: below 1 the tail comes round more easily. */
  tail: number;
  /** What the back tyres still hold while sliding, and how far round it drifts before it catches itself, in radians. */
  slide: number;
  drift: number;
  /** Seconds the steering takes to full lock, and how far the wheels turn, in radians. */
  quick: number;
  lock: number;
  /** Stiffness of the springs, and how much it leans, from 0 to 1. */
  springs: number;
  lean: number;
  /** Whether electronics keep the wheels from spinning. */
  aids: boolean;
  /** Extra hold at 100 m/s from the air pressing it down. */
  wing: number;
}
export type Rgb = [number, number, number];

/** The first so many of CARS are there to be chosen, parked and met everywhere. */
export const CHOICES = 5;
export const VAN = 5;
export const TANKER = 6;
/** More than white: the shaders put the livery of the police there. */
const POLICE: Rgb = [8, 8, 8];

/** The tanks of the tanker trucks, one for each of their companies. */
export const RIG_COLOURS: Rgb[] = [[0.8, 0.47, 0.015], [0.7, 0.71, 0.72], [0.42, 0.016, 0.014], [0.02, 0.15, 0.055], [0.016, 0.018, 0.022], [0.015, 0.1, 0.32]];

const four = (x: number, y: number, z: number, rx = x, ry = y): CarModel['hubs'] => [[x, y, z], [-x, y, z], [rx, ry, -z], [-rx, ry, -z]];

const SILVER: Rgb = [0.5, 0.52, 0.54];
const BLACK: Rgb = [0.012, 0.012, 0.014];
const WHITE: Rgb = [0.75, 0.75, 0.75];
const GREY: Rgb = [0.12, 0.13, 0.14];

/**
 * Weight, grip, braking and top speed follow published tests where there are any: M4 3,530 lb, 0.99 g, 70 mph to rest in 150 ft, 155 mph;
 * LaFerrari 3,489 lb, 1.16 g, 136 ft, 217 mph; Challenger 3,801 lb, 0.72 g, 146 mph; GTO 3,598 lb, 60 mph to rest in 145 ft, 114 mph;
 * Chiron 1.06 g, 261 mph. The rest, such as how it steers and slides, is set by feel to suit the kind of car.
 */
export const CARS: CarModel[] = [
  {
    id: 'bmw-m4', name: 'BMW M4', hubs: four(0.711, 0.297, 1.38, 0.717), min: [-0.9, 0.1, -2.41], max: [0.9, 1.3, 2.18], cabin: { half: 0.6, front: 0.5, back: -1.4 },
    plan: [[-2.41, 0.1], [-2.36, 0.49], [-2.3, 0.65], [-2.11, 0.75], [-1.72, 0.83], [0.3, 0.9], [1.7, 0.82], [1.92, 0.73], [1.99, 0.65], [2.15, 0.27], [2.18, 0.07]],
    mass: 1_600, top: 69.5, pull: 8, power: 165,
    handling: { grip: 0.99, brakes: 10.7, nose: 0.52, front: 0, tail: 1, slide: 0.76, drift: 0.75, quick: 0.14, lock: 0.66, springs: 42, lean: 0.3, aids: true, wing: 0.05 },
    paints: [[1, 1, 1], BLACK, SILVER, [0.03, 0.09, 0.32], GREY, [0.4, 0.02, 0.015], POLICE],
  },
  {
    id: 'laferrari', name: 'LaFerrari', hubs: four(0.835, 0.362, 1.303, 0.827), min: [-1.02, 0.06, -2.07], max: [1.02, 1.23, 2.62], cabin: { half: 0.6, front: 0.8, back: -1 },
    plan: [[-2.07, 0.1], [-2, 0.79], [-1.72, 0.95], [-1.43, 0.98], [1, 1], [1.7, 0.99], [2.31, 0.74], [2.51, 0.44], [2.62, 0.11]],
    mass: 1_580, top: 97, pull: 11.5, power: 385,
    handling: { grip: 1.16, brakes: 11.8, nose: 0.41, front: 0, tail: 1.05, slide: 0.8, drift: 0.6, quick: 0.1, lock: 0.62, springs: 55, lean: 0.15, aids: true, wing: 0.35 },
    paints: [[0.6, 0, 0.008], [0.75, 0.45, 0.01], BLACK, WHITE],
  },
  {
    id: 'pontiac-gto', name: "Pontiac GTO '67", hubs: four(0.747, 0.346, 1.466), min: [-0.92, 0.25, -2.75], max: [0.92, 1.42, 2.35], cabin: { half: 0.65, front: 0.5, back: -1.3 },
    plan: [[-2.75, 0.85], [-2.58, 0.9], [-1.73, 0.92], [1.77, 0.92], [2.21, 0.88], [2.28, 0.74], [2.35, 0.02]],
    mass: 1_630, top: 51, pull: 5.4, power: 105,
    handling: { grip: 0.7, brakes: 8.1, nose: 0.56, front: 0, tail: 0.96, slide: 0.7, drift: 0.8, quick: 0.24, lock: 0.64, springs: 27, lean: 0.75, aids: false, wing: 0 },
    paints: [[0.05, 0.14, 0.035], [0.35, 0.02, 0.015], [0.02, 0.06, 0.2], [0.6, 0.52, 0.36], BLACK, [0.12, 0.3, 0.36]],
  },
  {
    id: 'dodge-challenger', name: "Dodge Challenger '70", hubs: four(0.758, 0.326, 1.439), min: [-0.96, 0.13, -2.47], max: [0.96, 1.3, 2.4], cabin: { half: 0.65, front: 0.5, back: -1.4 },
    plan: [[-2.47, 0.88], [-2.35, 0.92], [-1.5, 0.95], [1.69, 0.95], [2.18, 0.92], [2.36, 0.89], [2.4, 0.02]],
    mass: 1_725, top: 65, pull: 5.8, power: 120,
    handling: { grip: 0.72, brakes: 7.8, nose: 0.58, front: 0, tail: 0.99, slide: 0.68, drift: 0.85, quick: 0.21, lock: 0.64, springs: 30, lean: 0.65, aids: false, wing: 0 },
    paints: [[0.005, 0.48, 0.01], [0.75, 0.2, 0.01], [0.42, 0.02, 0.015], [0.1, 0.03, 0.2], WHITE, [0.03, 0.12, 0.4]],
  },
  {
    id: 'bugatti-chiron', name: 'Bugatti Chiron', hubs: four(0.845, 0.336, 1.29, 0.845, 0.355), min: [-1.02, 0.08, -2.29], max: [1.02, 1.14, 2.25], cabin: { half: 0.6, front: 0.8, back: -1 },
    plan: [[-2.17, 0.02], [-2.13, 0.37], [-2.03, 0.63], [-1.85, 0.92], [-1.61, 0.99], [0.62, 1.02], [1.82, 0.94], [1.98, 0.74], [2.07, 0.55], [2.21, 0.1]],
    mass: 1_995, top: 116.5, pull: 12, power: 440,
    handling: { grip: 1.06, brakes: 11.5, nose: 0.43, front: 0.38, tail: 1.04, slide: 0.82, drift: 0.5, quick: 0.12, lock: 0.6, springs: 50, lean: 0.2, aids: true, wing: 0.25 },
    paints: [[0.01, 0.13, 0.5], BLACK, SILVER, [0.45, 0.02, 0.02]],
  },
  {
    id: 'police-van', name: 'Police van', hubs: four(0.86, 0.35, 1.72), min: [-1, 0.25, -2.75], max: [1, 2.5, 2.75], cabin: { half: 0.92, front: 1.5, back: -2.72 }, waist: 1.15,
    plan: [[-2.75, 0.94], [-2.6, 1], [2.2, 1], [2.55, 0.9], [2.75, 0.6]],
    mass: 2_600, top: 50, pull: 5.2, power: 110,
    handling: { grip: 0.78, brakes: 8.6, nose: 0.54, front: 0, tail: 1.05, slide: 0.75, drift: 0.5, quick: 0.18, lock: 0.64, springs: 40, lean: 0.4, aids: true, wing: 0 },
    paints: [POLICE],
  },
  {
    // Only the pulling half; see Trailer.ts for the rest. Pull, power and brakes are what is left of them with a full tank behind.
    id: 'tanker', name: 'Tanker truck', hubs: [[1.05, 0.52, 2.3], [-1.05, 0.52, 2.3], [0.92, 0.52, -2.75], [-0.92, 0.52, -2.75]], min: [-1.24, 0.05, -4], max: [1.24, 3, 3.4], cabin: { half: 1.08, front: 0.9, back: -0.8 }, waist: 1.9,
    plan: [[-4, 1.2], [2.95, 1.2], [3.3, 1.17], [3.4, 1.05]],
    mass: 8_500, top: 30, pull: 3.6, power: 40,
    handling: { grip: 0.62, brakes: 4.6, nose: 0.46, front: 0, tail: 1.12, slide: 0.78, drift: 0.3, quick: 0.42, lock: 0.7, springs: 34, lean: 0.6, aids: true, wing: 0 },
    paints: RIG_COLOURS,
  },
];
export interface Kind { model: number; paint: number }
export const POLICE_CAR: Readonly<Kind> = { model: 0, paint: CARS[0].paints.length - 1 };
export const POLICE_VAN: Readonly<Kind> = { model: VAN, paint: 0 };
export const isPolice = ({ model, paint }: Kind): boolean => model === VAN || (model === POLICE_CAR.model && paint === POLICE_CAR.paint);
/** How many of a model's paints anybody can have. */
export const colours = (model: number): number => CARS[model].paints.length - Number(model === POLICE_CAR.model);

/** How often each model turns up, in the order of CARS: supercars are rare. */
const SHARE = [0.36, 0.06, 0.26, 0.26, 0.06];

/** Picks a model and paint from one random number in 0..1. */
export function pickCar(r: number): { model: number; paint: number } {
  let model = 0;
  while (model < SHARE.length - 1 && r >= SHARE[model]) r -= SHARE[model++];
  const n = colours(model);
  return { model, paint: Math.min(n - 1, Math.floor((r / SHARE[model]) * n)) };
}
