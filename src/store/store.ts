// App state. Reports, incidents and tasks are kept in localStorage and synced between tabs,
// so a report sent from the citizen app shows up in the operations room straight away.
// Runs are recomputed on demand (same scenario + seed -> same run) and are not persisted.

import { create } from "zustand";
import { placeScenario, type City, type HazardType, type XY } from "../data/city";
import type { Incident, Report, SimulationRun, Task } from "../api/contracts";
import { requestRoute, requestRun } from "../api/client";

const STORAGE_KEY = "disaster-ops/v1";
export const CONTEXT_ID = "ctx-training-1";

export type Selection =
  | { kind: "facility" | "unit" | "report" | "incident" | "building"; id: string }
  | null;

export interface Layers {
  terrain: boolean;
  buildings: boolean;
  hazard: boolean;
  grid: boolean;
  wind: boolean;
  assessment: boolean;
}

interface Persisted { reports: Report[]; incidents: Incident[]; tasks: Task[] }

interface State extends Persisted {
  city: City | null;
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

  submitReport: (r: { incidentType: Report["incidentType"]; location: XY; description: string; estimatedInjured: number; ownerId: string }) => Report;
  reviewReport: (id: string) => void;
  rejectReport: (id: string, reason: string) => void;
  confirmReport: (id: string, incidentType: HazardType) => Incident;
  attachToIncident: (reportId: string, incidentId: string) => void;
  startRun: (incidentId: string, scenarioId: string) => Promise<void>;
  assignUnit: (incidentId: string, unitId: string, excludedRoadIds: string[]) => Task;
  setTaskStatus: (taskId: string, status: Task["status"]) => void;
  setIncidentStatus: (id: string, status: Incident["status"]) => void;
  resetDemo: () => void;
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
  return { reports, incidents, tasks: [] };
}

function load(): Persisted {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (raw) return JSON.parse(raw);
  } catch { /* fall through to seed */ }
  return seedData();
}

const initial = load();
const HAZARD_TITLE: Record<HazardType, string> = { fire: "حريق", earthquake: "زلزال", flood: "فيضان", chemical: "متتبع كيميائي افتراضي" };
const arabicDigits = (n: number) => n.toLocaleString("ar-SY", { minimumIntegerDigits: 3, useGrouping: false });

export const useStore = create<State>((set, get) => ({
  ...initial,
  city: null,
  runs: {},
  activeIncidentId: initial.incidents[0]?.id ?? null,
  selection: initial.incidents[0] ? { kind: "incident", id: initial.incidents[0].id } : null,
  frameIndex: 0,
  playing: false,
  speed: 2,
  windowMinutes: 10,
  layers: { terrain: true, buildings: true, hazard: true, grid: false, wind: true, assessment: true },
  pickMode: false,

  setCity: (city) => set({ city }),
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
  setIncidentStatus: (id, status) => set((s) => ({ incidents: s.incidents.map((i) => (i.id === id ? { ...i, status } : i)) })),
  resetDemo: () => {
    const fresh = seedData();
    set({ ...fresh, runs: {}, activeIncidentId: fresh.incidents[0].id, selection: { kind: "incident", id: fresh.incidents[0].id }, frameIndex: 0, playing: false });
    const inc = fresh.incidents[0];
    void get().startRun(inc.id, inc.scenarioId!);
  },
}));

// ---- persistence + cross-tab sync ----
let writing = false;
useStore.subscribe((s, prev) => {
  if (s.reports === prev.reports && s.incidents === prev.incidents && s.tasks === prev.tasks) return;
  if (writing) return;
  localStorage.setItem(STORAGE_KEY, JSON.stringify({ reports: s.reports, incidents: s.incidents, tasks: s.tasks }));
});
window.addEventListener("storage", (e) => {
  if (e.key !== STORAGE_KEY || !e.newValue) return;
  writing = true;
  const data = JSON.parse(e.newValue) as Persisted;
  // keep run ids that this tab already computed
  const runIds = new Map(useStore.getState().incidents.map((i) => [i.id, i.runId]));
  useStore.setState({ ...data, incidents: data.incidents.map((i) => ({ ...i, runId: i.runId ?? runIds.get(i.id) ?? null })) });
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
