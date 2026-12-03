// App state. Reports, incidents and tasks are kept in localStorage and synced between tabs,
// so a report sent from the citizen app shows up in the operations room straight away.
// Runs are recomputed on demand (same scenario + seed -> same run) and are not persisted.

import { create } from "zustand";
import { placeScenario, type City, type HazardType, type XY } from "../data/city";
import type { Closure, FacilityState, Incident, Report, SimulationRun, Task, Verification } from "../api/contracts";
import { DEMO_REPORTS, demoReport, phaseOf, verifyTeams } from "../ops/verification";
import { requestRoute, requestRun } from "../api/client";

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

interface Persisted {
  reports: Report[]; incidents: Incident[]; tasks: Task[];
  closures: Closure[];
  facilityStates: Record<string, FacilityState>;
  verifications: Verification[];
  /** Demo report templates already sent, by index. */
  demoSent: number[];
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

  submitReport: (r: { incidentType: Report["incidentType"]; location: XY; description: string; estimatedInjured: number; ownerId?: string; simTruth?: Report["simTruth"] }) => Report;
  reviewReport: (id: string) => void;
  rejectReport: (id: string, reason: string) => void;
  confirmReport: (id: string, incidentType: HazardType) => Incident;
  attachToIncident: (reportId: string, incidentId: string) => void;
  startRun: (incidentId: string, scenarioId: string) => Promise<void>;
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
  /** Send the next of the five demo reports (random order). Null when all five are out. */
  sendDemoReport: () => Report | null;
}

const uid = (p: string) => `${p}-${crypto.randomUUID().slice(0, 8)}`;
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
  return { reports, incidents, tasks: [], closures: [], facilityStates: {}, verifications: [], demoSent: [] };
}

function load(): Persisted {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (raw) return { closures: [], facilityStates: {}, verifications: [], demoSent: [], ...JSON.parse(raw) };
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

  setCity: (c) => set({ baseCity: c, city: withFacilityStates(c, get().facilityStates) }),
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

  submitReport: ({ incidentType, location, description, estimatedInjured, ownerId, simTruth }) => {
    const report: Report = {
      id: uid("rep"), trackingCode: trackingCode(), clientRequestId: crypto.randomUUID(),
      incidentType, description, location, estimatedInjured, status: "received",
      receivedAt: new Date().toISOString(), incidentId: null, ownerId, simTruth,
    };
    set((s) => ({ reports: [report, ...s.reports] }));
    return report;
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
    set((s) => ({
      incidents: [incident, ...s.incidents],
      reports: s.reports.map((x) => (x.id === id ? { ...x, status: "confirmed", incidentId: incident.id } : x)),
      activeIncidentId: incident.id,
      selection: { kind: "incident", id: incident.id },
      frameIndex: 0,
    }));
    return incident;
  },
  attachToIncident: (reportId, incidentId) =>
    set((s) => ({
      reports: s.reports.map((x) => (x.id === reportId ? { ...x, status: "merged", incidentId } : x)),
      incidents: s.incidents.map((i) => (i.id === incidentId ? { ...i, reportIds: [...i.reportIds, reportId] } : i)),
    })),
  startRun: async (incidentId, scenarioId) => {
    const city = get().city;
    if (!city) return;
    const inc = get().incidents.find((i) => i.id === incidentId);
    const scenario = placeScenario(city.scenarios.find((s) => s.id === scenarioId)!, inc?.location);
    set((s) => ({ incidents: s.incidents.map((i) => (i.id === incidentId ? { ...i, scenarioId } : i)) }));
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
      },
    });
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
      const incidents = s.incidents.map((i) => (i.id === id ? { ...i, status } : i));
      const tasks = s.tasks.map((t) => (t.incidentId === id && isActiveTask(t) ? { ...t, status: "completed" as const } : t));
      if (s.activeIncidentId !== id) return { incidents, tasks };
      const next = incidents.find((i) => i.status !== "closed")?.id ?? null;
      const shown = s.selection?.kind === "incident" && s.selection.id === id;
      return { incidents, tasks, activeIncidentId: next, frameIndex: 0, playing: false, selection: shown ? null : s.selection };
    });
    const next = get().activeIncidentId;
    const inc = next ? get().incidents.find((i) => i.id === next) : undefined;
    if (inc?.scenarioId && !get().runs[inc.runId ?? ""]) void get().startRun(inc.id, inc.scenarioId);
  },
  resetDemo: () => {
    const fresh = seedData();
    const base = get().baseCity;
    set({ ...fresh, city: base && withFacilityStates(base, fresh.facilityStates), runs: {}, activeIncidentId: fresh.incidents[0].id, selection: { kind: "incident", id: fresh.incidents[0].id }, frameIndex: 0, playing: false });
    const inc = fresh.incidents[0];
    void get().startRun(inc.id, inc.scenarioId!);
  },

  dispatchVerification: (reportId, teamId, excludedRoadIds, by) => {
    const { city, reports } = get();
    const r = reports.find((x) => x.id === reportId);
    const team = city && verifyTeams(city).find((t) => t.id === teamId);
    if (!city || !r || !team) return null;
    const route = requestRoute(city, team.node, r.location, excludedRoadIds, 0, 0);
    if (route.status !== "reachable") return null;
    const v: Verification = {
      id: uid("ver"), reportId, teamId, teamName: team.name, dispatchedAt: new Date().toISOString(),
      route, status: "active", dispatchedBy: by,
    };
    set((s) => ({
      verifications: [v, ...s.verifications],
      reports: s.reports.map((x) => (x.id === reportId && x.status === "received" ? { ...x, status: "reviewing" } : x)),
    }));
    return v;
  },
  cancelVerification: (id) => set((s) => ({ verifications: s.verifications.map((v) => (v.id === id ? { ...v, status: "cancelled" } : v)) })),
  sendDemoReport: () => {
    const { city, demoSent } = get();
    const left = DEMO_REPORTS.map((_, i) => i).filter((i) => !demoSent.includes(i));
    if (!city || !left.length) return null;
    const i = left[Math.floor(Math.random() * left.length)];
    const r = get().submitReport(demoReport(city, i));
    set((s) => ({ demoSent: [...s.demoSent, i] }));
    return r;
  },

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
    set({ facilityStates, city: base && withFacilityStates(base, facilityStates) });
    return null;
  },
}));

/** Apply operator facility states to the loaded city. Occupancy counts occupied + reserved,
 *  so the engines' "capacity - occupancy" is Madar's available capacity. */
export function withFacilityStates(base: City, states: Record<string, FacilityState>): City {
  if (!Object.keys(states).length) return base;
  return {
    ...base,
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

// ---- persistence + cross-tab sync ----
let writing = false;
useStore.subscribe((s, prev) => {
  if (s.reports === prev.reports && s.incidents === prev.incidents && s.tasks === prev.tasks &&
      s.closures === prev.closures && s.facilityStates === prev.facilityStates &&
      s.verifications === prev.verifications && s.demoSent === prev.demoSent) return;
  if (writing) return;
  const data: Persisted = {
    reports: s.reports, incidents: s.incidents, tasks: s.tasks, closures: s.closures, facilityStates: s.facilityStates,
    verifications: s.verifications, demoSent: s.demoSent,
  };
  localStorage.setItem(STORAGE_KEY, JSON.stringify(data));
});
window.addEventListener("storage", (e) => {
  if (e.key !== STORAGE_KEY || !e.newValue) return;
  writing = true;
  const data = { closures: [], facilityStates: {}, verifications: [], demoSent: [], ...JSON.parse(e.newValue) } as Persisted;
  const base = useStore.getState().baseCity;
  // keep run ids that this tab already computed
  const runIds = new Map(useStore.getState().incidents.map((i) => [i.id, i.runId]));
  useStore.setState({ ...data, city: base && withFacilityStates(base, data.facilityStates), incidents: data.incidents.map((i) => ({ ...i, runId: i.runId ?? runIds.get(i.id) ?? null })) });
  writing = false;
});

// ---- derived helpers ----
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
