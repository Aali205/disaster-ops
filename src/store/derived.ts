// Memoised values derived from the store, shared by the map loop and the panels.

import type { Assessment, Incident, SimulationRun } from "../api/contracts";
import { requestAssessment } from "../api/client";
import { placeScenario, type City, type Scenario } from "../data/city";
import { activeRun, closuresIn, elapsedNow, useStore } from "./store";

type S = ReturnType<typeof useStore.getState>;

let lastKey = "";
let lastValue: Assessment | null = null;
let lastCity: City | null = null;

/** Roads closed during [from, to]: the incident scenario's closures plus operator closures. */
export function closedRoadIds(s: S, inc: Incident | undefined, from: number, to: number): string[] {
  const ids = new Set(scenarioOf(s.city, inc)?.blockedRoads ?? []);
  for (const c of closuresIn(s.closures, from, to)) ids.add(c.roadId);
  return [...ids].sort();
}

export function activeIncident(s: S): Incident | undefined {
  return s.incidents.find((i) => i.id === s.activeIncidentId);
}

export function scenarioOf(city: City | null, inc: Incident | undefined): Scenario | undefined {
  const t = inc?.scenarioId ? city?.scenarios.find((x) => x.id === inc.scenarioId) : undefined;
  return t && placeScenario(t, inc!.location);
}

/** Assessment for the active run over [now, now + window]. Null until a run has finished. */
export function currentAssessment(s: S): Assessment | null {
  const run: SimulationRun | undefined = activeRun(s);
  if (!s.city || !run || run.status !== "finished") return null;
  const from = elapsedNow(s);
  const to = from + s.windowMinutes * 60;
  const closed = closedRoadIds(s, activeIncident(s), from, to);
  const key = `${run.runId}:${from}:${to}:${closed.join(",")}`;
  if (key === lastKey && lastValue && lastCity === s.city) return lastValue;
  lastCity = s.city;
  lastKey = key;
  lastValue = requestAssessment(s.city, run, from, to, closed, {});
  return lastValue;
}

/** React hook form. Re-renders when the frame, window or run changes. */
export function useAssessment(): Assessment | null {
  return useStore((s) => currentAssessment(s));
}
