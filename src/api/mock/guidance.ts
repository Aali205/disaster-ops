// UI stand-in for citizen guidance: a way out of the reported area, the nearest open shelter
// and the nearest hospital. It follows the same wording rules as the assessment: a road that
// is not flagged is "not flagged", never "safe".
//
// Two bases:
//   preliminary — the report is not yet confirmed or has no finished run. Roads near the reported
//                 point are flagged with a conservative buffer (radius depends on the hazard type).
//   model       — the linked incident has a finished run. Roads are flagged by assess() over the
//                 first hour of the simulation, so the guidance does not depend on the ops clock.
//
// Routing is on foot over the road graph (one-way restrictions do not apply to walkers).
// Unlike unit routing, an evacuee may already stand inside the flagged area, so flagged roads
// are not removed: they cost more (excluded ×5, review ×1.5) and the route says how many metres
// of it are still inside. No route → "unreachable" with a reason, never a straight line.

import type { City, HazardType, Road, RoadNode, XY } from "../../data/city";
import type { Classification, Guidance, GuidanceDestination, SimulationRun } from "../contracts";
import { assess } from "./assessment";
import { facilityStatusLabel } from "../../ui/theme";

const WALK_KPH = 5;
const MODEL_WINDOW_SECONDS = 3600;
// A metre on a flagged road counts as this many metres elsewhere. Kept moderate: roads are flagged
// as a whole (junction to junction, ~500 m), so a heavy weight sends people on long detours.
const EXCLUDED_COST = 5;
const REVIEW_COST = 1.5;

/** Preliminary buffers in metres: [excluded, review]. Display assumptions, not hazard ranges. */
const BUFFER: Record<HazardType | "other", [number, number]> = {
  fire: [300, 600],
  chemical: [500, 1000],
  flood: [300, 600],
  earthquake: [0, 300],
  other: [200, 400],
};

const ADVICE: Record<HazardType | "other", string[]> = {
  fire: ["ابتعد عكس اتجاه الدخان، ولا تعد لأخذ أغراضك.", "إن كان الدخان كثيفًا فانخفض قرب الأرض وغطِّ أنفك وفمك."],
  chemical: ["ابتعد بزاوية عرضية لاتجاه الريح، لا مع الريح.", "إن لم تستطع المغادرة فادخل مبنى وأغلق النوافذ والتهوية."],
  flood: ["اتجه إلى أرض أعلى.", "لا تعبر ماءً جاريًا مشيًا أو بسيارة، ولو بدا ضحلًا."],
  earthquake: ["ابتعد عن المباني والجدران وأعمدة الكهرباء.", "توقع هزات لاحقة، ولا تدخل مبنى متضررًا."],
  other: ["ابتعد عن الموقع واتبع تعليمات الفرق في المكان."],
};

function distToPath(p: XY, path: XY[]): number {
  let best = Infinity;
  for (let k = 0; k + 1 < path.length; k++) {
    const [x1, y1] = path[k], [x2, y2] = path[k + 1];
    const dx = x2 - x1, dy = y2 - y1, L = dx * dx + dy * dy;
    const t = L ? Math.max(0, Math.min(1, ((p[0] - x1) * dx + (p[1] - y1) * dy) / L)) : 0;
    best = Math.min(best, Math.hypot(p[0] - (x1 + t * dx), p[1] - (y1 + t * dy)));
  }
  return best;
}

function nearestNode(city: City, p: XY): RoadNode {
  let best = city.nodes[0], d = Infinity;
  for (const n of city.nodes) { const k = Math.hypot(n.x - p[0], n.y - p[1]); if (k < d) { d = k; best = n; } }
  return best;
}

interface Edge { to: string; road: Road; reverse: boolean }

function walkTree(city: City, start: string, excluded: Set<string>, review: Set<string>) {
  const adj = new Map<string, Edge[]>();
  const add = (a: string, e: Edge) => { if (!adj.has(a)) adj.set(a, []); adj.get(a)!.push(e); };
  for (const r of city.roads) { add(r.from, { to: r.to, road: r, reverse: false }); add(r.to, { to: r.from, road: r, reverse: true }); }
  const cost = new Map<string, number>([[start, 0]]);
  const prev = new Map<string, { node: string; edge: Edge }>();
  const done = new Set<string>();
  for (;;) {
    let u: string | null = null, cu = Infinity;
    for (const [n, c] of cost) if (!done.has(n) && c < cu) { cu = c; u = n; }
    if (u === null) break;
    done.add(u);
    for (const e of adj.get(u) || []) {
      const k = excluded.has(e.road.id) ? EXCLUDED_COST : review.has(e.road.id) ? REVIEW_COST : 1;
      const nc = cu + e.road.length * k;
      if (nc < (cost.get(e.to) ?? Infinity)) { cost.set(e.to, nc); prev.set(e.to, { node: u, edge: e }); }
    }
  }
  return { cost, prev };
}

export function guide(
  city: City,
  origin: XY,
  hazard: HazardType | "other",
  /** Roads closed by the scenario or by operators during the guidance window. */
  closedRoadIds: string[],
  linked?: { run: SimulationRun; incidentId: string },
): Guidance {
  const notes: string[] = [];
  let excludedRoadIds: string[], reviewRoadIds: string[];
  let zone: Guidance["zone"];
  const facilityClass = new Map<string, { cls: Classification; reasons: string[]; remaining: number }>();

  if (linked && linked.run.status === "finished") {
    const run = linked.run;
    const horizon = Math.min(MODEL_WINDOW_SECONDS, run.frames[run.frames.length - 1]?.validUntilSeconds ?? 0);
    const a = assess(city, run, 0, horizon, closedRoadIds, {});
    excludedRoadIds = a.excludedRoadIds;
    reviewRoadIds = a.reviewRoadIds;
    for (const f of a.facilities) facilityClass.set(f.facilityId, { cls: f.classification, reasons: f.reasons.filter((r) => !r.includes("ليس تأكيدًا")), remaining: f.remainingCapacity });
    notes.push("الطرق المعلَّمة مأخوذة من محاكاة الحادثة لأول ساعة من بدء الخطر. النموذج تدريبي وغير معاير.");
  } else {
    const [ex, rv] = BUFFER[hazard];
    zone = { center: origin, excludedRadius: ex, reviewRadius: rv };
    excludedRoadIds = []; reviewRoadIds = [];
    const closed = new Set(closedRoadIds);
    for (const r of city.roads) {
      if (closed.has(r.id)) { excludedRoadIds.push(r.id); continue; }
      const d = distToPath(origin, r.path);
      if (d <= ex) excludedRoadIds.push(r.id); else if (d <= rv) reviewRoadIds.push(r.id);
    }
    for (const f of city.facilities) {
      const d = Math.hypot(f.x - origin[0], f.y - origin[1]);
      const cls: Classification = d <= ex ? "excluded" : d <= rv ? "review" : "not_flagged";
      const reasons = cls === "excluded" ? ["داخل المنطقة المحيطة بموقع البلاغ"] : cls === "review" ? ["قريب من موقع البلاغ"] : [];
      if (hazard === "chemical" && f.kind === "shelter" && !f.capabilities.chemicalProtectionCertified) reasons.push("لا حماية كيميائية معتمدة لهذا الملجأ");
      facilityClass.set(f.id, { cls, reasons, remaining: Math.max(0, f.capacity - f.occupancy) });
    }
    notes.push(`تقدير أولي: افترضنا منطقة بنصف قطر ${ex ? `${ex} م` : "—"} حول موقع البلاغ، ومنطقة حذر حتى ${rv} م. يتحدث الإرشاد تلقائيًا بعد أن تشغّل غرفة العمليات محاكاة للحادثة.`);
  }

  const ex = new Set(excludedRoadIds), rv = new Set(reviewRoadIds);
  const start = nearestNode(city, origin);
  const { cost, prev } = walkTree(city, start.id, ex, rv);

  const toDest = (kind: "hospital" | "shelter"): GuidanceDestination | null => {
    const order = { not_flagged: 0, review: 1, excluded: 2 } as const;
    const candidates = city.facilities
      .filter((f) => f.kind === kind)
      .map((f) => {
        const fc = facilityClass.get(f.id) ?? { cls: "not_flagged" as Classification, reasons: [], remaining: Math.max(0, f.capacity - f.occupancy) };
        let cls = fc.cls;
        const reasons = [...fc.reasons];
        if (f.status !== "open") { cls = "excluded"; reasons.push(`حالة المرفق: ${facilityStatusLabel(f.status)}`); }
        if (fc.remaining === 0) { cls = "excluded"; reasons.push("لا سعة متبقية"); }
        return { f, cls, reasons, remaining: fc.remaining, c: cost.get(f.entrance) ?? Infinity };
      })
      .filter((x) => x.cls !== "excluded");
    if (!candidates.length) return null;
    // a facility that is not flagged wins over a closer one that needs review
    candidates.sort((a, b) => order[a.cls] - order[b.cls] || a.c - b.c);
    const best = candidates[0];
    const base = {
      facilityId: best.f.id, name: best.f.name, kind, remainingCapacity: best.remaining,
      classification: best.cls, notes: [...new Set(best.reasons)],
    };
    if (!Number.isFinite(best.c)) {
      return { ...base, status: "unreachable", reason: "لا يوجد طريق على شبكة الطرق إلى هذا المرفق", path: [], lengthMeters: 0, walkMinutes: 0, flaggedMeters: 0 };
    }
    const segs: XY[][] = [];
    let length = 0, flagged = 0;
    for (let n = best.f.entrance; n !== start.id;) {
      const p = prev.get(n)!;
      segs.unshift(p.edge.reverse ? [...p.edge.road.path].reverse() : p.edge.road.path);
      length += p.edge.road.length;
      if (ex.has(p.edge.road.id) || rv.has(p.edge.road.id)) flagged += p.edge.road.length;
      n = p.node;
    }
    const path: XY[] = [];
    segs.forEach((s, k) => path.push(...(k ? s.slice(1) : s)));
    if (!path.length) path.push([start.x, start.y]);
    path.push([best.f.x, best.f.y]); // the facility's own access path from its entrance junction
    length += best.f.accessDistance;
    return { ...base, status: "reachable", path, lengthMeters: length, walkMinutes: Math.max(1, Math.round((length / 1000 / WALK_KPH) * 60)), flaggedMeters: flagged };
  };

  return {
    basis: linked && linked.run.status === "finished" ? "model" : "preliminary",
    runId: linked?.run.runId, incidentId: linked?.incidentId,
    origin, startNode: [start.x, start.y], zone,
    excludedRoadIds, reviewRoadIds,
    shelter: toDest("shelter"), hospital: toDest("hospital"),
    advice: ADVICE[hazard],
    notes: [...notes, "الطرق غير المعلَّمة لم يُرصد فيها خطر ضمن هذا التقدير، وهذا لا يعني أنها آمنة."],
  };
}
