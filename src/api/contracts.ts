// Frontend view of the backend contracts described in model-contracts.html and the
// database design. Field names follow those documents so the HTTP adapter can map 1:1
// once the real API is available. Anything marked "UI" exists only in the frontend.

import type { HazardType, XY } from "../data/city";

// ---------- reports, incidents, tasks ----------

export type ReportStatus = "received" | "reviewing" | "confirmed" | "rejected" | "merged";

export interface Report {
  id: string;
  trackingCode: string;
  clientRequestId: string;
  incidentType: HazardType | "other";
  description: string;
  location: XY; // local metres
  estimatedInjured: number;
  status: ReportStatus;
  receivedAt: string; // wall clock ISO
  incidentId: string | null;
  rejectReason?: string;
  /** Account that sent the report (Madar: the report owner). Seed reports have none. */
  ownerId?: string;
  /** UI, earthquake reports: the operations room's seismometer reading when the report came in. */
  seismic?: { intensity: number; pga: number; strong: boolean; at: string };
}

/** UI: one line of the operations log (what happened, when, who did it). */
export interface LogEntry {
  id: string;
  /** Wall clock ISO. */
  at: string;
  kind: "report" | "verify" | "decision" | "run" | "situation" | "alert" | "unit" | "support" | "status";
  text: string;
  incidentId?: string;
  reportId?: string;
  /** Who did it (signed-in name), when it was a person. */
  by?: string;
}

/** A verification team sent to a report (UI addition; not in Madar's backend). */
export interface Verification {
  id: string;
  reportId: string;
  teamId: string;
  teamName: string;
  dispatchedAt: string; // wall clock ISO; the trip runs on demo time
  route: RouteResult;
  status: "active" | "cancelled";
  dispatchedBy?: string;
  /** UI: fire and flood are checked by drone, the rest by a team on the ground. Missing = ground. */
  method?: "drone" | "ground";
}

export type IncidentStatus = "new" | "confirmed" | "assigned" | "in_progress" | "contained" | "closed";

export interface Incident {
  id: string;
  incidentNumber: string;
  incidentType: HazardType;
  title: string;
  location: XY;
  severity: "low" | "medium" | "high";
  status: IncidentStatus;
  reportIds: string[];
  scenarioId: string | null;
  runId: string | null;
  verifiedAt: string | null;
  /** UI: situation report after the calculation (see src/ops/situation.ts). */
  situation?: {
    runId: string; readyAt: string; verdict: "contained" | "out_of_control"; settled: boolean;
    /** 1 for the first report; re-evaluations count up and take the units on the incident into account. */
    round: number;
    /** Units working on the incident when a re-evaluation was asked for. */
    units?: number;
    /** Support already asked for when this report was made. */
    support?: "regional" | "national";
  };
  /** UI: evacuation order for citizens within this distance of the incident. */
  evacuation?: { issuedAt: string; radiusM: number; widened?: boolean };
  /** UI: units asked for from outside the city (regional, then national with a declared disaster). */
  support?: { level: "regional" | "national"; requestedAt: string; units: number };
  /** UI, earthquake: the alert sent to every user of the citizen app when the report was accepted. */
  broadcast?: { issuedAt: string };
  /** UI: patients taken to hospitals (by hospital id), and those sent to hospitals outside the city. */
  casualties?: { atHospital: Record<string, number>; outside: number };
  /** UI: the room announced that the danger is over; alerts give way to the all-clear message. */
  allClear?: { issuedAt: string };
  /** UI: declared disaster; every citizen gets an alert. */
  disaster?: { declaredAt: string };
}

export type TaskStatus =
  | "pending" | "accepted" | "en_route" | "on_site" | "in_progress" | "completed" | "rejected" | "cancelled";

export interface Task {
  id: string;
  incidentId: string;
  unitId: string;
  status: TaskStatus;
  assignedElapsedSeconds: number; // simulation clock when the unit was sent
  route: RouteResult;
}

// ---------- simulation results ----------

export interface GridFrame {
  elapsedSeconds: number;
  validUntilSeconds: number;
  coverage: "complete" | "partial";
  /** One value per 100 m cell, index = row * cols + col (row 0 = south). NaN = not computed. */
  values: Float32Array;
  /** Fire only: 0 unburned, 1 burning, 2 consumed. */
  state?: Uint8Array;
}

export type DamageClass = "none" | "light" | "moderate" | "heavy";

export interface BuildingDamage {
  buildingId: string;
  localIntensity: number;
  damageIndex: number; // 0..1, relative academic index
  damageClass: DamageClass;
  reasons: string[];
}

export interface Series {
  key: string;
  label: string;
  unit: string;
  points: Array<[number, number]>; // [elapsedSeconds, value]
}

export type RunStatus = "ready" | "running" | "finished" | "failed";

export interface SimulationRun {
  resultSchemaVersion: 1;
  runId: string;
  contextId: string;
  datasetId: string;
  incidentId: string | null;
  scenarioId: string;
  hazardType: HazardType;
  modelVersion: string;
  inputsSha256: string;
  resolutionMeters: 100;
  timeOrigin: "hazard-onset" | "after-shaking";
  isSynthetic: true;
  calibrationStatus: "academic-uncalibrated";
  status: RunStatus;
  progress: number; // 0..1, UI
  metric: { label: string; unit: string };
  frames: GridFrame[];
  buildings?: BuildingDamage[];
  series: Series[];
  ignoredInputs: string[];
  warnings: string[];
  diagnostics: Record<string, string | number>;
}

// ---------- assessment & routing ----------

export type Classification = "not_flagged" | "review" | "excluded";

export interface FacilityAssessment {
  facilityId: string;
  classification: Classification;
  reasons: string[];
  remainingCapacity: number;
}

export interface RouteResult {
  status: "reachable" | "unreachable";
  reason?: string;
  path: XY[];
  roadIds: string[];
  lengthMeters: number;
  estimatedSeconds: number;
  travelMode: "vehicle" | "air";
  evaluatedAtSeconds: number;
  windowSeconds: number;
}

export interface Assessment {
  runId: string;
  fromSeconds: number;
  toSeconds: number;
  facilities: FacilityAssessment[];
  excludedRoadIds: string[];
  reviewRoadIds: string[];
  notes: string[];
}

// ---------- citizen guidance (frontend stand-in until the backend offers an endpoint) ----------

export interface GuidanceDestination {
  facilityId: string;
  name: string;
  kind: "hospital" | "shelter";
  status: "reachable" | "unreachable";
  reason?: string;
  path: XY[];
  lengthMeters: number;
  walkMinutes: number;
  /** Metres of the route on roads flagged excluded or review — usually the stretch leaving the area. */
  flaggedMeters: number;
  remainingCapacity: number;
  classification: Classification;
  notes: string[];
}

export interface Guidance {
  /** preliminary = buffer around the reported point; model = a finished run of the linked incident. */
  basis: "preliminary" | "model";
  runId?: string;
  incidentId?: string;
  origin: XY;
  startNode: XY;
  /** Only for the preliminary basis: the buffer that was assumed. */
  zone?: { center: XY; excludedRadius: number; reviewRadius: number };
  excludedRoadIds: string[];
  reviewRoadIds: string[];
  shelter: GuidanceDestination | null;
  hospital: GuidanceDestination | null;
  advice: string[];
  notes: string[];
}

// ---------- operations state (Madar: POST /contexts/{id}/operations commands) ----------

/** A road closure. Times are seconds from the run's zero (hazard onset), like Madar's closures. */
export interface Closure {
  id: string;
  roadId: string;
  origin: "operator"; // scenario closures come from the scenario template, not this list
  reason: string;
  status: "active" | "cancelled";
  validFromSeconds: number;
  /** null = no planned end */
  validToSeconds: number | null;
  version: number;
  createdBy?: string; // UI: account name
}

/** Operator-set state of a hospital or shelter. Not "open" = not eligible (as in Madar). */
export interface FacilityState {
  status: "open" | "limited" | "closed";
  effectiveCapacity: number;
  occupiedCount: number;
  reservedCount: number;
  version: number;
  /** UI: closed automatically because it lies in this incident's area; reopens when it closes. */
  closedByIncident?: string;
}
