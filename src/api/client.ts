// One entry point for everything the screens ask of the backend.
// VITE_API_MODE=mock (default) uses the local data and the stand-in engines;
// VITE_API_MODE=http will call Haidar's API once its endpoints are known (see http.ts).

import type { City, Scenario, XY } from "../data/city";
import type { Assessment, Guidance, RouteResult, SimulationRun } from "./contracts";
import { MOCK_MODEL_VERSION, hashString, runFire, runFlood, runQuake, runTracer } from "./mock/engines";
import { assess, route } from "./mock/assessment";
import { guide } from "./mock/guidance";
import { fmt } from "../ui/theme";

export const API_MODE = (import.meta.env.VITE_API_MODE as string) === "http" ? "http" : "mock";

export interface RunRequest {
  city: City;
  scenario: Scenario;
  incidentId: string | null;
  contextId: string;
  /** Called with partial state while the run is pending, then with the finished run. */
  onUpdate: (run: SimulationRun) => void;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export async function requestRun({ city, scenario, incidentId, contextId, onUpdate }: RunRequest): Promise<SimulationRun> {
  if (API_MODE === "http") throw new Error("وضع الخادم غير مهيأ بعد: أضف عنوان الـ API ونقاط الدخول في src/api/http.ts.");

  const seed = (city.meta.seed ^ hashString(`${scenario.id}@${scenario.x},${scenario.y}`)) >>> 0;
  const runId = `run-${scenario.id}-${seed.toString(16)}`; // same template + same source point -> same run id
  const placed = scenario.placedFrom
    ? [`مصدر الخطر وُضع عند موقع الحادثة (${fmt(scenario.x)}، ${fmt(scenario.y)} م) بدل نقطة المثال في القالب (${fmt(scenario.placedFrom[0])}، ${fmt(scenario.placedFrom[1])} م). الطقس والمعاملات من القالب، وإغلاقات الطرق الخاصة بنقطة المثال لم تُطبَّق.`]
    : [];
  const shell: SimulationRun = {
    resultSchemaVersion: 1, runId, contextId, datasetId: `${city.meta.id}@${city.meta.schemaVersion}`,
    incidentId, scenarioId: scenario.id, hazardType: scenario.type, modelVersion: MOCK_MODEL_VERSION,
    inputsSha256: hashString(JSON.stringify(scenario)).toString(16).padStart(8, "0"),
    resolutionMeters: 100, timeOrigin: scenario.type === "earthquake" ? "after-shaking" : "hazard-onset",
    isSynthetic: true, calibrationStatus: "academic-uncalibrated", status: "ready", progress: 0,
    metric: { label: "", unit: "" }, frames: [], series: [], ignoredInputs: [], warnings: placed, diagnostics: {},
  };
  onUpdate(shell);
  await sleep(350);
  onUpdate({ ...shell, status: "running", progress: 0.15 });
  await sleep(250);

  try {
    const out =
      scenario.type === "fire" ? runFire(city, scenario, seed)
      : scenario.type === "flood" ? runFlood(city, scenario)
      : scenario.type === "chemical" ? runTracer(city, scenario)
      : runQuake(city, scenario);
    onUpdate({ ...shell, status: "running", progress: 0.8 });
    await sleep(250);
    if (!out.frames.length) {
      const failed: SimulationRun = { ...shell, ...out, warnings: [...placed, ...out.warnings], status: "failed", progress: 1 };
      onUpdate(failed);
      return failed;
    }
    const done: SimulationRun = { ...shell, ...out, warnings: [...placed, ...out.warnings], status: "finished", progress: 1 };
    onUpdate(done);
    return done;
  } catch (e) {
    const failed: SimulationRun = { ...shell, status: "failed", progress: 1, warnings: [`فشل الحساب: ${(e as Error).message}`] };
    onUpdate(failed);
    return failed;
  }
}

export function requestAssessment(
  city: City, run: SimulationRun, from: number, to: number, closedRoadIds: string[], occupancy: Record<string, number>,
): Assessment {
  if (run.status !== "finished") throw new Error("التقييم يحتاج تشغيلًا مكتملًا.");
  const horizon = run.frames[run.frames.length - 1]?.validUntilSeconds ?? 0;
  return assess(city, run, from, Math.min(to, horizon), closedRoadIds, occupancy);
}

export function requestRoute(
  city: City, fromNode: string, to: XY, excludedRoadIds: string[], atSeconds: number, windowSeconds: number,
): RouteResult {
  return route(city, fromNode, to, excludedRoadIds, atSeconds, windowSeconds);
}

/** Guidance for the person who sent a report: a way out, the nearest shelter and hospital. */
export function requestGuidance(
  city: City, origin: XY, hazard: Parameters<typeof guide>[2],
  closedRoadIds: string[],
  linked?: Parameters<typeof guide>[4],
): Guidance {
  return guide(city, origin, hazard, closedRoadIds, linked);
}
