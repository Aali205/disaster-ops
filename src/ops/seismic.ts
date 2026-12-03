// Seismometer of the operations room.
//
// An earthquake is not checked by a verification team: it shakes the whole city at once, and
// the disaster centre has its own instrument for it. When a citizen reports an earthquake, the
// operations room gets a window with the seismometer's readings and decides: accept or reject.
// Accepting opens one city-wide earthquake incident (later reports join it on their own), sends
// the earthquake alert to every user of the citizen app at once, and starts the damage calculation.
// A strong reading (EMS-98 intensity STRONG_INTENSITY or more) recommends accepting; a weak one
// (a lorry, building works, a very distant quake) recommends rejecting. The decision is the room's.
//
// Frontend simulation: the reading is fixed per report (most are strong, about one in five weak).
// A real seismometer feed would replace seismicReading(); nothing else changes.

import { hashString } from "../api/mock/engines";

export interface SeismicReading {
  /** EMS-98 intensity at the station, 1-12. */
  intensity: number;
  /** Peak ground acceleration, in g. */
  pga: number;
  strong: boolean;
  /** Wall clock ISO, when it was read. */
  at: string;
}

/** Intensity from which the seismometer recommends accepting a report. */
export const STRONG_INTENSITY = 5;

/** Typical peak ground acceleration for an EMS-98 intensity (rounded, for display). */
const PGA: Record<number, number> = { 2: 0.002, 3: 0.005, 4: 0.015, 5: 0.04, 6: 0.09, 7: 0.18, 8: 0.34 };

export const ROMAN = ["", "I", "II", "III", "IV", "V", "VI", "VII", "VIII", "IX", "X", "XI", "XII"];

export const INTENSITY_LABEL: Record<number, string> = {
  2: "بالكاد محسوسة", 3: "ضعيفة", 4: "محسوسة بوضوح", 5: "قوية", 6: "قوية جدًا، أضرار خفيفة", 7: "مُتلفة", 8: "مُتلفة بشدة",
};

/** What the seismometer reads when a report comes in. Fixed per report, so every tab agrees. */
export function seismicReading(reportId: string, at = new Date().toISOString()): SeismicReading {
  const h = hashString(`seismo:${reportId}`);
  const intensity = h % 5 === 0 ? 2 + (h >> 3) % 2 : 6 + (h >> 3) % 3; // 1 in 5 weak (II-III), else VI-VIII
  return { intensity, pga: PGA[intensity], strong: intensity >= STRONG_INTENSITY, at };
}

/** The alert every citizen gets for an earthquake. Order matters: during shaking, then after. */
export const QUAKE_ALERT = {
  title: "تنبيه زلزال لكل سكان المدينة",
  lines: [
    "إذا كان الاهتزاز مستمرًا: انخفض على الأرض، واحتمِ تحت طاولة متينة، وتمسّك حتى يتوقف. لا تركض إلى الخارج أثناء الاهتزاز.",
    "بعد توقف الاهتزاز: اخرج من البيت بهدوء من الدرج، ولا تستخدم المصعد.",
    "قف في مكان مكشوف وآمن: ساحة أو شارع عريض، بعيدًا عن المباني والجدران والزجاج وأعمدة الكهرباء والأشجار، ولا تقف تحت أي سقف أو شرفة.",
    "توقّع هزات ارتدادية، ولا تعد إلى البيت قبل أن تعلن غرفة العمليات أن العودة آمنة.",
  ],
};
