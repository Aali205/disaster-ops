// App state. Reports, incidents and tasks are kept in localStorage and synced between tabs,
// so a report sent from the citizen app shows up in the operations room straight away.
// Runs are recomputed on demand (same scenario + seed -> same run) and are not persisted.

import { create } from "zustand";
import { placeScenario, type City, type HazardType, type Unit, type XY } from "../data/city";
import type { Closure, FacilityState, Incident, LogEntry, Report, SimulationRun, Task, Verification } from "../api/contracts";
import { facilitiesInArea, methodFor, phaseOf, teamTrip, verifyTeams } from "../ops/verification";
import { MAX_EVACUATION_M, PROCESSING_SECONDS, REGIONAL_SUPPORT, evacuationRadius, injuredEstimate, situationMetrics, situationReport, unitsNeeded, type Support } from "../ops/situation";
import { HAZARD, INCIDENT_STATUS, SPECIALTY, SPECIALTY_FOR, fmt } from "../ui/theme";
import { ROMAN, seismicReading } from "../ops/seismic";
import { useSession } from "../auth/session";
import { requestRoute, requestRun } from "../api/client";
import { changed as syncChanged, startSync } from "./sync";

const STORAGE_KEY = "disaster-ops/v1";
export const CONTEXT_ID = "ctx-training-1";

export type Selection =
  | { kind: "facility" | "unit" | "report" | "incident" | "building" | "road"; id: string }
  | null;

export interface Layers {
  terrain: boolean;
  buildings: boolean;
  hazard: boolean;
  grid: boolean;
  wind: boolean;
  assessment: boolean;
}

export interface Persisted {
  reports: Report[]; incidents: Incident[]; tasks: Task[];
  closures: Closure[];
  facilityStates: Record<string, FacilityState>;
  verifications: Verification[];
  /** Support units from outside the city; they join the city's units. */
  aidUnits: Unit[];
  /** Operations log, oldest first (last LOG_MAX entries). */
  log: LogEntry[];
}

interface State extends Persisted {
  /** The city with operator facility states applied. Everything reads this one. */
  city: City | null;
  /** The city as loaded. */
  baseCity: City | null;
  runs: Record<string, SimulationRun>;
  activeIncidentId: string | null;
  selection: Selection;
  frameIndex: number;
  playing: boolean;
  speed: 1 | 2 | 4;
  windowMinutes: number;
  layers: Layers;
  pickMode: boolean;

  setCity: (c: City) => void;
  select: (s: Selection) => void;
  setActiveIncident: (id: string | null) => void;
  setFrame: (i: number) => void;
  setPlaying: (p: boolean) => void;
  setSpeed: (s: 1 | 2 | 4) => void;
  setWindow: (m: number) => void;
  toggleLayer: (k: keyof Layers) => void;

  submitReport: (r: { incidentType: Report["incidentType"]; location: XY; description: string; estimatedInjured: number; ownerId?: string }) => Report;
  reviewReport: (id: string) => void;
  rejectReport: (id: string, reason: string) => void;
  confirmReport: (id: string, incidentType: HazardType) => Incident;
  attachToIncident: (reportId: string, incidentId: string) => void;
  /** fresh: started from the button; the incident goes to "in progress" and gets a situation report. */
  startRun: (incidentId: string, scenarioId: string, fresh?: boolean) => Promise<void>;
  /** Start the processing period that ends in a situation report for the incident's finished run. */
  assessSituation: (incidentId: string, reevaluate?: boolean) => void;
  /** Alert citizens near an out-of-control incident to leave the area. */
  orderEvacuation: (incidentId: string) => void;
  /** Send the nearest suitable free units until the incident has `needed`. Returns how many were sent. */
  dispatchSuggested: (incidentId: string, needed: number, excludedRoadIds: string[]) => number;
  /** Bring in units from outside the city and send them to the incident. Returns how many came. */
  requestSupport: (incidentId: string, level: Support, excludedRoadIds: string[]) => number;
  /** Make the evacuation zone half again as wide (up to MAX_EVACUATION_M). */
  widenEvacuation: (incidentId: string) => void;
  /** Last stage: declared disaster, alert to every citizen, national support for the units still missing. */
  declareDisaster: (incidentId: string, excludedRoadIds: string[]) => void;
  /**
   * Take the incident's injured who are not placed yet to hospitals: the nearest reachable open
   * hospital with free beds first, until it is full, then the next.
   */
  transportPatients: (incidentId: string) => { placed: Array<{ id: string; name: string; n: number; full: boolean }>; left: number } | null;
  /** Send the injured no hospital in the city can take to hospitals outside it. */
  transferOutside: (incidentId: string) => number;
  /** Tell citizens the danger is over: alerts end and the all-clear message shows. */
  declareAllClear: (incidentId: string) => void;
  /** Add a line to the operations log. */
  addLog: (e: Omit<LogEntry, "id" | "at" | "by"> & { by?: string }) => void;
  /** Apply a situation report whose processing time is over. */
  settleSituation: (incidentId: string) => void;
  assignUnit: (incidentId: string, unitId: string, excludedRoadIds: string[]) => Task;
  setTaskStatus: (taskId: string, status: Task["status"]) => void;
  setIncidentStatus: (id: string, status: Incident["status"]) => void;
  resetDemo: () => void;

  addClosure: (c: { roadId: string; reason: string; validFromSeconds: number; validToSeconds: number | null; createdBy?: string }) => Closure;
  cancelClosure: (id: string) => void;
  /** Returns an Arabic error message, or null when saved. */
  updateFacility: (id: string, next: Omit<FacilityState, "version">) => string | null;

  /** Send a verification team; the report moves to "reviewing". */
  dispatchVerification: (reportId: string, teamId: string, excludedRoadIds: string[], by?: string) => Verification | null;
  cancelVerification: (id: string) => void;
}

const uid = (p: string) => `${p}-${crypto.randomUUID().slice(0, 8)}`;
const LOG_MAX = 600;
function trackingCode() {
  const a = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
  const b = crypto.getRandomValues(new Uint8Array(6));
  return "BL-" + Array.from(b, (x) => a[x % a.length]).join("");
}

function seedData(): Persisted {
  const now = Date.now();
  const iso = (minAgo: number) => new Date(now - minAgo * 60000).toISOString();
  const reports: Report[] = [
    { id: "rep-seed-1", trackingCode: "BL-7KQ2MD", clientRequestId: "seed-1", incidentType: "fire", description: "دخان كثيف من مبنى سكني، والنار ظاهرة من نوافذ الطابق الثالث.", location: [2262, 2238], estimatedInjured: 2, status: "received", receivedAt: iso(3), incidentId: null },
    { id: "rep-seed-2", trackingCode: "BL-R8VX4N", clientRequestId: "seed-2", incidentType: "flood", description: "منسوب المجرى ارتفع بسرعة والماء وصل إلى الطريق المجاور.", location: [2960, 5180], estimatedInjured: 0, status: "reviewing", receivedAt: iso(6), incidentId: null },
    { id: "rep-seed-3", trackingCode: "BL-9HT3PC", clientRequestId: "seed-3", incidentType: "chemical", description: "رائحة غريبة قرب المنطقة الصناعية، وسعال عند بعض المارة.", location: [1268, 4735], estimatedInjured: 3, status: "received", receivedAt: iso(9), incidentId: null },
    { id: "rep-seed-4", trackingCode: "BL-2WFA6K", clientRequestId: "seed-4", incidentType: "fire", description: "نار في الأشجار شرق الحي والرياح قوية.", location: [4740, 4762], estimatedInjured: 0, status: "confirmed", receivedAt: iso(14), incidentId: "inc-seed-1" },
  ];
  const incidents: Incident[] = [
    { id: "inc-seed-1", incidentNumber: "ح-٠٠١", incidentType: "fire", title: "حريق مساحة مشجرة شمال شرق المدينة", location: [4750, 4750], severity: "high", status: "confirmed", reportIds: ["rep-seed-4"], scenarioId: "scenario-woodland", runId: null, verifiedAt: iso(12) },
  ];
  return { reports, incidents, tasks: [], closures: [], facilityStates: {}, verifications: [], aidUnits: [], log: [] };
}

/**
 * A task of a closed (or missing) incident is finished, so its unit is free again. Closing an
 * incident does this already; this also cleans up tasks saved by older versions, or a close that
 * another tab's stale write undid. Runs on load, on every sync from another tab, and on every change.
 */
function releaseClosedTasks(p: Persisted): Persisted {
  const open = new Set(p.incidents.filter((i) => i.status !== "closed").map((i) => i.id));
  const working: Task["status"][] = ["pending", "accepted", "en_route", "on_site", "in_progress"];
  let changed = false;
  const tasks = p.tasks.map((t) => {
    if (!working.includes(t.status) || open.has(t.incidentId)) return t;
    changed = true;
    return { ...t, status: "completed" as const };
  });
  return changed ? { ...p, tasks } : p;
}

const normalise = (p: Partial<Persisted>): Persisted =>
  releaseClosedTasks({ reports: [], incidents: [], tasks: [], closures: [], facilityStates: {}, verifications: [], aidUnits: [], log: [], ...p });

function load(): Persisted {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (raw) return normalise(JSON.parse(raw));
  } catch { /* fall through to seed */ }
  return seedData();
}

const initial = load();
const HAZARD_TITLE: Record<HazardType, string> = { fire: "حريق", earthquake: "زلزال", flood: "فيضان", chemical: "متتبع كيميائي افتراضي" };
const arabicDigits = (n: number) => n.toLocaleString("ar-SY", { minimumIntegerDigits: 3, useGrouping: false });

export const useStore = create<State>((set, get) => ({
  ...initial,
  city: null,
  baseCity: null,
  runs: {},
  activeIncidentId: initial.incidents.find((i) => i.status !== "closed")?.id ?? null,
  selection: initial.incidents[0] ? { kind: "incident", id: initial.incidents[0].id } : null,
  frameIndex: 0,
  playing: false,
  speed: 2,
  windowMinutes: 10,
  layers: { terrain: true, buildings: true, hazard: true, grid: false, wind: true, assessment: true },
  pickMode: false,

  setCity: (c) => set({ baseCity: c, city: withFacilityStates(c, get().facilityStates, get().aidUnits) }),
  select: (selection) => set({ selection }),
  setActiveIncident: (id) => {
    set({ activeIncidentId: id, frameIndex: 0, playing: false });
    const inc = get().incidents.find((i) => i.id === id);
    if (inc?.scenarioId && !get().runs[inc.runId ?? ""]) void get().startRun(inc.id, inc.scenarioId);
  },
  setFrame: (frameIndex) => set({ frameIndex }),
  setPlaying: (playing) => set({ playing }),
  setSpeed: (speed) => set({ speed }),
  setWindow: (windowMinutes) => set({ windowMinutes }),
  toggleLayer: (k) => set((s) => ({ layers: { ...s.layers, [k]: !s.layers[k] } })),

  submitReport: ({ incidentType, location, description, estimatedInjured, ownerId }) => {
    const report: Report = {
      id: uid("rep"), trackingCode: trackingCode(), clientRequestId: crypto.randomUUID(),
      incidentType, description, location, estimatedInjured, status: "received",
      receivedAt: new Date().toISOString(), incidentId: null, ownerId,
      ...(incidentType === "earthquake" ? { seismic: undefined as Report["seismic"] } : {}),
    };
    if (incidentType === "earthquake") report.seismic = seismicReading(report.id, report.receivedAt);
    set((s) => ({ reports: [report, ...s.reports] }));
    // an earthquake already accepted: the report joins it; the whole city has the alert already
    const quake = get().incidents.find((i) => i.incidentType === "earthquake" && i.status !== "closed" && i.broadcast);
    if (incidentType === "earthquake" && quake) get().attachToIncident(report.id, quake.id);
    // the nearest free verification team leaves at once; if none is free, the room sends one later.
    // Earthquakes get no team: the room reads its seismometer and decides.
    const s = get();
    if (s.city && incidentType !== "earthquake") {
      const busy = busyTeams(s.verifications, Date.now());
      const now = elapsedNow(s);
      const closed = closuresIn(s.closures, now, now + s.windowMinutes * 60).map((c) => c.roadId);
      const best = verifyTeams(s.city)
        .filter((t) => !busy.has(t.id))
        .map((t) => ({ t, r: teamTrip(s.city!, t, location, incidentType, closed) }))
        .filter((x) => x.r.status === "reachable")
        .sort((a, b) => a.r.estimatedSeconds - b.r.estimatedSeconds)[0];
      if (best) get().dispatchVerification(report.id, best.t.id, closed, "إرسال تلقائي");
    }
    return get().reports.find((x) => x.id === report.id) ?? report;
  },
  reviewReport: (id) => set((s) => ({ reports: s.reports.map((r) => (r.id === id && r.status === "received" ? { ...r, status: "reviewing" } : r)) })),
  rejectReport: (id, reason) => set((s) => ({ reports: s.reports.map((r) => (r.id === id ? { ...r, status: "rejected", rejectReason: reason } : r)) })),
  confirmReport: (id, incidentType) => {
    const r = get().reports.find((x) => x.id === id)!;
    const n = get().incidents.length + 1;
    const incident: Incident = {
      id: uid("inc"), incidentNumber: `ح-${arabicDigits(n)}`, incidentType,
      title: r.description.split(/[،.]/)[0].trim().slice(0, 60) || `${HAZARD_TITLE[incidentType]} عند ${Math.round(r.location[0])}، ${Math.round(r.location[1])} م`,
      location: r.location,
      severity: r.estimatedInjured > 2 ? "high" : r.estimatedInjured > 0 ? "medium" : "low",
      status: "confirmed", reportIds: [id], scenarioId: null, runId: null, verifiedAt: new Date().toISOString(),
    };
    const s0 = get();
    const quake = incidentType === "earthquake";
    if (quake && s0.city) {
      // an earthquake shakes the whole city: the incident sits at its centre and every citizen is alerted
      const g = s0.city.grid;
      Object.assign(incident, {
        title: "زلزال على كامل المدينة", location: [(g.cols * g.cellSize) / 2, (g.rows * g.cellSize) / 2] as XY,
        severity: "high", broadcast: { issuedAt: new Date().toISOString() },
      });
    }
    // hospitals and shelters in the report's area close while the incident lasts (not for a city-wide quake)
    const facilityStates = { ...s0.facilityStates };
    for (const { f } of s0.city && !quake ? facilitiesInArea(s0.city, r.location) : []) {
      const st = facilityStateOf(s0, f.id);
      facilityStates[f.id] = { ...st, status: "closed", closedByIncident: incident.id, version: st.version + 1 };
    }
    set((s) => ({
      incidents: [incident, ...s.incidents],
      reports: s.reports.map((x) => (x.id === id ? { ...x, status: "confirmed", incidentId: incident.id } : x)),
      activeIncidentId: incident.id,
      selection: { kind: "incident", id: incident.id },
      frameIndex: 0,
      facilityStates,
      city: s.baseCity && withFacilityStates(s.baseCity, facilityStates, s.aidUnits),
    }));
    // the damage calculation starts at once for an earthquake
    const scen = quake ? s0.city?.scenarios.find((x) => x.type === "earthquake") : undefined;
    if (scen) void get().startRun(incident.id, scen.id, true);
    return incident;
  },
  attachToIncident: (reportId, incidentId) =>
    set((s) => ({
      reports: s.reports.map((x) => (x.id === reportId ? { ...x, status: "merged", incidentId } : x)),
      incidents: s.incidents.map((i) => (i.id === incidentId ? { ...i, reportIds: [...i.reportIds, reportId] } : i)),
    })),
  startRun: async (incidentId, scenarioId, fresh = false) => {
    const city = get().city;
    if (!city) return;
    const inc = get().incidents.find((i) => i.id === incidentId);
    const scenario = placeScenario(city.scenarios.find((s) => s.id === scenarioId)!, inc?.location);
    const early: Incident["status"][] = ["new", "confirmed", "assigned"];
    set((s) => ({ incidents: s.incidents.map((i) => (i.id !== incidentId ? i : {
      ...i, scenarioId,
      ...(fresh ? { situation: undefined, status: early.includes(i.status) ? "in_progress" as const : i.status } : {}),
    })) }));
    await requestRun({
      city, scenario, incidentId, contextId: CONTEXT_ID,
      onUpdate: (run) => {
        set((s) => ({
          runs: { ...s.runs, [run.runId]: run },
          incidents: s.incidents.map((i) => (i.id === incidentId ? { ...i, runId: run.runId } : i)),
        }));
        if (run.status === "finished" && get().activeIncidentId === incidentId) {
          const reduce = matchMedia("(prefers-reduced-motion: reduce)").matches;
          set({ frameIndex: 0, playing: !reduce });
        }
        if (run.status !== "finished") return;
        const sit = get().incidents.find((i) => i.id === incidentId)?.situation;
        if (fresh && !sit) get().assessSituation(incidentId);
        else if (sit && !sit.settled && sit.runId === run.runId) {
          // reloaded while the teams were still working: finish the wait that is left
          setTimeout(() => get().settleSituation(incidentId), Math.max(0, Date.parse(sit.readyAt) - Date.now()));
        }
      },
    });
  },
  assessSituation: (incidentId, reevaluate = false) => {
    const { city, incidents, runs, tasks } = get();
    const inc = incidents.find((i) => i.id === incidentId);
    const run = inc?.runId ? runs[inc.runId] : undefined;
    if (!city || !inc || !run || run.status !== "finished") return;
    const units = reevaluate ? tasks.filter((t) => t.incidentId === incidentId && isActiveTask(t)).length : undefined;
    const support = inc.support?.level;
    const { verdict } = situationReport(city, run, { units, round: reevaluate && inc.situation?.runId === run.runId ? inc.situation.round + 1 : 1, support });
    const readyAt = new Date(Date.now() + PROCESSING_SECONDS * 1000).toISOString();
    const round = reevaluate && inc.situation?.runId === run.runId ? inc.situation.round + 1 : 1;
    set((s) => ({ incidents: s.incidents.map((i) => (i.id !== incidentId ? i : {
      ...i, status: ["new", "confirmed", "assigned", "contained"].includes(i.status) ? "in_progress" as const : i.status,
      situation: { runId: run.runId, readyAt, verdict, settled: false, round, units, support },
    })) }));
    setTimeout(() => get().settleSituation(incidentId), PROCESSING_SECONDS * 1000);
  },
  settleSituation: (incidentId) => {
    set((s) => ({ incidents: s.incidents.map((i) => {
      const sit = i.situation;
      if (i.id !== incidentId || !sit || sit.settled || Date.now() < Date.parse(sit.readyAt) - 50) return i;
      // under control: the incident moves on to "contained"; out of control: it stays in progress
      const status = sit.verdict === "contained" && i.status === "in_progress" ? "contained" as const : i.status;
      // out of control: escalate
      const severity = sit.verdict === "out_of_control" ? "high" as const : i.severity;
      return { ...i, status, severity, situation: { ...sit, settled: true } };
    }) }));
  },
  orderEvacuation: (incidentId) => {
    const { city, incidents, runs } = get();
    const inc = incidents.find((i) => i.id === incidentId);
    const run = inc?.runId ? runs[inc.runId] : undefined;
    if (!city || !inc || !run || run.status !== "finished") return;
    const radiusM = evacuationRadius(situationMetrics(city, run));
    set((s) => ({ incidents: s.incidents.map((i) => (i.id === incidentId ? { ...i, evacuation: { issuedAt: new Date().toISOString(), radiusM } } : i)) }));
  },
  dispatchSuggested: (incidentId, needed, excludedRoadIds) => {
    const { city, incidents, tasks, runs, frameIndex } = get();
    const inc = incidents.find((i) => i.id === incidentId);
    if (!city || !inc) return 0;
    const working = tasks.filter((t) => t.incidentId === incidentId && isActiveTask(t)).length;
    const busy = new Set(tasks.filter(isActiveTask).map((t) => t.unitId));
    const wanted = SPECIALTY_FOR[inc.incidentType];
    const run = inc.runId ? runs[inc.runId] : undefined;
    const elapsed = run?.frames[frameIndex]?.elapsedSeconds ?? 0;
    const pick = city.units
      .filter((u) => wanted.includes(u.specialty) && !busy.has(u.id))
      .map((u) => ({ u, r: requestRoute(city, u.node, inc.location, excludedRoadIds, elapsed, get().windowMinutes * 60) }))
      .filter((x) => x.r.status === "reachable")
      .sort((a, b) => wanted.indexOf(a.u.specialty) - wanted.indexOf(b.u.specialty) || a.r.estimatedSeconds - b.r.estimatedSeconds)
      .slice(0, Math.max(0, needed - working));
    for (const { u } of pick) get().assignUnit(incidentId, u.id, excludedRoadIds);
    return pick.length;
  },
  requestSupport: (incidentId, level, excludedRoadIds) => {
    const { city, baseCity, incidents, tasks, runs, aidUnits } = get();
    const inc = incidents.find((i) => i.id === incidentId);
    const run = inc?.runId ? runs[inc.runId] : undefined;
    if (!city || !baseCity || !inc || !run || run.status !== "finished") return 0;
    const working = tasks.filter((t) => t.incidentId === incidentId && isActiveTask(t)).length;
    const missing = Math.max(0, unitsNeeded(situationMetrics(city, run)) - working);
    const count = level === "regional" ? Math.min(REGIONAL_SUPPORT, missing) : missing;
    if (!count) return 0;
    // support drives in from the edge of the city nearest the incident
    const xs = baseCity.nodes.map((n) => n.x), ys = baseCity.nodes.map((n) => n.y);
    const [minX, maxX, minY, maxY] = [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)];
    const [ix, iy] = inc.location;
    const edges: XY[] = [[minX, iy], [maxX, iy], [ix, minY], [ix, maxY]];
    const gate = edges.sort((a, b) => Math.hypot(a[0] - ix, a[1] - iy) - Math.hypot(b[0] - ix, b[1] - iy))[0];
    const node = baseCity.nodes.reduce((best, n) => (Math.hypot(n.x - gate[0], n.y - gate[1]) < Math.hypot(best.x - gate[0], best.y - gate[1]) ? n : best));
    const kinds = SPECIALTY_FOR[inc.incidentType];
    const word = level === "regional" ? "دعم إقليمي" : "دعم وطني";
    const start = aidUnits.length;
    const fresh: Unit[] = Array.from({ length: count }, (_, k) => {
      const tpl = baseCity.units.find((u) => u.specialty === kinds[k % kinds.length])!;
      return { ...tpl, id: `aid-${start + k + 1}`, name: `وحدة ${word} ${start + k + 1}`, station: `aid-${level}`, status: "available", node: node.id, x: node.x, y: node.y };
    });
    const all = [...aidUnits, ...fresh];
    set((s) => ({
      aidUnits: all,
      city: withFacilityStates(baseCity, s.facilityStates, all),
      incidents: s.incidents.map((i) => (i.id === incidentId ? { ...i, support: { level, requestedAt: new Date().toISOString(), units: (i.support?.units ?? 0) + count } } : i)),
    }));
    for (const u of fresh) get().assignUnit(incidentId, u.id, excludedRoadIds);
    return count;
  },
  widenEvacuation: (incidentId) =>
    set((s) => ({ incidents: s.incidents.map((i) => (i.id === incidentId && i.evacuation ? {
      ...i, evacuation: { ...i.evacuation, radiusM: Math.min(MAX_EVACUATION_M, Math.round((i.evacuation.radiusM * 1.5) / 50) * 50), widened: true, issuedAt: new Date().toISOString() },
    } : i)) })),
  transportPatients: (incidentId) => {
    const s = get();
    const inc = s.incidents.find((i) => i.id === incidentId);
    if (!s.city || !inc) return null;
    const { total, placed } = patientCount(s, inc);
    let left = total - placed;
    if (left <= 0) return { placed: [], left: 0 };
    const hospitals = s.city.facilities
      .filter((f) => f.kind === "hospital" && f.status === "open" && f.capacity - f.occupancy > 0)
      .map((f) => ({ f, r: requestRoute(s.city!, f.entrance, inc.location, [], 0, 0) }))
      .filter((x) => x.r.status === "reachable")
      .sort((a, b) => a.r.estimatedSeconds - b.r.estimatedSeconds);
    const facilityStates = { ...s.facilityStates };
    const atHospital = { ...(inc.casualties?.atHospital ?? {}) };
    const out: Array<{ id: string; name: string; n: number; full: boolean }> = [];
    for (const { f } of hospitals) {
      if (left <= 0) break;
      const st = facilityStateOf(s, f.id);
      const free = st.effectiveCapacity - st.occupiedCount - st.reservedCount;
      const n = Math.min(free, left);
      if (n <= 0) continue;
      facilityStates[f.id] = { ...st, occupiedCount: st.occupiedCount + n, version: st.version + 1 };
      atHospital[f.id] = (atHospital[f.id] ?? 0) + n;
      left -= n;
      out.push({ id: f.id, name: f.name, n, full: n === free });
    }
    set((x) => ({
      facilityStates,
      city: x.baseCity && withFacilityStates(x.baseCity, facilityStates, x.aidUnits),
      incidents: x.incidents.map((i) => (i.id === incidentId ? { ...i, casualties: { atHospital, outside: i.casualties?.outside ?? 0 } } : i)),
    }));
    return { placed: out, left };
  },
  transferOutside: (incidentId) => {
    const s = get();
    const inc = s.incidents.find((i) => i.id === incidentId);
    if (!inc) return 0;
    const { total, placed } = patientCount(s, inc);
    const n = Math.max(0, total - placed);
    if (n) set((x) => ({ incidents: x.incidents.map((i) => (i.id === incidentId ? { ...i, casualties: { atHospital: i.casualties?.atHospital ?? {}, outside: (i.casualties?.outside ?? 0) + n } } : i)) }));
    return n;
  },
  declareAllClear: (incidentId) =>
    set((s) => ({ incidents: s.incidents.map((i) => (i.id === incidentId && !i.allClear ? { ...i, allClear: { issuedAt: new Date().toISOString() } } : i)) })),
  addLog: (e) => set((s) => ({
    log: [...s.log, { id: uid("log"), at: new Date().toISOString(), by: useSession.getState().user?.name, ...e }].slice(-LOG_MAX),
  })),
  declareDisaster: (incidentId, excludedRoadIds) => {
    set((s) => ({ incidents: s.incidents.map((i) => (i.id === incidentId ? { ...i, disaster: { declaredAt: new Date().toISOString() }, severity: "high" as const } : i)) }));
    get().requestSupport(incidentId, "national", excludedRoadIds);
  },
  assignUnit: (incidentId, unitId, excludedRoadIds) => {
    const { city, incidents, runs, frameIndex } = get();
    const inc = incidents.find((i) => i.id === incidentId)!;
    const unit = city!.units.find((u) => u.id === unitId)!;
    const run = inc.runId ? runs[inc.runId] : undefined;
    const elapsed = run?.frames[frameIndex]?.elapsedSeconds ?? 0;
    const window = get().windowMinutes * 60;
    const r = requestRoute(city!, unit.node, inc.location, excludedRoadIds, elapsed, window);
    const task: Task = { id: uid("task"), incidentId, unitId, status: r.status === "reachable" ? "en_route" : "pending", assignedElapsedSeconds: elapsed, route: r };
    set((s) => ({
      tasks: [...s.tasks, task],
      incidents: s.incidents.map((i) => (i.id === incidentId && i.status === "confirmed" ? { ...i, status: "assigned" } : i)),
    }));
    return task;
  },
  setTaskStatus: (taskId, status) => set((s) => ({ tasks: s.tasks.map((t) => (t.id === taskId ? { ...t, status } : t)) })),
  setIncidentStatus: (id, status) => {
    if (status !== "closed") {
      set((s) => ({ incidents: s.incidents.map((i) => (i.id === id ? { ...i, status } : i)) }));
      return;
    }
    // closing ends the incident's work: its units are released and become available again
    set((s) => {
      const incidents = s.incidents.map((i) => (i.id !== id ? i : {
        ...i, status,
        // citizens who got an alert hear that it is over
        ...((i.broadcast || i.evacuation || i.disaster) && !i.allClear ? { allClear: { issuedAt: new Date().toISOString() } } : {}),
      }));
      const tasks = s.tasks.map((t) => (t.incidentId === id && isActiveTask(t) ? { ...t, status: "completed" as const } : t));
      // facilities closed because they were in this incident's area open again
      const facilityStates = Object.fromEntries(Object.entries(s.facilityStates).map(([fid, st]) => [fid,
        st.closedByIncident === id && st.status === "closed" ? { ...st, status: "open" as const, closedByIncident: undefined, version: st.version + 1 } : st]));
      const city = s.baseCity && withFacilityStates(s.baseCity, facilityStates, s.aidUnits);
      if (s.activeIncidentId !== id) return { incidents, tasks, facilityStates, city };
      const next = incidents.find((i) => i.status !== "closed")?.id ?? null;
      const shown = s.selection?.kind === "incident" && s.selection.id === id;
      return { incidents, tasks, facilityStates, city, activeIncidentId: next, frameIndex: 0, playing: false, selection: shown ? null : s.selection };
    });
    const next = get().activeIncidentId;
    const inc = next ? get().incidents.find((i) => i.id === next) : undefined;
    if (inc?.scenarioId && !get().runs[inc.runId ?? ""]) void get().startRun(inc.id, inc.scenarioId);
  },
  resetDemo: () => {
    const fresh = seedData();
    const base = get().baseCity;
    set({ ...fresh, city: base && withFacilityStates(base, fresh.facilityStates, fresh.aidUnits), runs: {}, activeIncidentId: fresh.incidents[0].id, selection: { kind: "incident", id: fresh.incidents[0].id }, frameIndex: 0, playing: false });
    const inc = fresh.incidents[0];
    void get().startRun(inc.id, inc.scenarioId!);
  },

  dispatchVerification: (reportId, teamId, excludedRoadIds, by) => {
    const { city, reports } = get();
    const r = reports.find((x) => x.id === reportId);
    const team = city && verifyTeams(city).find((t) => t.id === teamId);
    if (!city || !r || !team) return null;
    const route = teamTrip(city, team, r.location, r.incidentType, excludedRoadIds);
    if (route.status !== "reachable") return null;
    const v: Verification = {
      id: uid("ver"), reportId, teamId, teamName: team.name, dispatchedAt: new Date().toISOString(),
      route, status: "active", dispatchedBy: by, method: methodFor(r.incidentType),
    };
    set((s) => ({
      verifications: [v, ...s.verifications],
      reports: s.reports.map((x) => (x.id === reportId && x.status === "received" ? { ...x, status: "reviewing" } : x)),
    }));
    return v;
  },
  cancelVerification: (id) => set((s) => ({ verifications: s.verifications.map((v) => (v.id === id ? { ...v, status: "cancelled" } : v)) })),
  addClosure: ({ roadId, reason, validFromSeconds, validToSeconds, createdBy }) => {
    const c: Closure = {
      id: uid("clo"), roadId, origin: "operator", reason: reason.trim(), status: "active",
      validFromSeconds, validToSeconds, version: 1, createdBy,
    };
    set((s) => ({ closures: [c, ...s.closures] }));
    return c;
  },
  cancelClosure: (id) => set((s) => ({
    closures: s.closures.map((c) => (c.id === id && c.status === "active" ? { ...c, status: "cancelled", version: c.version + 1 } : c)),
  })),
  updateFacility: (id, next) => {
    const { effectiveCapacity: cap, occupiedCount: occ, reservedCount: res } = next;
    if (![cap, occ, res].every((n) => Number.isInteger(n) && n >= 0)) return "أدخل أعدادًا صحيحة من صفر فأكثر.";
    if (occ + res > cap) return "المشغول مع المحجوز أكبر من السعة.";
    const prev = get().facilityStates[id];
    const facilityStates = { ...get().facilityStates, [id]: { ...next, version: (prev?.version ?? 1) + 1 } };
    const base = get().baseCity;
    set({ facilityStates, city: base && withFacilityStates(base, facilityStates, get().aidUnits) });
    return null;
  },
}));

/** Apply operator facility states to the loaded city. Occupancy counts occupied + reserved,
 *  so the engines' "capacity - occupancy" is Madar's available capacity. */
export function withFacilityStates(base: City, states: Record<string, FacilityState>, aid: Unit[] = []): City {
  if (!Object.keys(states).length && !aid.length) return base;
  return {
    ...base,
    units: aid.length ? [...base.units, ...aid] : base.units,
    facilities: base.facilities.map((f) => {
      const st = states[f.id];
      return st ? { ...f, status: st.status, capacity: st.effectiveCapacity, occupancy: st.occupiedCount + st.reservedCount } : f;
    }),
  };
}

/** The state shown and edited for a facility: the operator's, or the city's own values. */
export function facilityStateOf(s: State, id: string): FacilityState {
  const st = s.facilityStates[id];
  if (st) return st;
  const f = s.baseCity!.facilities.find((x) => x.id === id)!;
  return { status: f.status === "open" ? "open" : "closed", effectiveCapacity: f.capacity, occupiedCount: f.occupancy, reservedCount: 0, version: 1 };
}

/** Operator closures that block a road at some moment in [from, to] (Madar's overlap rule). */
export function closuresIn(closures: Closure[], from: number, to: number): Closure[] {
  return closures.filter((c) => c.status === "active" && c.validFromSeconds <= to && (c.validToSeconds === null || c.validToSeconds > from));
}

// ---- operations log ----
// Each action that matters writes one line. The actions are wrapped here so their own code stays
// about state; internal calls (get().assignUnit from dispatchSuggested, ...) go through the wrappers too.
{
  const a = useStore.getState();
  const L = (e: Parameters<State["addLog"]>[0]) => useStore.getState().addLog(e);
  const st = () => useStore.getState();
  const incNo = (id: string) => st().incidents.find((i) => i.id === id)?.incidentNumber ?? "";
  const repCode = (id: string) => st().reports.find((r) => r.id === id)?.trackingCode ?? "";
  const kind = (t: Report["incidentType"]) => (t === "other" ? "نوع آخر" : HAZARD[t].label);
  useStore.setState({
    submitReport: (input) => {
      const r = a.submitReport(input);
      L({ kind: "report", reportId: r.id, text: `وصل بلاغ ${kind(r.incidentType)} برقم ${r.trackingCode}${r.seismic ? `، وقراءة مقياس الاهتزاز ${ROMAN[r.seismic.intensity]} (${r.seismic.strong ? "قوية" : "ضعيفة"})` : ""}.` });
      return r;
    },
    dispatchVerification: (reportId, teamId, excluded, by) => {
      const v = a.dispatchVerification(reportId, teamId, excluded, by);
      if (v) L({ kind: "verify", reportId, by, text: `أُرسل ${v.method === "drone" ? `درون ${v.teamName}` : v.teamName} إلى البلاغ ${repCode(reportId)}${by === "إرسال تلقائي" ? " تلقائيًا" : ""}، الوصول خلال نحو ${fmt(Math.max(1, Math.round(v.route.estimatedSeconds / 60)))} د.` });
      return v;
    },
    cancelVerification: (id) => {
      const v = st().verifications.find((x) => x.id === id);
      a.cancelVerification(id);
      if (v) L({ kind: "verify", reportId: v.reportId, text: `أُلغي التحقق من البلاغ ${repCode(v.reportId)}.` });
    },
    confirmReport: (id, type) => {
      const before = new Set(Object.entries(st().facilityStates).filter(([, f]) => f.closedByIncident).map(([k]) => k));
      const inc = a.confirmReport(id, type);
      L({ kind: "decision", reportId: id, incidentId: inc.id, text: `قُبل البلاغ ${repCode(id)} وأُنشئت الحادثة ${inc.incidentNumber} (${HAZARD[type].label}).` });
      const closed = st().city?.facilities.filter((f) => st().facilityStates[f.id]?.closedByIncident === inc.id && !before.has(f.id)).map((f) => f.name) ?? [];
      if (closed.length) L({ kind: "alert", incidentId: inc.id, text: `أُغلقت ${closed.join("، ")} لوقوعها في منطقة البلاغ.` });
      if (inc.broadcast) L({ kind: "alert", incidentId: inc.id, text: "أُرسل تنبيه الزلزال لكل مستخدمي تطبيق المواطن." });
      return inc;
    },
    rejectReport: (id, reason) => {
      a.rejectReport(id, reason);
      L({ kind: "decision", reportId: id, text: `رُفض البلاغ ${repCode(id)}: ${reason}` });
    },
    attachToIncident: (reportId, incidentId) => {
      a.attachToIncident(reportId, incidentId);
      L({ kind: "decision", reportId, incidentId, text: `ضُم البلاغ ${repCode(reportId)} إلى الحادثة ${incNo(incidentId)}.` });
    },
    startRun: async (incidentId, scenarioId, fresh) => {
      // after the caller's own line (confirmReport starts the quake calculation from inside)
      if (fresh) queueMicrotask(() => L({ kind: "run", incidentId, text: `بدأ حساب الخطر: ${st().city?.scenarios.find((x) => x.id === scenarioId)?.name ?? scenarioId}.` }));
      return a.startRun(incidentId, scenarioId, fresh);
    },
    assessSituation: (incidentId, reevaluate) => {
      a.assessSituation(incidentId, reevaluate);
      if (reevaluate) L({ kind: "situation", incidentId, text: "طُلبت إعادة تقييم الوضع." });
    },
    settleSituation: (incidentId) => {
      const was = st().incidents.find((i) => i.id === incidentId)?.situation;
      a.settleSituation(incidentId);
      const now = st().incidents.find((i) => i.id === incidentId)?.situation;
      if (was && !was.settled && now?.settled) {
        L({ kind: "situation", incidentId, text: `تقرير الوضع${now.round > 1 ? ` (إعادة تقييم ${fmt(now.round - 1)})` : ""}: ${now.verdict === "contained" ? "تحت السيطرة" : "خارج نطاق السيطرة"}${now.units !== undefined ? `، الوحدات العاملة ${fmt(now.units)}` : ""}.` });
      }
    },
    orderEvacuation: (incidentId) => {
      a.orderEvacuation(incidentId);
      const ev = st().incidents.find((i) => i.id === incidentId)?.evacuation;
      if (ev) L({ kind: "alert", incidentId, text: `صدر أمر إخلاء ضمن ${fmt(ev.radiusM)} م من الحادثة.` });
    },
    widenEvacuation: (incidentId) => {
      a.widenEvacuation(incidentId);
      const ev = st().incidents.find((i) => i.id === incidentId)?.evacuation;
      if (ev) L({ kind: "alert", incidentId, text: `وُسّع أمر الإخلاء إلى ${fmt(ev.radiusM)} م.` });
    },
    requestSupport: (incidentId, level, excluded) => {
      const n = a.requestSupport(incidentId, level, excluded);
      if (n) L({ kind: "support", incidentId, text: `طُلب دعم ${level === "regional" ? "إقليمي" : "وطني"}: ${fmt(n)} وحدة من خارج المدينة.` });
      return n;
    },
    declareDisaster: (incidentId, excluded) => {
      L({ kind: "alert", incidentId, text: "أُعلنت حالة كارثة، ووصل تنبيه عام لكل مستخدمي تطبيق المواطن." });
      a.declareDisaster(incidentId, excluded);
    },
    transportPatients: (incidentId) => {
      const res = a.transportPatients(incidentId);
      for (const p of res?.placed ?? []) {
        L({ kind: "unit", incidentId, text: `نُقل ${fmt(p.n)} مصابًا إلى ${p.name}.` });
        if (p.full) L({ kind: "alert", incidentId, text: `امتلأ ${p.name} ولم يعد متاحًا.` });
      }
      if (res && res.left > 0) L({ kind: "alert", incidentId, text: `لا أسرّة في مشافي المدينة لـ ${fmt(res.left)} مصابًا.` });
      return res;
    },
    transferOutside: (incidentId) => {
      const n = a.transferOutside(incidentId);
      if (n) L({ kind: "support", incidentId, text: `حُوّل ${fmt(n)} مصابًا إلى مشافٍ خارج المدينة.` });
      return n;
    },
    declareAllClear: (incidentId) => {
      a.declareAllClear(incidentId);
      L({ kind: "alert", incidentId, text: "أُعلن انتهاء الخطر للمواطنين." });
    },
    assignUnit: (incidentId, unitId, excluded) => {
      const t = a.assignUnit(incidentId, unitId, excluded);
      const u = st().city?.units.find((x) => x.id === unitId);
      L({ kind: "unit", incidentId, text: `أُسندت ${u?.name ?? unitId}${u ? ` (${SPECIALTY[u.specialty].label})` : ""}${t.route.status === "reachable" ? `، الوصول خلال نحو ${fmt(Math.max(1, Math.round(t.route.estimatedSeconds / 60)))} د` : "، تعذّر الوصول"}.` });
      return t;
    },
    setTaskStatus: (taskId, status) => {
      const t = st().tasks.find((x) => x.id === taskId);
      a.setTaskStatus(taskId, status);
      if (t && status === "cancelled") L({ kind: "unit", incidentId: t.incidentId, text: `أُلغيت مهمة ${st().city?.units.find((u) => u.id === t.unitId)?.name ?? t.unitId}.` });
    },
    setIncidentStatus: (id, status) => {
      const working = st().tasks.filter((t) => t.incidentId === id && isActiveTask(t)).length;
      const hadAlert = st().incidents.find((i) => i.id === id);
      const alertBefore = !!hadAlert?.allClear;
      a.setIncidentStatus(id, status);
      L({ kind: "status", incidentId: id, text: status === "closed"
        ? `أُغلقت الحادثة${working ? `، وتحررت ${fmt(working)} وحدة` : ""}.`
        : `تغيّرت حالة الحادثة إلى «${INCIDENT_STATUS[status]}».` });
      if (status === "closed" && !alertBefore && st().incidents.find((i) => i.id === id)?.allClear) L({ kind: "alert", incidentId: id, text: "أُعلن انتهاء الخطر للمواطنين مع إغلاق الحادثة." });
    },
  });
}

// ---- persistence, cross-tab sync and (when configured) cross-device sync ----
let writing = false;     // taking in another tab's state: nothing to save or send
let fromRemote = false;  // taking in the shared room's state: save it here, do not send it back
useStore.subscribe((s, prev) => {
  if (s.reports === prev.reports && s.incidents === prev.incidents && s.tasks === prev.tasks &&
      s.closures === prev.closures && s.facilityStates === prev.facilityStates &&
      s.verifications === prev.verifications && s.aidUnits === prev.aidUnits && s.log === prev.log) return;
  if (writing) return;
  if (s.incidents !== prev.incidents || s.tasks !== prev.tasks) {
    const fixed = releaseClosedTasks(s);
    // write the cleaned tasks instead; this listener runs again for them
    if (fixed !== s) { useStore.setState({ tasks: fixed.tasks }); return; }
  }
  localStorage.setItem(STORAGE_KEY, JSON.stringify(persisted(s)));
  if (!fromRemote) syncChanged();
});
const persisted = (s: State): Persisted => ({
  reports: s.reports, incidents: s.incidents, tasks: s.tasks, closures: s.closures, facilityStates: s.facilityStates,
  verifications: s.verifications, aidUnits: s.aidUnits, log: s.log,
});
function adopt(data: Persisted) {
  const base = useStore.getState().baseCity;
  // keep run ids that this tab already computed
  const runIds = new Map(useStore.getState().incidents.map((i) => [i.id, i.runId]));
  useStore.setState({ ...data, city: base && withFacilityStates(base, data.facilityStates, data.aidUnits), incidents: data.incidents.map((i) => ({ ...i, runId: i.runId ?? runIds.get(i.id) ?? null })) });
}
window.addEventListener("storage", (e) => {
  if (e.key !== STORAGE_KEY || !e.newValue) return;
  writing = true;
  adopt(normalise(JSON.parse(e.newValue)));
  writing = false;
});
startSync({
  read: () => persisted(useStore.getState()),
  apply: (p) => { fromRemote = true; try { adopt(p); } finally { fromRemote = false; } },
  normalise,
});

// ---- derived helpers ----

/** The incident's injured (estimate) and how many already have a bed (in the city or outside). */
export function patientCount(s: Pick<State, "city" | "runs" | "reports">, inc: Incident) {
  const reported = s.reports.filter((r) => inc.reportIds.includes(r.id)).reduce((n, r) => n + r.estimatedInjured, 0);
  const run = inc.runId ? s.runs[inc.runId] : undefined;
  const total = s.city && run?.status === "finished"
    ? injuredEstimate(situationMetrics(s.city, run), run.hazardType, reported)
    : reported;
  const atHospital = Object.values(inc.casualties?.atHospital ?? {}).reduce((a, b) => a + b, 0);
  const outside = inc.casualties?.outside ?? 0;
  return { total, atHospital, outside, placed: atHospital + outside };
}
export function activeRun(s: State): SimulationRun | undefined {
  const inc = s.incidents.find((i) => i.id === s.activeIncidentId);
  return inc?.runId ? s.runs[inc.runId] : undefined;
}

export function elapsedNow(s: State): number {
  const run = activeRun(s);
  return run?.frames[Math.min(s.frameIndex, run.frames.length - 1)]?.elapsedSeconds ?? 0;
}

const ACTIVE: Task["status"][] = ["pending", "accepted", "en_route", "on_site", "in_progress"];
export const isActiveTask = (t: Task) => ACTIVE.includes(t.status);

/** Where a unit is at simulation time `t`, and whether its route has arrived. UI-side derivation. */
export function taskProgress(t: Task, elapsed: number) {
  const r = t.route;
  if (r.status !== "reachable" || !r.estimatedSeconds) return { fraction: 0, arrived: false, metres: 0 };
  const travelled = Math.max(0, elapsed - t.assignedElapsedSeconds);
  const fraction = Math.min(1, travelled / r.estimatedSeconds);
  return { fraction, arrived: fraction >= 1, metres: fraction * r.lengthMeters };
}

/** Verification teams that are out (on the way or on site) right now. */
export function busyTeams(verifications: Verification[], now: number): Set<string> {
  return new Set(verifications.filter((v) => {
    const p = phaseOf(v, now).phase;
    return p === "en_route" || p === "on_site";
  }).map((v) => v.teamId));
}
