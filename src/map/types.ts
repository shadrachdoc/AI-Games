/**
 * The planned world. Units are metres: +x is east, +z is south, y is height above the sea.
 * Traffic drives on the right.
 */
export type P2 = [x: number, z: number];
export type P3 = [x: number, z: number, y: number];
export type RoadClass = 'motorway' | 'primary' | 'secondary' | 'city';

export interface Lane {
  /** `<road id>:f0`, `<road id>:b1`, ... */
  id: string;
  /** Forward runs from the road's `from` junction to `to`, along `points`. */
  direction: 'forward' | 'backward';
  /** 0 is nearest the centre line. */
  index: number;
  /** Lane centre, in metres to the right of the centre line as seen going forward. */
  offset: number;
  width: number;
}

export interface Structure { kind: 'bridge' | 'tunnel'; fromM: number; toM: number }

export interface Road {
  id: string;
  ref: string;
  class: RoadClass;
  from: string;
  to: string;
  points: P3[];
  lengthM: number;
  medianM: number;
  shoulderM: number;
  speedKmh: number;
  /** Stretches with a different limit, such as through a village. */
  speedZones: { fromM: number; toM: number; kmh: number }[];
  lanes: Lane[];
  structures: Structure[];
}

export type JunctionKind =
  | 'motorway-junction' | 'interchange' | 'signals' | 'roundabout' | 'priority' | 'join' | 'terminus';

/** One permitted movement through a junction. */
export interface LaneLink {
  from: string;
  to: string;
  turn: 'straight' | 'left' | 'right' | 'u-turn';
  /** Slip road between grade-separated roads. */
  ramp: boolean;
  speedKmh: number;
}

export interface Junction {
  id: string;
  kind: JunctionKind;
  at: P2;
  roads: string[];
  /** Roads whose traffic goes first (empty when signals or a roundabout decide). */
  priorityRoads: string[];
  links: LaneLink[];
}

/** Places where routes pass over or under each other without meeting. */
export interface Crossing {
  kind: 'road-over-road' | 'rail-bridge' | 'level-crossing' | 'river-bridge';
  at: P2;
  /** Road or railway id, then what it crosses. */
  a: string;
  b: string;
}

export interface City { id: string; name: string; role: string; at: P2; radius: number; level: number; population: number; junction: string }
export interface Village { id: string; name: string; at: P2; radius: number; population: number; junction: string }
export interface Airport {
  id: string; name: string; code: string; city: string; at: P2; level: number;
  /** Degrees clockwise from north along the length of the site. */
  heading: number; lengthM: number; widthM: number;
  runways: { name: string; from: P2; to: P2; widthM: number }[];
  junction: string;
}
export interface Railway { id: string; name: string; points: P3[]; lengthM: number; tracks: number; speedKmh: number; structures: Structure[]; from: string; to: string }
export interface Station { id: string; name: string; at: P2; kind: 'city' | 'village'; place: string }
export interface River { id: string; name: string; points: P2[]; widths: number[]; lengthM: number; joins: string | null }

export interface WorldMap {
  version: 1;
  seed: number;
  sizeM: number;
  drivingSide: 'right';
  /** elevation.bin: Int16 little-endian metres, row by row from the north-west corner. */
  elevation: { file: string; nodes: number; spacingM: number };
  coastline: P2[][];
  lakes: { id: string; name: string; level: number; outline: P2[] }[];
  mountains: { name: string; ridge: P2[]; widthM: number; peak: { at: P2; height: number } }[];
  rivers: River[];
  cities: City[];
  villages: Village[];
  airports: Airport[];
  roads: Road[];
  junctions: Junction[];
  railways: Railway[];
  stations: Station[];
  crossings: Crossing[];
}
