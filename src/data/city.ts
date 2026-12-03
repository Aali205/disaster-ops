// Shape of public/data/city.json (built by tools/build-city-data.mjs).
// All geometry is in local metres: x east, y north, origin at the south-west corner.

export type XY = [number, number];
export type HazardType = "fire" | "earthquake" | "flood" | "chemical";

export interface CityMeta {
  id: string;
  name: string;
  seed: number;
  width: number;
  height: number;
  schemaVersion: string;
  warning: string;
  isSynthetic: true;
}

export interface RoadNode { id: string; x: number; y: number }

export interface Road {
  id: string;
  name: string;
  from: string;
  to: string;
  length: number;
  speed: number;
  oneWay: boolean;
  cls: "primary" | "residential";
  width: number;
  status: string;
  path: XY[];
}

export interface Landcover { id: string; use: string; fuel: number; ring: XY[] }

export interface Building {
  id: string;
  use: string;
  floors: number;
  material: string;
  vuln: "low" | "medium" | "high";
  cond: "maintained" | "ordinary" | "poor";
  occ: number;
  cell: string;
  x: number;
  y: number;
  ring: XY[];
}

export interface Grid {
  cols: number;
  rows: number;
  cellSize: number;
  elevation: number[];
  soil: number[]; // 0 stiff soil, 1 soft alluvium
  amplification: number[];
  infiltration: number[]; // mm/h
  drainage: number[]; // mm/h
  roughness: number[];
  fuel: number[];
  landUse: number[]; // index into LAND_USES
}

export const LAND_USES = ["residential", "commercial", "industrial", "park", "woodland"] as const;

export type FacilityKind = "hospital" | "shelter" | "station";

export interface Facility {
  id: string;
  kind: FacilityKind;
  name: string;
  x: number;
  y: number;
  entrance: string;
  accessDistance: number;
  access: XY[];
  capacity: number;
  occupancy: number;
  capacityUnit: "beds" | "people" | "units";
  status: string;
  cell: string;
  vuln: "low" | "medium" | "high";
  capabilities: {
    medicalCare: boolean;
    shelter: boolean;
    decontamination: boolean;
    backupPower: boolean;
    chemicalProtectionCertified: boolean;
  };
}

export type Specialty = "fire_engine" | "ambulance" | "rescue" | "water_rescue" | "hazmat";

export interface Unit {
  id: string;
  name: string;
  specialty: Specialty;
  crew: number;
  station: string;
  status: string;
  node: string;
  x: number;
  y: number;
  patientCapacity: number;
  capabilities: Record<string, boolean>;
}

export interface Watercourse {
  id: string;
  name: string;
  width: number;
  bankfullDepth: number;
  bed: number[];
  path: XY[];
  outlet: string;
}

export interface Scenario {
  id: string;
  name: string;
  type: HazardType;
  x: number;
  y: number;
  landcover: string;
  parameters: Record<string, unknown>;
  schemaVersion: number;
  blockedRoads: string[];
  duration: number;
  step: number;
  /** Set by placeScenario when the template's source was moved to the incident's location. */
  placedFrom?: XY;
}

export interface City {
  meta: CityMeta;
  nodes: RoadNode[];
  roads: Road[];
  landcover: Landcover[];
  buildings: Building[];
  grid: Grid;
  facilities: Facility[];
  units: Unit[];
  watercourses: Watercourse[];
  scenarios: Scenario[];
}

export async function loadCity(): Promise<City> {
  const res = await fetch(`${import.meta.env.BASE_URL}data/city.json`);
  if (!res.ok) throw new Error(`تعذّر تحميل بيانات المدينة (HTTP ${res.status}).`);
  return res.json();
}

/** Grid index of the 100 m cell that contains a local point, or -1 outside the city. */
export function cellIndexAt(grid: Grid, x: number, y: number): number {
  const c = Math.floor(x / grid.cellSize);
  const r = Math.floor(y / grid.cellSize);
  if (c < 0 || r < 0 || c >= grid.cols || r >= grid.rows) return -1;
  return r * grid.cols + c;
}

/** Package cell id format is "<kind>-<col>-<row>". */
export function cellIndexFromId(grid: Grid, id: string): number {
  const m = /-(\d+)-(\d+)$/.exec(id);
  if (!m) return -1;
  return Number(m[2]) * grid.cols + Number(m[1]);
}

/** Hazards whose source point comes from the incident. Flood follows the watercourse and the
 *  earthquake shakes the whole city, so those keep the template as it is. */
const POINT_SOURCE: HazardType[] = ["fire", "chemical"];

/**
 * A scenario template carries the weather and model parameters plus an example source point.
 * When it is run for an incident, the source belongs where the incident is, not where the
 * template's example was. The template's road closures describe the example's surroundings,
 * so they are dropped when the source moves.
 */
export function placeScenario(s: Scenario, at: XY | undefined): Scenario {
  if (!at || !POINT_SOURCE.includes(s.type)) return s;
  if (Math.hypot(at[0] - s.x, at[1] - s.y) <= 150) return s;
  const x = Math.round(at[0]), y = Math.round(at[1]);
  return {
    ...s, x, y,
    landcover: `land-${Math.floor(x / 500)}-${Math.floor(y / 500)}`,
    blockedRoads: [],
    placedFrom: [s.x, s.y],
  };
}
