// UI stand-in for the backend's road/facility assessment and routing.
// Rules mirror model-contracts.html §8: a finished run and a time window inside its horizon,
// classes not_flagged / review / excluded (not_flagged never means "safe"), a road is excluded
// if it is affected at any time in the whole window, routes avoid excluded and closed roads,
// vehicles at most 30 km/h, and no route returns route=null with a reason — never a straight line.

import type { City, Road, XY } from "../../data/city";
import { cellIndexAt, cellIndexFromId } from "../../data/city";
import type { Assessment, Classification, FacilityAssessment, RouteResult, SimulationRun } from "../contracts";
import { facilityStatusLabel } from "../../ui/theme";

export const VEHICLE_MAX_KPH = 30;

interface CellFlags { excluded: Uint8Array; review: Uint8Array }

/** Which 100 m cells count as affected over [from, to]. Thresholds are display assumptions. */
function flagCells(city: City, run: SimulationRun, from: number, to: number): CellFlags {
  const N = city.grid.cols * city.grid.rows;
  const excluded = new Uint8Array(N);
  const review = new Uint8Array(N);
  const frames = run.frames.filter((f) => f.validUntilSeconds > from && f.elapsedSeconds <= to);
  let peak = 0;
  if (run.hazardType === "chemical") for (const f of run.frames) for (const v of f.values) if (v > peak) peak = v;

  for (const f of frames) {
    for (let i = 0; i < N; i++) {
      const v = f.values[i];
      if (run.hazardType === "fire") {
        if (f.state && f.state[i] !== 0) excluded[i] = 1;
      } else if (run.hazardType === "flood") {
        if (v > 0.3) excluded[i] = 1; else if (v > 0.05) review[i] = 1;
      } else if (run.hazardType === "chemical") {
        if (peak > 0 && v >= 0.2 * peak) excluded[i] = 1; else if (peak > 0 && v >= 0.02 * peak) review[i] = 1;
      }
    }
  }
  if (run.hazardType === "earthquake" && run.buildings) {
    // cells with heavily damaged buildings need review; debris extent is not modelled
    const byId = new Map(city.buildings.map((b) => [b.id, b]));
    for (const d of run.buildings) {
      if (d.damageClass !== "heavy") continue;
      const b = byId.get(d.buildingId);
      if (b) { const i = cellIndexAt(city.grid, b.x, b.y); if (i >= 0) review[i] = 1; }
    }
  }
  // neighbours of excluded cells are at least "review"
  const { cols, rows } = city.grid;
  for (let i = 0; i < N; i++) {
    if (!excluded[i]) continue;
    const c = i % cols, r = Math.floor(i / cols);
    for (let dr = -1; dr <= 1; dr++) for (let dc = -1; dc <= 1; dc++) {
      const nc = c + dc, nr = r + dr;
      if (nc >= 0 && nr >= 0 && nc < cols && nr < rows) review[nr * cols + nc] = 1;
    }
  }
  return { excluded, review };
}

function roadCells(city: City, road: Road): number[] {
  const out = new Set<number>();
  for (let k = 0; k + 1 < road.path.length; k++) {
    const [x1, y1] = road.path[k], [x2, y2] = road.path[k + 1];
    const steps = Math.max(1, Math.ceil(Math.hypot(x2 - x1, y2 - y1) / 25));
    for (let s = 0; s <= steps; s++) {
      const i = cellIndexAt(city.grid, x1 + ((x2 - x1) * s) / steps, y1 + ((y2 - y1) * s) / steps);
      if (i >= 0) out.add(i);
    }
  }
  return [...out];
}

const roadCellCache = new WeakMap<Road, number[]>();
const cellsOf = (city: City, r: Road) => {
  let c = roadCellCache.get(r);
  if (!c) { c = roadCells(city, r); roadCellCache.set(r, c); }
  return c;
};

export function assess(
  city: City, run: SimulationRun, from: number, to: number, closedRoadIds: string[],
  occupancy: Record<string, number>,
): Assessment {
  const flags = flagCells(city, run, from, to);
  const closed = new Set(closedRoadIds);
  const excludedRoadIds: string[] = [];
  const reviewRoadIds: string[] = [];
  for (const r of city.roads) {
    if (closed.has(r.id)) { excludedRoadIds.push(r.id); continue; }
    const cells = cellsOf(city, r);
    if (cells.some((i) => flags.excluded[i])) excludedRoadIds.push(r.id);
    else if (cells.some((i) => flags.review[i])) reviewRoadIds.push(r.id);
  }

  const damageById = new Map((run.buildings || []).map((d) => [d.buildingId, d]));
  const facilities: FacilityAssessment[] = city.facilities.map((f) => {
    const reasons: string[] = [];
    let cls: Classification = "not_flagged";
    const bump = (c: Classification) => {
      const order = { not_flagged: 0, review: 1, excluded: 2 } as const;
      if (order[c] > order[cls]) cls = c;
    };
    const i = cellIndexFromId(city.grid, f.cell);
    if (flags.excluded[i]) { bump("excluded"); reasons.push("موقع المرفق داخل خلية متأثرة خلال النافذة"); }
    else if (flags.review[i]) { bump("review"); reasons.push("خلية مجاورة متأثرة أو قيمة دون عتبة الاستبعاد"); }

    if (run.hazardType === "earthquake") {
      const near = city.buildings.filter((b) => Math.hypot(b.x - f.x, b.y - f.y) < 150);
      if (near.some((b) => damageById.get(b.id)?.damageClass === "heavy")) { bump("review"); reasons.push("مبانٍ بضرر كبير ضمن ١٥٠م"); }
      if (f.vuln === "high") { bump("review"); reasons.push("هشاشة المرفق الزلزالية مرتفعة"); }
    }
    if (run.hazardType === "chemical" && f.kind === "shelter") {
      reasons.push("لا حماية كيميائية معتمدة لأي ملجأ");
    }
    const used = occupancy[f.id] ?? f.occupancy;
    const remaining = Math.max(0, f.capacity - used);
    if (f.kind !== "station" && remaining === 0) { bump("excluded"); reasons.push("لا سعة متبقية"); }
    if (f.status !== "open") { bump("excluded"); reasons.push(`حالة المرفق: ${facilityStatusLabel(f.status)}`); }

    const entranceRoads = city.roads.filter((r) => r.from === f.entrance || r.to === f.entrance);
    if (entranceRoads.length && entranceRoads.every((r) => excludedRoadIds.includes(r.id))) {
      bump("excluded"); reasons.push("كل الطرق المؤدية إلى مدخل المرفق مستبعدة");
    }
    if (!reasons.length) reasons.push("لم يُرصد تأثر ضمن النافذة — هذا ليس تأكيدًا للسلامة");
    return { facilityId: f.id, classification: cls, reasons, remainingCapacity: remaining };
  });

  return {
    runId: run.runId, fromSeconds: from, toSeconds: to, facilities, excludedRoadIds, reviewRoadIds,
    notes: [
      "عتبات العرض تدريبية وغير معايرة، وليست عتبات سمية أو هندسية.",
      "الطريق المستبعد يبقى مستبعدًا طوال النافذة؛ لا نستغل فتحًا مؤقتًا.",
    ],
  };
}

// ---------- routing on the road graph ----------

export function route(
  city: City, fromNode: string, to: XY, excludedRoadIds: string[], atSeconds: number, windowSeconds: number,
): RouteResult {
  const base: Omit<RouteResult, "status" | "path" | "roadIds" | "lengthMeters" | "estimatedSeconds"> = {
    travelMode: "vehicle", evaluatedAtSeconds: atSeconds, windowSeconds,
  };
  const excluded = new Set(excludedRoadIds);
  const nodeById = new Map(city.nodes.map((n) => [n.id, n]));
  // destination: closest junction to the target point
  let target = city.nodes[0], best = Infinity;
  for (const n of city.nodes) { const d = Math.hypot(n.x - to[0], n.y - to[1]); if (d < best) { best = d; target = n; } }

  const adj = new Map<string, Array<{ node: string; road: Road; reverse: boolean }>>();
  for (const r of city.roads) {
    if (excluded.has(r.id)) continue;
    if (!adj.has(r.from)) adj.set(r.from, []);
    if (!adj.has(r.to)) adj.set(r.to, []);
    adj.get(r.from)!.push({ node: r.to, road: r, reverse: false });
    if (!r.oneWay) adj.get(r.to)!.push({ node: r.from, road: r, reverse: true });
  }
  const dist = new Map<string, number>([[fromNode, 0]]);
  const prev = new Map<string, { node: string; road: Road; reverse: boolean }>();
  const done = new Set<string>();
  while (true) {
    let u: string | null = null, du = Infinity;
    for (const [n, d] of dist) if (!done.has(n) && d < du) { du = d; u = n; }
    if (u === null) break;
    if (u === target.id) break;
    done.add(u);
    for (const e of adj.get(u) || []) {
      const kph = Math.min(e.road.speed, VEHICLE_MAX_KPH);
      const nd = du + e.road.length / (kph / 3.6);
      if (nd < (dist.get(e.node) ?? Infinity)) { dist.set(e.node, nd); prev.set(e.node, { node: u, road: e.road, reverse: e.reverse }); }
    }
  }
  if (!dist.has(target.id)) {
    const startBlocked = !(adj.get(fromNode) || []).length;
    return {
      ...base, status: "unreachable", path: [], roadIds: [], lengthMeters: 0, estimatedSeconds: 0,
      reason: startBlocked ? "كل الطرق الخارجة من موقع الوحدة مستبعدة أو مغلقة" : "لا يوجد مسار يتجنب الطرق المستبعدة والمغلقة خلال النافذة",
    };
  }
  const roadIds: string[] = [];
  const segs: XY[][] = [];
  let length = 0;
  for (let n = target.id; n !== fromNode;) {
    const p = prev.get(n)!;
    roadIds.unshift(p.road.id);
    segs.unshift(p.reverse ? [...p.road.path].reverse() : p.road.path);
    length += p.road.length;
    n = p.node;
  }
  const path: XY[] = [];
  segs.forEach((s, k) => path.push(...(k ? s.slice(1) : s)));
  if (!path.length) { const n = nodeById.get(fromNode)!; path.push([n.x, n.y]); }
  return {
    ...base, status: "reachable", path, roadIds, lengthMeters: length, estimatedSeconds: dist.get(target.id)!,
  };
}

/** Position along a polyline after travelling `metres`. */
export function pointAlong(path: XY[], metres: number): { p: XY; heading: number; done: boolean } {
  if (path.length < 2) return { p: path[0] ?? [0, 0], heading: 0, done: true };
  let left = Math.max(0, metres);
  for (let k = 0; k + 1 < path.length; k++) {
    const [x1, y1] = path[k], [x2, y2] = path[k + 1];
    const seg = Math.hypot(x2 - x1, y2 - y1);
    if (left <= seg) {
      const t = seg ? left / seg : 0;
      return { p: [x1 + (x2 - x1) * t, y1 + (y2 - y1) * t], heading: Math.atan2(y2 - y1, x2 - x1), done: false };
    }
    left -= seg;
  }
  const a = path[path.length - 2], b = path[path.length - 1];
  return { p: b, heading: Math.atan2(b[1] - a[1], b[0] - a[0]), done: true };
}
