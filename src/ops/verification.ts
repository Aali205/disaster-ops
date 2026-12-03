// Field verification of citizen reports, before the operations room decides.
//
// The operations room sends the nearest free verification team to the reported point. The team
// drives there on the road network (vehicle routing, closures respected), looks around, and sends
// a short field report with a recommendation: accept the report as an incident, or reject it as a
// false report. The decision stays with the operations room.
//
// Fire and flood reports are checked by the team's drone: it flies straight to the point, well
// above the roads, and films it (thermal camera for fire), so the room hears back sooner. A
// chemical leak (and any other report) needs the team on the ground to measure and confirm.
//
// A new report gets the nearest free team automatically; the operations room can also send one.
// The field report is one of five, chosen at random for each report (three confirm, two find
// nothing). When a report is accepted, hospitals and shelters in its area close until the
// incident is closed.
//
// This is a frontend addition: Madar's backend has report review (verify / confirm / reject) but
// no verification teams or field reports. Times run on the wall clock, sped up for the demo.

import { useEffect, useState } from "react";
import type { City, HazardType, XY } from "../data/city";
import type { Report, RouteResult, Verification } from "../api/contracts";
import { requestRoute } from "../api/client";
import { hashString, mulberry32 } from "../api/mock/engines";
import { HAZARD, fmt } from "../ui/theme";

/** Demo time: one real second is this many seconds of travel. */
export const DEMO_SPEEDUP = 10;
/** Real seconds the team spends looking around once it arrives. */
export const ON_SITE_SECONDS = 12;
/** A drone films the site faster than a team walks it. */
export const DRONE_ON_SITE_SECONDS = 6;
/** Drone cruise speed, m/s (about 54 km/h), in a straight line. */
export const DRONE_SPEED_MPS = 15;

/** How a report is checked: drone for fire and flood, the team on the ground for the rest. */
export function methodFor(type: Report["incidentType"]): "drone" | "ground" {
  return type === "fire" || type === "flood" ? "drone" : "ground";
}

/** Who is out: the team's drone, or the team itself. */
export function verifierName(v: Pick<Verification, "teamName" | "method">): string {
  return v.method === "drone" ? `درون ${v.teamName}` : v.teamName;
}

export const METHOD = {
  drone: { label: "درون", going: "الدرون في الجو باتجاه الموقع، والفريق باقٍ في المركز", there: "الدرون فوق الموقع يصوّر المكان" },
  ground: { label: "فريق ميداني", going: "في الطريق إلى الموقع", there: "في الموقع يعاين المكان" },
} as const;

/** The trip for a team to a report: a straight flight for a drone, the road network otherwise. */
export function teamTrip(city: City, team: VerifyTeam, to: XY, type: Report["incidentType"], closedRoadIds: string[]): RouteResult {
  if (methodFor(type) === "ground") return requestRoute(city, team.node, to, closedRoadIds, 0, 0);
  const lengthMeters = Math.hypot(to[0] - team.x, to[1] - team.y);
  return { status: "reachable", path: [[team.x, team.y], to], roadIds: [], lengthMeters, estimatedSeconds: lengthMeters / DRONE_SPEED_MPS, travelMode: "air", evaluatedAtSeconds: 0, windowSeconds: 0 };
}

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
  const look = v.method === "drone" ? DRONE_ON_SITE_SECONDS : ON_SITE_SECONDS;
  if (t < travel + look) return { phase: "on_site" as Phase, fraction: 1, secondsLeft: Math.ceil(travel + look - t) };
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

/** Hospitals and shelters this close to an accepted report are closed while the incident lasts. */
export const AREA_RADIUS_M = 500;

/** Open hospitals and shelters within the report's area, nearest first. */
export function facilitiesInArea(city: City, at: XY) {
  return city.facilities
    .filter((f) => f.kind !== "station" && f.status === "open")
    .map((f) => ({ f, d: Math.hypot(f.x - at[0], f.y - at[1]) }))
    .filter((x) => x.d <= AREA_RADIUS_M)
    .sort((a, b) => a.d - b.d);
}

const AREA: Record<string, string> = {
  residential: "حي سكني", commercial: "منطقة تجارية", industrial: "منطقة صناعية", park: "حديقة عامة", woodland: "مساحة مشجرة",
};

export interface FieldReport {
  /** Which of the five reports (0-4). */
  template: number;
  verdict: "confirmed" | "not_found";
  title: string;
  /** Short lines, in the order the team would say them. */
  lines: string[];
  observedInjured: number;
  /** Incident type the team suggests when it confirms. */
  suggestedType: HazardType;
  recommendation: string;
}

type Kind = HazardType | "other";
type Line = (n: (a: number, b: number) => number) => string;

/**
 * The five field reports. Each report from a citizen gets one of them at random (fixed per
 * report, so every tab shows the same one). Three confirm the hazard at different strengths,
 * two find nothing. The wording follows the reported hazard type.
 */
const FIELD_REPORTS: Array<{ verdict: FieldReport["verdict"]; title: string; injured: [number, number]; seen: Record<Kind, Line>; rec: string }> = [
  {
    verdict: "confirmed", title: "خطر كبير ومصابون", injured: [2, 6],
    seen: {
      fire: (n) => `حريق كبير ودخان أسود كثيف في مساحة تقارب ${fmt(n(15, 40) * 100)} م²، والنار تمتد نحو المباني المجاورة.`,
      flood: (n) => `المياه تغمر الشارع بعمق نحو ${fmt(n(60, 110))} سم وتدخل البيوت، وهناك سيارات عالقة.`,
      earthquake: (n) => `انهيار جزئي في مبنى، وتشققات كبيرة في ${fmt(n(4, 9))} مبانٍ، وأشخاص محاصرون.`,
      chemical: (n) => `تسرب واضح من خزان، ورائحة خانقة ضمن نحو ${fmt(n(3, 6) * 100)} م، وأشخاص يعانون ضيق نفس.`,
      other: () => "حالة طارئة واسعة تحتاج تدخلًا فوريًا.",
    },
    rec: "قبول البلاغ فورًا، وإرسال الوحدات، وإخلاء المنطقة المحيطة.",
  },
  {
    verdict: "confirmed", title: "خطر متوسط", injured: [0, 2],
    seen: {
      fire: (n) => `حريق في ${n(0, 1) ? "شقة" : "مستودع"} ودخان ظاهر، المساحة المشتعلة نحو ${fmt(n(3, 10) * 100)} م².`,
      flood: (n) => `مياه على الطريق بعمق نحو ${fmt(n(25, 55))} سم، وبدأت تصل إلى الطوابق الأرضية.`,
      earthquake: (n) => `تشققات في ${fmt(n(2, 4))} مبانٍ وسقوط حجارة من واجهة، ولا محاصرين ظاهرين.`,
      chemical: (n) => `رائحة نفاذة ضمن نحو ${fmt(n(1, 3) * 100)} م، وعبوة متسربة قرب منشأة. أبعد الفريق المارة.`,
      other: () => "حالة طارئة مؤكدة تحتاج تصنيفًا ووحدة استجابة.",
    },
    rec: "قبول البلاغ وإنشاء حادثة، ثم تشغيل محاكاة الخطر وإرسال الوحدات.",
  },
  {
    verdict: "confirmed", title: "خطر محدود", injured: [0, 1],
    seen: {
      fire: () => "حريق صغير في حاوية أو أعشاب قرب الطريق، محصور حتى الآن لكنه قريب من مبنى.",
      flood: () => "تجمّع مياه على جزء من الطريق بعمق قليل، والمجرى قريب من الامتلاء.",
      earthquake: () => "تشققات خفيفة في جدار مبنى واحد، والسكان خرجوا إلى الشارع.",
      chemical: () => "رائحة خفيفة قرب منشأة صناعية، ومصدرها غير واضح بعد.",
      other: () => "حالة محدودة، لكنها تحتاج متابعة.",
    },
    rec: "قبول البلاغ وإرسال وحدة واحدة للمتابعة.",
  },
  {
    verdict: "not_found", title: "لا شيء في الموقع", injured: [0, 0],
    seen: {
      fire: () => "لا نار ولا دخان في الموقع ومحيطه ضمن ٣٠٠ م.",
      flood: () => "الطريق جاف ولا تجمّع مياه في الموقع ولا في الأقبية المجاورة.",
      earthquake: () => "لا أضرار ظاهرة في المباني المحيطة، والسكان لم يشعروا بهزة.",
      chemical: () => "لا رائحة ولا تسرب، وقياسات الفريق طبيعية.",
      other: () => "لا شيء في الموقع يستدعي تدخلًا.",
    },
    rec: "رفض البلاغ كبلاغ كاذب.",
  },
  {
    verdict: "not_found", title: "إنذار خاطئ", injured: [0, 0],
    seen: {
      fire: () => "مصدر الدخان شواء في حديقة منزل، ولا خطر.",
      flood: () => "المياه من أنبوب مكسور صغير، أُبلغت به البلدية، ولا فيضان.",
      earthquake: () => "تشقق قديم في سور، لا علاقة له بهزة حديثة.",
      chemical: () => "مصدر الرائحة حاوية نفايات لم تُفرغ منذ أيام.",
      other: () => "ما رآه المبلّغ لا يشكّل حالة طارئة.",
    },
    rec: "رفض البلاغ كبلاغ كاذب.",
  },
];

/** Which of the five reports a citizen report gets: random, but fixed for that report. */
export function templateOf(r: Report): number {
  return hashString(`field:${r.id}`) % FIELD_REPORTS.length;
}

/** What the team reports. Deterministic for a report, so every tab shows the same text. */
export function fieldReport(city: City, r: Report, v: Verification): FieldReport {
  const i = templateOf(r);
  const t = FIELD_REPORTS[i];
  const rnd = mulberry32(hashString(`${r.id}:${v.id}`));
  const n = (a: number, b: number) => Math.round(a + rnd() * (b - a));
  const land = city.landcover.find((l) => l.id === `land-${Math.floor(r.location[0] / 500)}-${Math.floor(r.location[1] / 500)}`);
  const where = land ? AREA[land.use] ?? "" : "";
  const type: HazardType = r.incidentType === "other" ? "fire" : r.incidentType;
  const injured = t.verdict === "confirmed" ? Math.max(r.estimatedInjured, n(t.injured[0], t.injured[1])) : 0;

  const mins = fmt(Math.max(1, Math.round(v.route.estimatedSeconds / 60)));
  const lines = [
    v.method === "drone"
      ? `وصل ${verifierName(v)} فوق الموقع${where ? ` في ${where}` : ""} بعد نحو ${mins} دقيقة، وصوّر المكان من الجو${r.incidentType === "fire" ? " بكاميرا حرارية" : ""}. الفريق لم يغادر المركز.`
      : `وصل ${v.teamName} إلى الموقع${where ? ` في ${where}` : ""} بعد نحو ${mins} دقيقة.`,
    t.seen[r.incidentType](n),
  ];
  if (t.verdict === "confirmed") {
    lines.push(injured ? `المصابون الظاهرون: ${fmt(injured)}.` : "لا مصابين ظاهرين حتى الآن.");
    const near = facilitiesInArea(city, r.location);
    if (near.length) {
      lines.push(`في منطقة البلاغ ${near.map(({ f, d }) => `${f.name} (${fmt(Math.round(d / 10) * 10)} م)`).join("، ")}: ${near.length > 1 ? "تُغلق" : "يُغلق"} عند قبول البلاغ ولا ${near.length > 1 ? "تُقترح" : "يُقترح"} للإيواء أو العلاج.`);
    }
  } else if (v.method === "drone") {
    lines.push("مسح الدرون محيط الموقع ضمن ٣٠٠ م، ولم تظهر في الصور أي علامة لما ورد في البلاغ.");
  } else {
    lines.push("سأل الفريق سكانًا في المكان، ولم يؤكد أحد ما ورد في البلاغ.");
  }
  return {
    template: i, verdict: t.verdict, title: t.title, lines, observedInjured: injured, suggestedType: type,
    recommendation: t.rec.replace("إنشاء حادثة", `إنشاء حادثة ${HAZARD[type].label}`),
  };
}
