// Field verification of citizen reports, before the operations room decides.
//
// The operations room sends the nearest free verification team to the reported point. The team
// drives there on the road network (vehicle routing, closures respected), looks around, and sends
// a short field report with a recommendation: accept the report as an incident, or reject it as a
// false report. The decision stays with the operations room.
//
// This is a frontend addition: Madar's backend has report review (verify / confirm / reject) but
// no verification teams or field reports. Times run on the wall clock, sped up for the demo.
//
// Every report carries a hidden "ground truth" for the simulation (real or false). Demo reports
// set it explicitly; reports from the citizen app get one from their id (most are real). The
// operations room never sees it, only what the team reports.

import { useEffect, useState } from "react";
import type { City, HazardType, XY } from "../data/city";
import type { Report, Verification } from "../api/contracts";
import { hashString, mulberry32 } from "../api/mock/engines";
import { HAZARD, fmt } from "../ui/theme";

/** Demo time: one real second is this many seconds of travel. */
export const DEMO_SPEEDUP = 10;
/** Real seconds the team spends looking around once it arrives. */
export const ON_SITE_SECONDS = 12;

export interface VerifyTeam { id: string; name: string; station: string; node: string; x: number; y: number }

/** Two light verification teams at each response station. */
export function verifyTeams(city: City): VerifyTeam[] {
  const stations = city.facilities.filter((f) => f.kind === "station");
  return stations.flatMap((st, i) => [0, 1].map((k) => ({
    id: `vt-${i * 2 + k + 1}`, name: `فريق تحقق ${fmt(i * 2 + k + 1)}`, station: st.name, node: st.entrance, x: st.x, y: st.y,
  })));
}

export type Phase = "en_route" | "on_site" | "reported" | "cancelled";

export function phaseOf(v: Verification, now: number) {
  if (v.status === "cancelled") return { phase: "cancelled" as Phase, fraction: 0, secondsLeft: 0 };
  const t = (now - Date.parse(v.dispatchedAt)) / 1000;
  const travel = v.route.estimatedSeconds / DEMO_SPEEDUP;
  if (t < travel) return { phase: "en_route" as Phase, fraction: t / travel, secondsLeft: Math.ceil(travel - t) };
  if (t < travel + ON_SITE_SECONDS) return { phase: "on_site" as Phase, fraction: 1, secondsLeft: Math.ceil(travel + ON_SITE_SECONDS - t) };
  return { phase: "reported" as Phase, fraction: 1, secondsLeft: 0 };
}

/** Re-render every `ms` while something is moving. */
export function useNow(ms = 1000, active = true): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!active) return;
    const id = setInterval(() => setNow(Date.now()), ms);
    return () => clearInterval(id);
  }, [ms, active]);
  return now;
}

/** Hidden ground truth of a report, for the simulation only. */
export function truthOf(r: Report): "real" | "false" {
  if (r.simTruth) return r.simTruth;
  return mulberry32(hashString(r.id))() < 0.8 ? "real" : "false";
}

const AREA: Record<string, string> = {
  residential: "حي سكني", commercial: "منطقة تجارية", industrial: "منطقة صناعية", park: "حديقة عامة", woodland: "مساحة مشجرة",
};

export interface FieldReport {
  verdict: "confirmed" | "not_found";
  /** Short lines, in the order the team would say them. */
  lines: string[];
  observedInjured: number;
  /** Incident type the team suggests when it confirms. */
  suggestedType: HazardType;
  recommendation: string;
}

/** What the team reports. Deterministic for a report, so every tab shows the same text. */
export function fieldReport(city: City, r: Report, v: Verification): FieldReport {
  const rnd = mulberry32(hashString(`${r.id}:${v.id}`));
  const pick = <T,>(xs: T[]) => xs[Math.floor(rnd() * xs.length)];
  const between = (a: number, b: number) => Math.round(a + rnd() * (b - a));
  const land = city.landcover.find((l) => l.id === `land-${Math.floor(r.location[0] / 500)}-${Math.floor(r.location[1] / 500)}`);
  const where = land ? AREA[land.use] ?? "" : "";
  const arrived = `وصل ${v.teamName} إلى الموقع${where ? ` في ${where}` : ""} بعد نحو ${fmt(Math.max(1, Math.round(v.route.estimatedSeconds / 60)))} دقيقة.`;
  const type: HazardType = r.incidentType === "other" ? "fire" : r.incidentType;

  if (truthOf(r) === "false") {
    const found: Record<HazardType | "other", string[]> = {
      fire: ["لا نار ولا دخان في الموقع ومحيطه ضمن ٣٠٠ م. مصدر الدخان شواء في حديقة منزل.", "لا أثر لحريق. الدخان الذي رآه المبلّغ من حرق أعشاب مرخّص قرب الطريق، وانتهى."],
      flood: ["الطريق جاف ولا تجمّع مياه. يوجد تسرب صغير من أنبوب مياه، أُبلغت به البلدية.", "لا مياه على الطريق ولا في الأقبية المجاورة. البلاغ على الأرجح عن مكان آخر."],
      earthquake: ["لا أضرار ظاهرة في المباني المحيطة، والسكان لم يشعروا بهزة.", "تشقق قديم في جدار سور، لا علاقة له بهزة حديثة. لا خطر على السكان."],
      chemical: ["لا رائحة ولا تسرب. مصدر الرائحة حاوية نفايات لم تُفرغ منذ أيام.", "قياسات الفريق طبيعية، ولا عبوات أو مواد ظاهرة في المكان."],
      other: ["لا شيء في الموقع يستدعي تدخلًا."],
    };
    return {
      verdict: "not_found",
      lines: [arrived, pick(found[r.incidentType]), "سأل الفريق سكانًا في المكان، ولم يؤكد أحد ما ورد في البلاغ."],
      observedInjured: 0,
      suggestedType: type,
      recommendation: "رفض البلاغ كبلاغ كاذب.",
    };
  }

  const injured = Math.max(0, r.estimatedInjured + between(-1, 2));
  const seen: Record<HazardType, () => string> = {
    fire: () => `${pick(["دخان كثيف", "دخان أسود", "لهب ظاهر ودخان"])} في مساحة تقارب ${fmt(between(4, 30) * 100)} م²، والنار ${pick(["تمتد", "ما زالت محصورة لكنها قريبة من مبانٍ"])}.`,
    flood: () => `مياه تغمر الطريق بعمق نحو ${fmt(between(20, 70))} سم، وبدأت تدخل ${pick(["الطوابق الأرضية", "الأقبية"])}.`,
    earthquake: () => `تشققات في ${fmt(between(2, 6))} مبانٍ، و${pick(["انهيار جزئي في واجهة مبنى", "سقوط شرفة على الرصيف"])}.`,
    chemical: () => `رائحة نفاذة ضمن نحو ${fmt(between(1, 3) * 100)} م، و${pick(["عبوة متسربة قرب منشأة", "بقعة سائل مجهول على الطريق"])}. أبعد الفريق المارة.`,
  };
  return {
    verdict: "confirmed",
    lines: [
      arrived,
      seen[type](),
      injured ? `المصابون الظاهرون: ${fmt(injured)}.` : "لا مصابين ظاهرين حتى الآن.",
    ],
    observedInjured: injured,
    suggestedType: type,
    recommendation: `قبول البلاغ وإنشاء حادثة ${HAZARD[type].label}، ثم تشغيل محاكاة الخطر وإرسال الوحدات.`,
  };
}

// ---------------------------------------------------------------- demo reports

interface DemoTemplate {
  type: Report["incidentType"];
  truth: "real" | "false";
  /** Where: a scenario's source point, or a random building of this use. */
  near: { scenario: string } | { use: string };
  texts: string[];
  injured: [number, number];
}

/** Five reports for the presentation: three real, two false, sent in random order. */
export const DEMO_REPORTS: DemoTemplate[] = [
  { type: "fire", truth: "real", near: { scenario: "scenario-residential" }, injured: [1, 3],
    texts: ["دخان أسود يخرج من بناية سكنية في الطابق الثالث، وهناك أشخاص على الشرفات.", "حريق في شقة، والدخان يملأ درج البناية."] },
  { type: "flood", truth: "real", near: { scenario: "scenario-flood" }, injured: [0, 1],
    texts: ["المياه ارتفعت فوق الطريق قرب المجرى وبدأت تدخل البيوت.", "السيل يغمر الشارع، وسيارة عالقة في الماء."] },
  { type: "earthquake", truth: "real", near: { scenario: "scenario-earthquake" }, injured: [2, 5],
    texts: ["هزة قوية وتشققت جدران البناية، وهناك أشخاص محاصرون في الطابق الأرضي.", "سقطت شرفة بعد الهزة، والناس في الشارع."] },
  { type: "fire", truth: "false", near: { use: "residential" }, injured: [0, 0],
    texts: ["أرى دخانًا من بعيد خلف البنايات، ورائحة دخان قوية.", "دخان أبيض يرتفع من بين البيوت."] },
  { type: "chemical", truth: "false", near: { scenario: "scenario-chemical" }, injured: [0, 0],
    texts: ["رائحة غاز قوية في الشارع والناس تغطي أنوفها.", "رائحة كيميائية غريبة قرب المصانع."] },
];

/** Build one demo report from template `i`, with a random location around its point. */
export function demoReport(city: City, i: number): { incidentType: Report["incidentType"]; location: XY; description: string; estimatedInjured: number; simTruth: "real" | "false" } {
  const t = DEMO_REPORTS[i];
  let base: XY;
  if ("scenario" in t.near) {
    const s = city.scenarios.find((x) => x.id === (t.near as { scenario: string }).scenario)!;
    base = [s.x, s.y];
  } else {
    const use = t.near.use;
    const pool = city.buildings.filter((b) => b.use === use);
    const b = pool[Math.floor(Math.random() * pool.length)];
    base = [b.x, b.y];
  }
  const jitter = () => (Math.random() * 2 - 1) * 200;
  const clamp = (v: number, max: number) => Math.round(Math.min(max - 50, Math.max(50, v)));
  return {
    incidentType: t.type,
    location: [clamp(base[0] + jitter(), city.meta.width), clamp(base[1] + jitter(), city.meta.height)],
    description: t.texts[Math.floor(Math.random() * t.texts.length)],
    estimatedInjured: t.injured[0] + Math.floor(Math.random() * (t.injured[1] - t.injured[0] + 1)),
    simTruth: t.truth,
  };
}

