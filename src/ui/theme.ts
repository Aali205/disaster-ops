// Colour and label tokens shared by the canvas map and the React panels.
// Palette: a cool survey-sheet ground; hazards use strong signal colours on top of it.
// The teal accent is taken from Haidar's own design documents (#125D66).

import type { HazardType, Specialty, FacilityKind } from "../data/city";
import type { Classification, DamageClass, IncidentStatus, ReportStatus, TaskStatus } from "../api/contracts";

export const C = {
  paper: "#E7EBE4",
  panel: "#F6F7F3",
  ink: "#18262E",
  ink2: "#56656C",
  rule: "#C9D0C7",
  teal: "#125D66",
  tealSoft: "#D3E4E3",
  contour: "#93A08A",
  water: "#2F6FB5",
  road: "#FBFCF9",
  roadCase: "#A3ACA6",
  building: "#C4CABF",
  buildingEdge: "#A9B0A6",
  fire: "#E2481C",
  ember: "#5A2B22",
  flood: "#2F6FB5",
  tracer: "#8A3FB8",
  quake: "#C7861A",
  review: "#C98A0B",
  excluded: "#B3261E",
  notFlagged: "#5E7A80",
};

export const LAND_TINT: Record<string, string> = {
  residential: "#DEE3DA",
  commercial: "#DBDFE2",
  industrial: "#D9D7DE",
  park: "#D0DCC6",
  woodland: "#C4D3BA",
};

export const HAZARD: Record<HazardType, { label: string; color: string; verb: string }> = {
  fire: { label: "حريق", color: C.fire, verb: "انتشار النار" },
  earthquake: { label: "زلزال", color: C.quake, verb: "تقدير الضرر" },
  flood: { label: "فيضان", color: C.flood, verb: "حركة الماء" },
  chemical: { label: "متتبع كيميائي افتراضي", color: C.tracer, verb: "انتشار المتتبع" },
};

export const SPECIALTY: Record<Specialty, { label: string; short: string; color: string }> = {
  fire_engine: { label: "إطفاء", short: "إط", color: "#C2401A" },
  ambulance: { label: "إسعاف", short: "إس", color: "#2C7A55" },
  rescue: { label: "إنقاذ", short: "إن", color: "#8A6A12" },
  water_rescue: { label: "إنقاذ مائي", short: "م", color: "#2F6FB5" },
  hazmat: { label: "مواد خطرة", short: "خ", color: "#7A3FA8" },
};

/** Which specialties a hazard calls for first. Ambulances are always offered. */
export const SPECIALTY_FOR: Record<HazardType, Specialty[]> = {
  fire: ["fire_engine", "ambulance", "rescue"],
  earthquake: ["rescue", "ambulance", "fire_engine"],
  flood: ["water_rescue", "ambulance", "rescue"],
  chemical: ["hazmat", "ambulance", "fire_engine"],
};

export const FACILITY: Record<FacilityKind, { label: string; unit: string }> = {
  hospital: { label: "مشفى", unit: "سرير" },
  shelter: { label: "ملجأ", unit: "شخص" },
  station: { label: "مركز استجابة", unit: "وحدة" },
};

/** Facility operating status (Madar: open / limited / closed; anything but open is not eligible). */
export const FACILITY_STATUS: Record<string, { label: string; color: string }> = {
  open: { label: "مفتوح", color: "#2F7D4F" },
  limited: { label: "يعمل جزئيًا", color: "#C98A0B" },
  closed: { label: "مغلق", color: "#B3261E" },
};
export const facilityStatusLabel = (s: string) => FACILITY_STATUS[s]?.label ?? s;

export const CLASS: Record<Classification, { label: string; color: string; hint: string }> = {
  not_flagged: { label: "غير معلَّم", color: C.notFlagged, hint: "لم يُرصد تأثر ضمن النافذة، وهذا لا يعني أنه آمن" },
  review: { label: "يحتاج مراجعة", color: C.review, hint: "تأثر قريب أو غير مؤكد" },
  excluded: { label: "مستبعد", color: C.excluded, hint: "متأثر خلال النافذة أو بلا سعة" },
};

export const DAMAGE: Record<DamageClass, { label: string; color: string }> = {
  none: { label: "بلا ضرر ملحوظ", color: "#B9C2B5" },
  light: { label: "ضرر خفيف", color: "#E8C66A" },
  moderate: { label: "ضرر متوسط", color: "#D98A2B" },
  heavy: { label: "ضرر كبير", color: "#A3341C" },
};

export const REPORT_STATUS: Record<ReportStatus, string> = {
  received: "مستلم",
  reviewing: "قيد التحقق",
  confirmed: "مؤكد",
  rejected: "مرفوض",
  merged: "مدمج بحادثة",
};

export const INCIDENT_FLOW: IncidentStatus[] = ["new", "confirmed", "assigned", "in_progress", "contained", "closed"];
export const INCIDENT_STATUS: Record<IncidentStatus, string> = {
  new: "جديدة",
  confirmed: "مؤكدة",
  assigned: "مسندة",
  in_progress: "قيد المعالجة",
  contained: "تحت السيطرة",
  closed: "مغلقة",
};

export const TASK_STATUS: Record<TaskStatus, string> = {
  pending: "بانتظار القبول",
  accepted: "مقبولة",
  en_route: "في الطريق",
  on_site: "في الموقع",
  in_progress: "قيد المعالجة",
  completed: "مكتملة",
  rejected: "مرفوضة",
  cancelled: "ملغاة",
};

const nf = new Intl.NumberFormat("ar-SY");
const nf1 = new Intl.NumberFormat("ar-SY", { maximumFractionDigits: 1 });
const nf2 = new Intl.NumberFormat("ar-SY", { maximumFractionDigits: 2 });
export const fmt = (n: number) => nf.format(Math.round(n));
export const fmt1 = (n: number) => nf1.format(n);
export const fmt2 = (n: number) => nf2.format(n);

/** Simulation elapsed time as ت+دد:ثث (never a wall-clock date). */
export function clock(seconds: number) {
  const m = Math.floor(seconds / 60);
  const s = Math.floor(seconds % 60);
  return `${nf.format(m).padStart(2, "٠")}:${nf.format(s).padStart(2, "٠")}`;
}

export function area(m2: number) {
  return m2 >= 1e6 ? `${fmt2(m2 / 1e6)} كم²` : `${fmt(m2 / 1e4)} هكتار`;
}

export function ago(iso: string) {
  const min = Math.max(0, Math.round((Date.now() - new Date(iso).getTime()) / 60000));
  if (min < 1) return "الآن";
  if (min < 60) return `قبل ${fmt(min)} د`;
  return `قبل ${fmt(Math.round(min / 60))} س`;
}
