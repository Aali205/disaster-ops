// Situation report after the hazard calculation.
//
// Pressing "تشغيل الحساب" puts the incident in "قيد المعالجة". The calculation runs, the field
// teams work for a short while (PROCESSING_SECONDS, real time), and then the room gets a report:
// the situation is under control or out of control. The verdict comes from the scenario's own
// results at the end of the calculation: how much ground the hazard covers, how many buildings
// and people are inside it, whether a hospital or shelter is hit, and whether it is still growing.
//
// Out of control: the incident is escalated to high severity, and the room can order an evacuation
// (citizens near the incident get an alert), send the suggested units in one step, and ask for a
// re-evaluation. A re-evaluation counts the units working on the incident: with enough of them,
// the situation is brought under control.
//
// This is a frontend addition with fixed, explainable thresholds for the training city; it is
// not a model of response capacity and Madar's backend has no equivalent.

import type { City, HazardType } from "../data/city";
import { cellIndexAt } from "../data/city";
import type { SimulationRun } from "../api/contracts";
import { fmt } from "../ui/theme";

/** Real seconds between the end of the calculation and the situation report. */
export const PROCESSING_SECONDS = 10;

export interface SituationMetrics {
  /** Ground inside the hazard at its worst, m². */
  areaM2: number;
  buildings: number;
  people: number;
  /** Hospitals and shelters inside the hazard. */
  facilities: string[];
  /** Still growing when the calculation ends. */
  growing: boolean;
}

/** Units a hazard of this size needs (3 to 8; the city has 9 suitable units per hazard). */
export function unitsNeeded(m: SituationMetrics): number {
  return Math.min(8, 3 + Math.floor(m.areaM2 / 500_000) + Math.floor(m.people / 800));
}

/** Evacuation distance from the incident: the hazard's own reach plus a 300 m margin, 500 m at least. */
export function evacuationRadius(m: SituationMetrics): number {
  return Math.round(Math.max(500, Math.sqrt(m.areaM2 / Math.PI) + 300) / 50) * 50;
}

export interface SituationReport {
  verdict: "contained" | "out_of_control";
  unitsNeeded: number;
  title: string;
  lines: string[];
  reasons: string[];
  recommendation: string;
  metrics: SituationMetrics;
}

const last = (run: SimulationRun, key: string) => run.series.find((s) => s.key === key)?.points ?? [];

/** Cells the hazard reaches at its worst, by hazard type. */
function hitCells(run: SimulationRun): Set<number> {
  const cells = new Set<number>();
  const frames = run.frames;
  if (!frames.length) return cells;
  if (run.hazardType === "fire") {
    const end = frames[frames.length - 1];
    end.state?.forEach((v, i) => { if (v > 0) cells.add(i); });
    return cells;
  }
  if (run.hazardType === "earthquake") return cells; // judged by building damage instead
  const max = new Float32Array(frames[0].values.length);
  for (const f of frames) f.values.forEach((v, i) => { if (v > max[i]) max[i] = v; });
  // flood: water deeper than 30 cm; chemical: a tenth of the highest concentration or more
  const peak = max.reduce((m, v) => (Number.isFinite(v) && v > m ? v : m), 0);
  const limit = run.hazardType === "flood" ? 0.3 : peak * 0.1;
  max.forEach((v, i) => { if (Number.isFinite(v) && v >= limit && v > 0) cells.add(i); });
  return cells;
}

export function situationMetrics(city: City, run: SimulationRun): SituationMetrics {
  const grid = city.grid;
  const cellArea = grid.cellSize * grid.cellSize;
  let buildings = 0, people = 0;
  let facilities: string[] = [];
  let areaM2 = 0;

  if (run.hazardType === "earthquake") {
    const hit = new Set((run.buildings ?? []).filter((b) => b.damageClass === "heavy" || b.damageClass === "moderate").map((b) => b.buildingId));
    const byId = new Map(city.buildings.map((b) => [b.id, b]));
    const cells = new Set<number>();
    for (const id of hit) {
      const b = byId.get(id);
      if (!b) continue;
      buildings++; people += b.occ;
      cells.add(cellIndexAt(grid, b.x, b.y));
    }
    areaM2 = cells.size * cellArea;
    facilities = city.facilities.filter((f) => f.kind !== "station" && cells.has(cellIndexAt(grid, f.x, f.y))).map((f) => f.name);
    return { areaM2, buildings, people, facilities, growing: false };
  }

  const cells = hitCells(run);
  for (const b of city.buildings) {
    if (cells.has(cellIndexAt(grid, b.x, b.y))) { buildings++; people += b.occ; }
  }
  facilities = city.facilities.filter((f) => f.kind !== "station" && cells.has(cellIndexAt(grid, f.x, f.y))).map((f) => f.name);
  areaM2 = cells.size * cellArea;

  let growing = false;
  if (run.hazardType === "fire") {
    const burning = last(run, "burning");
    growing = (burning[burning.length - 1]?.[1] ?? 0) > 0;
  } else if (run.hazardType === "flood") {
    const fl = last(run, "flooded");
    const max = Math.max(0, ...fl.map((p) => p[1]));
    growing = max > 0 && (fl[fl.length - 1]?.[1] ?? 0) >= max * 0.95;
  } else {
    const mass = last(run, "mass");
    const max = Math.max(0, ...mass.map((p) => p[1]));
    growing = max > 0 && (mass[mass.length - 1]?.[1] ?? 0) >= max * 0.95;
  }
  return { areaM2, buildings, people, facilities, growing };
}

/** Out of control when any of these is passed. Tuned on the training city's six scenarios. */
const LIMIT: Record<HazardType, { areaM2: number; people: number }> = {
  fire: { areaM2: 200_000, people: 400 },
  flood: { areaM2: 800_000, people: 600 },
  chemical: { areaM2: 1_500_000, people: 800 },
  earthquake: { areaM2: 2_000_000, people: 3000 },
};

const km2 = (m2: number) => (m2 >= 100_000 ? `${fmt(Math.round(m2 / 10_000) / 100)} كم²` : `${fmt(Math.round(m2 / 1000) * 1000)} م²`);

/** units: given on a re-evaluation, the units working on the incident. */
export function situationReport(city: City, run: SimulationRun, units?: number): SituationReport {
  const m = situationMetrics(city, run);
  const need = unitsNeeded(m);
  const lim = LIMIT[run.hazardType];
  const reasons: string[] = [];
  if (m.areaM2 > lim.areaM2) reasons.push(`المساحة المتأثرة ${km2(m.areaM2)} أكبر من قدرة الاستجابة المحلية (${km2(lim.areaM2)}).`);
  if (m.people > lim.people) reasons.push(`نحو ${fmt(m.people)} شخص داخل منطقة الخطر، أكثر من ${fmt(lim.people)}.`);
  if (m.facilities.length) reasons.push(`الخطر يصل إلى ${m.facilities.join("، ")}.`);
  if (m.growing && m.areaM2 > lim.areaM2 / 2) reasons.push("الخطر ما زال يتوسع عند نهاية الحساب.");
  const enough = units !== undefined && units >= need;
  const out = reasons.length > 0 && !enough;

  const lines = [
    run.hazardType === "earthquake"
      ? `مبانٍ بضرر متوسط أو كبير: ${fmt(m.buildings)}، يسكنها نحو ${fmt(m.people)} شخص.`
      : `المساحة المتأثرة: ${km2(m.areaM2)}، وفيها ${fmt(m.buildings)} مبنى ونحو ${fmt(m.people)} شخص.`,
    m.facilities.length ? `مرافق داخل منطقة الخطر: ${m.facilities.join("، ")}.` : "لا مشفى ولا ملجأ داخل منطقة الخطر.",
    run.hazardType === "earthquake" ? "الهزة انتهت، والعمل الآن بحث وإنقاذ." : m.growing ? "الخطر ما زال يتوسع عند نهاية الحساب." : "الخطر توقف عن التوسع قبل نهاية الحساب.",
  ];

  if (units !== undefined) lines.push(`الوحدات العاملة على الحادثة: ${fmt(units)} من ${fmt(need)} مطلوبة.`);

  if (out) {
    return {
      verdict: "out_of_control", title: "الوضع خارج نطاق السيطرة", lines, reasons, metrics: m, unitsNeeded: need,
      recommendation: `إصدار أمر إخلاء ضمن ${fmt(evacuationRadius(m))} م، وإرسال ${fmt(need)} وحدات على الأقل، ثم إعادة تقييم الوضع.`,
    };
  }
  return {
    verdict: "contained", title: "الوضع تحت السيطرة", lines, metrics: m, unitsNeeded: need,
    reasons: enough && reasons.length ? [] : reasons,
    recommendation: enough && reasons.length
      ? "السيطرة تحققت بالوحدات المرسلة. تابع حتى انتهاء الخطر، ثم أغلق الحادثة."
      : "متابعة العمل بالوحدات المرسلة حتى انتهاء الخطر، ثم إغلاق الحادثة.",
  };
}
