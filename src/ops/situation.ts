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
// When the city's own units are not enough, the response escalates in stages:
//   1. local:    evacuation order, the city's suitable units, re-evaluation
//   2. regional: up to REGIONAL_SUPPORT units from outside the city, a wider evacuation
//   3. national: a declared disaster, an alert to every citizen, national support for the rest
// Small hazards end at stage 1; a large woodland fire usually at stage 2; the earthquake needs 3.
//
// This is a frontend addition with fixed, explainable thresholds for the training city; it is
// not a model of response capacity and Madar's backend has no equivalent.

import type { City, HazardType } from "../data/city";
import { cellIndexAt } from "../data/city";
import type { SimulationRun } from "../api/contracts";
import { SPECIALTY_FOR, fmt } from "../ui/theme";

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

/** Units a hazard of this size needs: 3 to 14. The city has 9 suitable units per hazard type. */
export function unitsNeeded(m: SituationMetrics): number {
  return Math.min(14, 3 + Math.floor(m.areaM2 / 500_000) + Math.floor(m.people / 800));
}

/** Share of the people inside the hazard who need a hospital, by hazard type (training values). */
const INJURY_RATE: Record<HazardType, number> = { fire: 0.03, flood: 0.01, chemical: 0.05, earthquake: 0.04 };

/** Injured who need a hospital: from the hazard's reach, or the reports' own estimates if more. */
export function injuredEstimate(m: SituationMetrics, type: HazardType, reportedInjured: number): number {
  return Math.max(Math.round(m.people * INJURY_RATE[type]), reportedInjured);
}

/** Most units a regional support request brings in. */
export const REGIONAL_SUPPORT = 4;
/** Widest evacuation, metres. */
export const MAX_EVACUATION_M = 3000;

/** The city's own units suitable for this hazard type (support units from outside not counted). */
export function localUnits(city: City, type: HazardType): number {
  return city.units.filter((u) => SPECIALTY_FOR[type].includes(u.specialty) && !u.station.startsWith("aid")).length;
}

export type Support = "regional" | "national";

export interface ReportOptions {
  /** Re-evaluation: units working on the incident. */
  units?: number;
  /** 1 for the first report. */
  round?: number;
  /** Support already asked for. */
  support?: Support;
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

export function situationReport(city: City, run: SimulationRun, opt: ReportOptions = {}): SituationReport {
  const { units, round = 1, support } = opt;
  const m = situationMetrics(city, run);
  const need = unitsNeeded(m);
  const local = localUnits(city, run.hazardType);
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
    run.hazardType === "earthquake" ? "الهزة شملت كامل المدينة وانتهت، والعمل الآن بحث وإنقاذ في المباني المتضررة." : m.growing ? "الخطر ما زال يتوسع عند نهاية الحساب." : "الخطر توقف عن التوسع قبل نهاية الحساب.",
  ];

  if (units !== undefined) lines.push(`الوحدات العاملة على الحادثة: ${fmt(units)} من ${fmt(need)} مطلوبة.`);

  if (out) {
    if (units !== undefined) {
      reasons.push(`الوحدات العاملة ${fmt(units)} من ${fmt(need)} مطلوبة.`);
      if (need > local && !support) reasons.push(`المطلوب ${fmt(need)} وحدة، ووحدات المدينة المناسبة لهذا النوع من الخطر ${fmt(local)} فقط.`);
    }
    const recommendation =
      round === 1 ? `إصدار أمر إخلاء ضمن ${fmt(evacuationRadius(m))} م، وإرسال ${fmt(need)} وحدات على الأقل، ثم إعادة تقييم الوضع.`
      : support === "national" ? "الدعم الوطني في الطريق. تابع إعادة التقييم حتى تصل الوحدات وينحسر الخطر."
      : support === "regional" ? "الوحدات المحلية والدعم الإقليمي لا تكفي: أعلن حالة كارثة ليصل تنبيه عام إلى كل المواطنين ويُطلب دعم وطني، ثم أعد التقييم."
      : need > local ? "وحدات المدينة لا تكفي: اطلب دعمًا من خارج المدينة، ووسّع منطقة الإخلاء، ثم أعد التقييم."
      : "أرسل الوحدات الناقصة، ثم أعد التقييم.";
    return {
      verdict: "out_of_control", title: round > 1 ? "الوضع لا يزال خارج نطاق السيطرة" : "الوضع خارج نطاق السيطرة",
      lines, reasons, metrics: m, unitsNeeded: need, recommendation,
    };
  }
  const helped = enough && reasons.length > 0;
  return {
    verdict: "contained",
    title: helped && support === "national" ? "الوضع تحت السيطرة بعد وصول الدعم الوطني"
      : helped && support === "regional" ? "الوضع تحت السيطرة بعد وصول الدعم الخارجي"
      : "الوضع تحت السيطرة",
    lines, metrics: m, unitsNeeded: need,
    reasons: helped ? [] : reasons,
    recommendation: helped
      ? "السيطرة تحققت بالوحدات المرسلة. تابع حتى انتهاء الخطر، ثم أغلق الحادثة."
      : "متابعة العمل بالوحدات المرسلة حتى انتهاء الخطر، ثم إغلاق الحادثة.",
  };
}
