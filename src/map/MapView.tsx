// Canvas map of the synthetic city, drawn in its own local metres (no real-world basemap —
// the package forbids drawing the fictional roads over a real map of Damascus).
//
// Three canvases:
//   base   — terrain, land use, buildings, river, roads; redrawn only when the view changes
//   live   — hazard cells, assessment, routes, facilities, units, reports; every frame
//   wind   — fading streaks along the scenario wind (adapted from the smoke-rake streaklines in
//            Ali's library: daily-originals/2026-10-07_2151_scroll-wind-tunnel-headline)

import { useEffect, useRef } from "react";
import type { City, XY } from "../data/city";
import { useStore, activeRun, closuresIn, elapsedNow, taskProgress, isActiveTask } from "../store/store";
import { phaseOf } from "../ops/verification";
import { activeIncident, currentAssessment, scenarioOf } from "../store/derived";
import { pointAlong } from "../api/mock/assessment";
import { windVector } from "../api/mock/engines";
import { C, CLASS, DAMAGE, FACILITY_STATUS, HAZARD, LAND_TINT, SPECIALTY } from "../ui/theme";
import { contours, hillshade, type ContourSet } from "./terrain";
import type { Guidance, SimulationRun } from "../api/contracts";

interface Props {
  city: City;
  mode: "ops" | "pick" | "guide";
  picked?: XY | null;
  onPick?: (p: XY) => void;
  /** guide mode: the citizen's way out, drawn over the city. */
  guide?: Guidance | null;
  /** guide mode: which destination's route is emphasised. */
  focus?: "shelter" | "hospital";
}

interface Cam { scale: number; ox: number; oy: number; w: number; h: number; dpr: number }

const reduceMotion = () => matchMedia("(prefers-reduced-motion: reduce)").matches;

export function MapView({ city, mode, picked, onPick, guide, focus = "shelter" }: Props) {
  const wrap = useRef<HTMLDivElement>(null);
  const baseCv = useRef<HTMLCanvasElement>(null);
  const liveCv = useRef<HTMLCanvasElement>(null);
  const windCv = useRef<HTMLCanvasElement>(null);
  const cam = useRef<Cam>({ scale: 0.1, ox: 0, oy: 0, w: 1, h: 1, dpr: 1 });
  const pickedRef = useRef<XY | null | undefined>(picked);
  pickedRef.current = picked;
  const onPickRef = useRef(onPick);
  onPickRef.current = onPick;
  const guideRef = useRef(guide);
  guideRef.current = guide;
  const focusRef = useRef(focus);
  focusRef.current = focus;
  // facility status and capacity change while the map stays open; geometry does not
  const cityRef = useRef(city);
  cityRef.current = city;

  useEffect(() => {
    const el = wrap.current!, base = baseCv.current!, live = liveCv.current!, wind = windCv.current!;
    const W = city.meta.width, H = city.meta.height;
    const toS = (x: number, y: number): [number, number] => [cam.current.ox + x * cam.current.scale, cam.current.oy - y * cam.current.scale];
    const toW = (sx: number, sy: number): XY => [(sx - cam.current.ox) / cam.current.scale, (cam.current.oy - sy) / cam.current.scale];

    const shade = hillshade(city.grid);
    const lines: ContourSet[] = contours(city.grid, 2, 10);
    const hazardCv = document.createElement("canvas");
    hazardCv.width = city.grid.cols; hazardCv.height = city.grid.rows;
    const hctx = hazardCv.getContext("2d")!;
    const himg = hctx.createImageData(city.grid.cols, city.grid.rows);

    let baseKey = "";
    let hazardKey = "";
    let raf = 0;
    let fitted = false;
    let guideFitKey = "";

    /** guide mode: frame the reported point and both destinations. */
    function fitGuide(g: Guidance) {
      const c = cam.current;
      const pts: XY[] = [g.origin, ...(g.shelter?.path ?? []), ...(g.hospital?.path ?? [])];
      const xs = pts.map((p) => p[0]), ys = pts.map((p) => p[1]);
      const minX = Math.min(...xs) - 250, maxX = Math.max(...xs) + 250, minY = Math.min(...ys) - 250, maxY = Math.max(...ys) + 250;
      c.scale = Math.min(c.w / (maxX - minX), c.h / (maxY - minY), 0.6);
      c.ox = c.w / 2 - ((minX + maxX) / 2) * c.scale;
      c.oy = c.h / 2 + ((minY + maxY) / 2) * c.scale;
    }

    function fit() {
      const c = cam.current;
      const pad = mode === "pick" ? 0.02 : 0.06;
      c.scale = Math.min(c.w, c.h) / (Math.max(W, H) * (1 + pad * 2));
      c.ox = (c.w - W * c.scale) / 2;
      c.oy = (c.h + H * c.scale) / 2;
    }

    function resize() {
      const r = el.getBoundingClientRect();
      const c = cam.current;
      const dpr = Math.min(2, window.devicePixelRatio || 1);
      const prevW = c.w, prevH = c.h;
      c.w = Math.max(1, r.width); c.h = Math.max(1, r.height); c.dpr = dpr;
      for (const cv of [base, live, wind]) {
        cv.width = Math.round(c.w * dpr); cv.height = Math.round(c.h * dpr);
        cv.style.width = `${c.w}px`; cv.style.height = `${c.h}px`;
      }
      if (!fitted) { fit(); fitted = true; } else { c.ox += (c.w - prevW) / 2; c.oy += (c.h - prevH) / 2; }
      baseKey = "";
    }

    // ---------- base layer ----------
    function drawBase(run: SimulationRun | undefined, layers: ReturnType<typeof useStore.getState>["layers"]) {
      const ctx = base.getContext("2d")!;
      const c = cam.current;
      ctx.setTransform(c.dpr, 0, 0, c.dpr, 0, 0);
      ctx.fillStyle = "#DCE1D9";
      ctx.fillRect(0, 0, c.w, c.h);
      const [x0, y0] = toS(0, H);
      const size = W * c.scale;

      // land use
      for (const lc of city.landcover) {
        ctx.beginPath();
        lc.ring.forEach(([x, y], i) => { const [sx, sy] = toS(x, y); if (i) ctx.lineTo(sx, sy); else ctx.moveTo(sx, sy); });
        ctx.fillStyle = LAND_TINT[lc.use] ?? C.paper;
        ctx.fill();
      }
      if (layers.terrain) {
        ctx.imageSmoothingEnabled = true;
        ctx.globalAlpha = 0.55;
        ctx.drawImage(shade, x0, y0, size, size);
        ctx.globalAlpha = 1;
        for (const set of lines) {
          ctx.beginPath();
          for (let i = 0; i < set.segs.length; i += 4) {
            const [a, b] = toS(set.segs[i], set.segs[i + 1]);
            const [d, e] = toS(set.segs[i + 2], set.segs[i + 3]);
            ctx.moveTo(a, b); ctx.lineTo(d, e);
          }
          ctx.strokeStyle = C.contour;
          ctx.globalAlpha = set.major ? 0.85 : 0.45;
          ctx.lineWidth = set.major ? 1.1 : 0.6;
          ctx.stroke();
        }
        ctx.globalAlpha = 1;
      }

      // river
      for (const wc of city.watercourses) {
        ctx.beginPath();
        wc.path.forEach(([x, y], i) => { const [sx, sy] = toS(x, y); if (i) ctx.lineTo(sx, sy); else ctx.moveTo(sx, sy); });
        ctx.strokeStyle = C.water;
        ctx.globalAlpha = 0.75;
        ctx.lineWidth = Math.max(2, wc.width * c.scale);
        ctx.lineCap = "round"; ctx.lineJoin = "round";
        ctx.stroke();
        ctx.globalAlpha = 1;
      }

      // buildings (coloured by damage class when an earthquake run is active)
      if (layers.buildings) {
        const damage = run?.hazardType === "earthquake" && run.buildings && layers.hazard
          ? new Map(run.buildings.map((d) => [d.buildingId, d.damageClass])) : null;
        const groups = new Map<string, Path2D>();
        for (const b of city.buildings) {
          const key = damage ? damage.get(b.id) ?? "none" : "plain";
          let p = groups.get(key);
          if (!p) { p = new Path2D(); groups.set(key, p); }
          b.ring.forEach(([x, y], i) => { const [sx, sy] = toS(x, y); if (i) p!.lineTo(sx, sy); else p!.moveTo(sx, sy); });
          p.closePath();
        }
        for (const [key, p] of groups) {
          ctx.fillStyle = key === "plain" ? C.building : DAMAGE[key as keyof typeof DAMAGE].color;
          ctx.fill(p);
          if (c.scale > 0.25) { ctx.strokeStyle = C.buildingEdge; ctx.lineWidth = 0.6; ctx.stroke(p); }
        }
      }

      // roads: casing then fill, true width when zoomed in
      for (const pass of [0, 1]) {
        for (const r of city.roads) {
          ctx.beginPath();
          r.path.forEach(([x, y], i) => { const [sx, sy] = toS(x, y); if (i) ctx.lineTo(sx, sy); else ctx.moveTo(sx, sy); });
          const w = Math.max(r.cls === "primary" ? 2.2 : 1.3, r.width * c.scale);
          ctx.lineWidth = pass ? w : w + 1.6;
          ctx.strokeStyle = pass ? C.road : C.roadCase;
          ctx.lineCap = "round";
          ctx.stroke();
        }
      }

      // study boundary
      ctx.strokeStyle = C.ink;
      ctx.lineWidth = 1.2;
      ctx.setLineDash([6, 4]);
      ctx.strokeRect(x0, y0, size, size);
      ctx.setLineDash([]);
    }

    // ---------- hazard image ----------
    function paintHazard(run: SimulationRun, fi: number) {
      const f = run.frames[Math.min(fi, run.frames.length - 1)];
      const { cols, rows } = city.grid;
      const d = himg.data;
      d.fill(0);
      let peak = 0;
      if (run.hazardType === "chemical") for (const fr of run.frames) for (const v of fr.values) if (v > peak) peak = v;
      const hex = (s: string) => [parseInt(s.slice(1, 3), 16), parseInt(s.slice(3, 5), 16), parseInt(s.slice(5, 7), 16)];
      const fire = hex(C.fire), ember = hex(C.ember), water = hex(C.flood), tracer = hex(C.tracer), quake = hex(C.quake);
      for (let i = 0; i < cols * rows; i++) {
        const c = i % cols, r = Math.floor(i / cols);
        const k = ((rows - 1 - r) * cols + c) * 4;
        const v = f.values[i];
        let rgb: number[] | null = null, a = 0;
        if (run.hazardType === "fire" && f.state) {
          if (f.state[i] === 1) { rgb = fire; a = 225; } else if (f.state[i] === 2) { rgb = ember; a = 95; }
        } else if (run.hazardType === "flood") {
          if (v > 0.02) { rgb = water; a = Math.min(225, 50 + 175 * Math.sqrt(v / 2)); }
        } else if (run.hazardType === "chemical") {
          const rel = peak > 0 ? v / peak : 0;
          if (rel > 1e-3) { rgb = tracer; a = Math.min(220, ((Math.log10(rel) + 3) / 3) * 220); }
        } else if (run.hazardType === "earthquake") {
          if (Number.isFinite(v)) { rgb = quake; a = Math.max(0, Math.min(90, (v - 6.5) * 60)); }
        }
        if (rgb) { d[k] = rgb[0]; d[k + 1] = rgb[1]; d[k + 2] = rgb[2]; d[k + 3] = a; }
      }
      hctx.putImageData(himg, 0, 0);
    }

    // ---------- symbols ----------
    function facilitySymbol(ctx: CanvasRenderingContext2D, kind: string, x: number, y: number, ring?: string) {
      const s = 7;
      if (ring) { ctx.beginPath(); ctx.arc(x, y, s + 5, 0, Math.PI * 2); ctx.strokeStyle = ring; ctx.lineWidth = 3; ctx.stroke(); }
      ctx.fillStyle = C.panel; ctx.strokeStyle = C.ink; ctx.lineWidth = 1.4;
      if (kind === "hospital") {
        ctx.beginPath(); ctx.rect(x - s, y - s, s * 2, s * 2); ctx.fill(); ctx.stroke();
        ctx.fillStyle = C.excluded; ctx.fillRect(x - 1.6, y - 4.5, 3.2, 9); ctx.fillRect(x - 4.5, y - 1.6, 9, 3.2);
      } else if (kind === "shelter") {
        ctx.beginPath(); ctx.moveTo(x, y - s - 1); ctx.lineTo(x + s + 1, y + s - 1); ctx.lineTo(x - s - 1, y + s - 1); ctx.closePath(); ctx.fill(); ctx.stroke();
        ctx.fillStyle = C.teal; ctx.fillRect(x - 2, y + 0.5, 4, 5);
      } else {
        ctx.beginPath(); ctx.arc(x, y, s, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
        ctx.beginPath(); ctx.arc(x, y, 2.6, 0, Math.PI * 2); ctx.fillStyle = C.ink; ctx.fill();
      }
    }

    function unitSymbol(ctx: CanvasRenderingContext2D, color: string, x: number, y: number, heading: number, moving: boolean, selected: boolean) {
      ctx.save();
      ctx.translate(x, y);
      if (selected) { ctx.beginPath(); ctx.arc(0, 0, 11, 0, Math.PI * 2); ctx.strokeStyle = C.teal; ctx.lineWidth = 2; ctx.stroke(); }
      if (moving) {
        ctx.rotate(-heading);
        ctx.beginPath(); ctx.moveTo(8, 0); ctx.lineTo(-5, 5.5); ctx.lineTo(-2.5, 0); ctx.lineTo(-5, -5.5); ctx.closePath();
      } else {
        ctx.beginPath(); ctx.arc(0, 0, 4.2, 0, Math.PI * 2);
      }
      ctx.fillStyle = color; ctx.strokeStyle = "#fff"; ctx.lineWidth = 1.5;
      ctx.fill(); ctx.stroke();
      ctx.restore();
    }

    // ---------- wind streaks ----------
    const particles: Array<{ x: number; y: number; age: number }> = [];
    const spawn = () => ({ x: Math.random() * W, y: Math.random() * H, age: Math.random() * 120 });

    function drawWind(ctx: CanvasRenderingContext2D, vx: number, vy: number, active: boolean) {
      const c = cam.current;
      ctx.setTransform(c.dpr, 0, 0, c.dpr, 0, 0);
      ctx.globalCompositeOperation = "destination-out";
      ctx.fillStyle = "rgba(0,0,0,0.14)";
      ctx.fillRect(0, 0, c.w, c.h);
      ctx.globalCompositeOperation = "source-over";
      if (!active) return;
      while (particles.length < 260) particles.push(spawn());
      ctx.strokeStyle = "rgba(24,38,46,0.26)";
      ctx.lineWidth = 1;
      ctx.beginPath();
      for (const p of particles) {
        const [a, b] = toS(p.x, p.y);
        p.x += vx * 6; p.y += vy * 6; p.age--; // display speed only, not to scale
        const [d, e] = toS(p.x, p.y);
        ctx.moveTo(a, b); ctx.lineTo(d, e);
        if (p.age < 0 || p.x < 0 || p.y < 0 || p.x > W || p.y > H) Object.assign(p, spawn(), { age: 80 + Math.random() * 80 });
      }
      ctx.stroke();
    }

    // ---------- frame loop ----------
    let t0 = performance.now();
    function frame(now: number) {
      raf = requestAnimationFrame(frame);
      const s = useStore.getState();
      const c = cam.current;
      const run = mode === "ops" ? activeRun(s) : undefined;
      const inc = mode === "ops" ? activeIncident(s) : undefined;
      const layers = s.layers;

      const key = `${c.scale}:${c.ox}:${c.oy}:${c.w}:${c.h}:${layers.terrain}:${layers.buildings}:${layers.hazard}:${run?.hazardType === "earthquake" ? run.runId + run.status : ""}`;
      if (key !== baseKey) { drawBase(run, layers); baseKey = key; }

      const ctx = live.getContext("2d")!;
      ctx.setTransform(c.dpr, 0, 0, c.dpr, 0, 0);
      ctx.clearRect(0, 0, c.w, c.h);
      const [x0, y0] = toS(0, H);
      const size = W * c.scale;

      // hazard cells (crisp: 100 m is the real resolution, we do not smooth it into false detail)
      if (run?.status === "finished" && layers.hazard && run.frames.length) {
        const hk = `${run.runId}:${s.frameIndex}`;
        if (hk !== hazardKey) { paintHazard(run, s.frameIndex); hazardKey = hk; }
        ctx.imageSmoothingEnabled = false;
        ctx.drawImage(hazardCv, x0, y0, size, size);
      }

      // ---- guide mode (citizen app): hazard extent, flagged roads, the way out ----
      const g = mode === "guide" ? guideRef.current : null;
      if (g) {
        const gk = `${g.runId ?? "pre"}:${g.origin.join(",")}:${c.w}:${c.h}`;
        if (gk !== guideFitKey) { fitGuide(g); guideFitKey = gk; baseKey = ""; }
        const grun = g.runId ? s.runs[g.runId] : undefined;
        if (grun?.status === "finished" && grun.frames.length) {
          // widest extent the run reaches, so the citizen sees the whole area to keep away from
          let best = 0;
          grun.frames.forEach((f, k) => { if (f.coverage > grun.frames[best].coverage) best = k; });
          const hk = `guide:${grun.runId}:${best}`;
          if (hk !== hazardKey) { paintHazard(grun, best); hazardKey = hk; }
          ctx.imageSmoothingEnabled = false;
          ctx.drawImage(hazardCv, x0, y0, size, size);
        }
        if (g.zone) {
          const [zx, zy] = toS(...g.zone.center);
          ctx.beginPath(); ctx.arc(zx, zy, g.zone.reviewRadius * c.scale, 0, Math.PI * 2);
          ctx.fillStyle = "rgba(201,138,11,0.10)"; ctx.fill();
          ctx.setLineDash([6, 5]); ctx.strokeStyle = C.review; ctx.lineWidth = 1.5; ctx.stroke(); ctx.setLineDash([]);
          if (g.zone.excludedRadius) {
            ctx.beginPath(); ctx.arc(zx, zy, g.zone.excludedRadius * c.scale, 0, Math.PI * 2);
            ctx.fillStyle = "rgba(179,38,30,0.14)"; ctx.fill();
            ctx.strokeStyle = C.excluded; ctx.lineWidth = 1.5; ctx.stroke();
          }
        }
        const ex = new Set(g.excludedRoadIds), rv = new Set(g.reviewRoadIds);
        for (const r of city.roads) {
          const col = ex.has(r.id) ? C.excluded : rv.has(r.id) ? C.review : null;
          if (!col) continue;
          ctx.beginPath();
          r.path.forEach(([x, y], i) => { const [sx, sy] = toS(x, y); if (i) ctx.lineTo(sx, sy); else ctx.moveTo(sx, sy); });
          ctx.strokeStyle = col; ctx.lineWidth = Math.max(2.5, r.width * c.scale * 0.6);
          ctx.setLineDash(ex.has(r.id) ? [] : [5, 4]); ctx.stroke();
        }
        ctx.setLineDash([]);
        // routes: the other destination thin, the focused one bold with moving dashes toward it
        const dests = [g.shelter, g.hospital].filter((d) => d?.status === "reachable") as NonNullable<Guidance["shelter"]>[];
        dests.sort((a) => (a.kind === focusRef.current ? 1 : -1));
        for (const d of dests) {
          const on = d.kind === focusRef.current;
          ctx.beginPath();
          d.path.forEach(([x, y], i) => { const [sx, sy] = toS(x, y); if (i) ctx.lineTo(sx, sy); else ctx.moveTo(sx, sy); });
          ctx.lineJoin = "round"; ctx.lineCap = "round";
          if (on) {
            ctx.strokeStyle = "#fff"; ctx.lineWidth = 9; ctx.stroke();
            ctx.strokeStyle = C.teal; ctx.lineWidth = 5; ctx.stroke();
            ctx.setLineDash([2, 9]); ctx.lineDashOffset = reduceMotion() ? 0 : -(now / 45) % 11;
            ctx.strokeStyle = "#fff"; ctx.lineWidth = 2.2; ctx.stroke(); ctx.setLineDash([]);
          } else {
            ctx.setLineDash([4, 4]); ctx.strokeStyle = C.ink2; ctx.lineWidth = 2.2; ctx.stroke(); ctx.setLineDash([]);
          }
        }
        // from the reported point to the road network (a short walk, labelled as such in the app)
        const [ox, oy] = toS(...g.origin), [nx, ny] = toS(...g.startNode);
        ctx.beginPath(); ctx.moveTo(ox, oy); ctx.lineTo(nx, ny);
        ctx.setLineDash([1, 4]); ctx.strokeStyle = C.teal; ctx.lineWidth = 2; ctx.stroke(); ctx.setLineDash([]);
      }

      // 100 m grid when asked or zoomed in
      if (layers.grid || c.scale > 0.9) {
        ctx.beginPath();
        for (let i = 0; i <= city.grid.cols; i++) {
          const x = x0 + i * city.grid.cellSize * c.scale;
          ctx.moveTo(x, y0); ctx.lineTo(x, y0 + size);
          const y = y0 + i * city.grid.cellSize * c.scale;
          ctx.moveTo(x0, y); ctx.lineTo(x0 + size, y);
        }
        ctx.strokeStyle = "rgba(24,38,46,0.12)"; ctx.lineWidth = 0.6; ctx.stroke();
      }

      const assessment = mode === "ops" && layers.assessment ? currentAssessment(s) : null;
      if (assessment) {
        const ex = new Set(assessment.excludedRoadIds), rv = new Set(assessment.reviewRoadIds);
        for (const r of city.roads) {
          const col = ex.has(r.id) ? C.excluded : rv.has(r.id) ? C.review : null;
          if (!col) continue;
          ctx.beginPath();
          r.path.forEach(([x, y], i) => { const [sx, sy] = toS(x, y); if (i) ctx.lineTo(sx, sy); else ctx.moveTo(sx, sy); });
          ctx.strokeStyle = col; ctx.lineWidth = Math.max(2.5, r.width * c.scale * 0.6);
          ctx.setLineDash(ex.has(r.id) ? [] : [5, 4]);
          ctx.stroke();
        }
        ctx.setLineDash([]);
      }

      // scenario closures (inputs, not predictions)
      const scen = mode === "ops" ? scenarioOf(city, inc) : undefined;
      if (scen) {
        for (const id of scen.blockedRoads) {
          const r = city.roads.find((x) => x.id === id);
          if (!r) continue;
          const [a, b] = toS(...r.path[0]), [d, e] = toS(...r.path[r.path.length - 1]);
          const mx = (a + d) / 2, my = (b + e) / 2;
          ctx.save(); ctx.translate(mx, my);
          ctx.fillStyle = C.ink; ctx.fillRect(-7, -3, 14, 6);
          ctx.fillStyle = "#fff"; ctx.fillRect(-5, -1, 10, 2);
          ctx.restore();
        }
      }

      const elapsed = mode === "ops" ? elapsedNow(s) : 0;

      // the selected road
      if (mode === "ops" && s.selection?.kind === "road") {
        const r = city.roads.find((x) => x.id === s.selection!.id);
        if (r) {
          ctx.beginPath();
          r.path.forEach(([x, y], i) => { const [sx, sy] = toS(x, y); if (i) ctx.lineTo(sx, sy); else ctx.moveTo(sx, sy); });
          ctx.lineCap = "round";
          ctx.strokeStyle = "#fff"; ctx.lineWidth = 9; ctx.stroke();
          ctx.strokeStyle = C.teal; ctx.lineWidth = 5; ctx.stroke();
        }
      }

      // operator closures in force during the window: red bar across the road's middle
      if (mode === "ops") {
        for (const cl of closuresIn(s.closures, elapsed, elapsed + s.windowMinutes * 60)) {
          const r = city.roads.find((x) => x.id === cl.roadId);
          if (!r) continue;
          const [a, b] = toS(...r.path[0]), [d, e] = toS(...r.path[r.path.length - 1]);
          ctx.save(); ctx.translate((a + d) / 2, (b + e) / 2); ctx.rotate(Math.atan2(e - b, d - a) + Math.PI / 2);
          ctx.fillStyle = C.excluded; ctx.fillRect(-8, -3.5, 16, 7);
          ctx.fillStyle = "#fff"; ctx.fillRect(-5.5, -1, 11, 2);
          ctx.restore();
        }
      }

      // routes for the active incident
      if (mode === "ops" && inc) {
        for (const t of s.tasks.filter((x) => x.incidentId === inc.id && isActiveTask(x) && x.route.status === "reachable")) {
          const pr = taskProgress(t, elapsed);
          const path = t.route.path;
          ctx.beginPath();
          path.forEach(([x, y], i) => { const [sx, sy] = toS(x, y); if (i) ctx.lineTo(sx, sy); else ctx.moveTo(sx, sy); });
          ctx.strokeStyle = "rgba(18,93,102,0.35)"; ctx.lineWidth = 5; ctx.lineJoin = "round"; ctx.stroke();
          ctx.setLineDash([2, 6]); ctx.lineDashOffset = reduceMotion() ? 0 : -(now / 60) % 8;
          ctx.strokeStyle = C.teal; ctx.lineWidth = 2; ctx.stroke(); ctx.setLineDash([]);
          // travelled part
          const pos = pointAlong(path, pr.metres);
          ctx.beginPath();
          let left = pr.metres;
          const [sx0, sy0] = toS(...path[0]); ctx.moveTo(sx0, sy0);
          for (let k = 1; k < path.length && left > 0; k++) {
            const seg = Math.hypot(path[k][0] - path[k - 1][0], path[k][1] - path[k - 1][1]);
            if (left >= seg) { const [sx, sy] = toS(...path[k]); ctx.lineTo(sx, sy); left -= seg; }
            else { const [sx, sy] = toS(...pos.p); ctx.lineTo(sx, sy); left = 0; }
          }
          ctx.strokeStyle = C.teal; ctx.lineWidth = 3.5; ctx.stroke();
        }
      }

      // facilities
      const classOf = new Map(assessment?.facilities.map((f) => [f.facilityId, f.classification]) ?? []);
      for (const f of cityRef.current.facilities) {
        const [sx, sy] = toS(f.x, f.y);
        const cls = classOf.get(f.id);
        const notOpen = f.kind !== "station" && f.status !== "open" ? FACILITY_STATUS[f.status]?.color ?? C.excluded : undefined;
        const sel = s.selection?.kind === "facility" && s.selection.id === f.id;
        const gd = g && (g.shelter?.facilityId === f.id || g.hospital?.facilityId === f.id);
        if (g && !gd) ctx.globalAlpha = 0.45;
        facilitySymbol(ctx, f.kind, sx, sy, gd ? C.teal : sel ? C.teal : cls && cls !== "not_flagged" ? CLASS[cls].color : notOpen);
        if (notOpen && !g) {
          // small status mark at the symbol's corner: a bar for closed, a half disc for limited
          ctx.beginPath(); ctx.arc(sx + 8, sy - 8, 4.5, 0, Math.PI * 2); ctx.fillStyle = "#fff"; ctx.fill();
          ctx.fillStyle = notOpen;
          if (f.status === "closed") ctx.fillRect(sx + 5, sy - 9, 6, 2.2);
          else { ctx.beginPath(); ctx.arc(sx + 8, sy - 8, 3.2, Math.PI / 2, Math.PI * 1.5); ctx.fill(); }
        }
        ctx.globalAlpha = 1;
      }

      // units: at their station, or moving along their task route
      if (mode === "ops") {
        const byUnit = new Map(s.tasks.filter(isActiveTask).map((t) => [t.unitId, t]));
        const stationCount: Record<string, number> = {};
        for (const u of city.units) {
          const t = byUnit.get(u.id);
          const sel = s.selection?.kind === "unit" && s.selection.id === u.id;
          let x = u.x, y = u.y, heading = 0, moving = false;
          if (t && t.route.status === "reachable" && t.incidentId === inc?.id) {
            const pr = taskProgress(t, elapsed);
            const pos = pointAlong(t.route.path, pr.metres);
            [x, y] = pos.p; heading = pos.heading; moving = pr.fraction > 0 && !pr.arrived;
          }
          if (!moving && (x === u.x && y === u.y)) {
            // fan units out around their station so all five are visible
            const n = (stationCount[u.station] = (stationCount[u.station] ?? 0) + 1) - 1;
            const ang = (n / 5) * Math.PI * 2 - Math.PI / 2;
            const [sx, sy] = toS(u.x, u.y);
            unitSymbol(ctx, SPECIALTY[u.specialty].color, sx + Math.cos(ang) * 16, sy + Math.sin(ang) * 16, 0, false, sel);
            continue;
          }
          const [sx, sy] = toS(x, y);
          unitSymbol(ctx, SPECIALTY[u.specialty].color, sx, sy, heading, moving, sel);
        }
      }

      // verification teams on their way to a report, or on site (wall clock, demo speed)
      if (mode === "ops") {
        const nowMs = Date.now();
        for (const v of s.verifications) {
          const ph = phaseOf(v, nowMs);
          if (ph.phase !== "en_route" && ph.phase !== "on_site") continue;
          const pos = pointAlong(v.route.path, ph.fraction * v.route.lengthMeters);
          if (ph.phase === "en_route") {
            // the part still ahead, dashed
            ctx.beginPath();
            const [px, py] = toS(...pos.p); ctx.moveTo(px, py);
            let acc = 0;
            for (let k = 0; k + 1 < v.route.path.length; k++) {
              const [x1, y1] = v.route.path[k], [x2, y2] = v.route.path[k + 1];
              acc += Math.hypot(x2 - x1, y2 - y1);
              if (acc > ph.fraction * v.route.lengthMeters) { const [qx, qy] = toS(x2, y2); ctx.lineTo(qx, qy); }
            }
            ctx.setLineDash([4, 4]); ctx.strokeStyle = C.teal; ctx.lineWidth = 2; ctx.stroke(); ctx.setLineDash([]);
          }
          const [sx, sy] = toS(...pos.p);
          if (v.method === "drone") {
            // drone: four rotors on a cross, no disc, so it reads as flying above the roads
            ctx.strokeStyle = C.teal; ctx.lineWidth = 2;
            ctx.beginPath(); ctx.moveTo(sx - 6, sy - 6); ctx.lineTo(sx + 6, sy + 6); ctx.moveTo(sx + 6, sy - 6); ctx.lineTo(sx - 6, sy + 6); ctx.stroke();
            for (const [dx, dy] of [[-6, -6], [6, -6], [-6, 6], [6, 6]]) {
              ctx.beginPath(); ctx.arc(sx + dx, sy + dy, 3.6, 0, Math.PI * 2);
              ctx.fillStyle = "#fff"; ctx.fill(); ctx.lineWidth = 1.6; ctx.stroke();
            }
            ctx.beginPath(); ctx.arc(sx, sy, 2.6, 0, Math.PI * 2); ctx.fillStyle = C.teal; ctx.fill();
          } else {
            ctx.beginPath(); ctx.arc(sx, sy, 9, 0, Math.PI * 2);
            ctx.fillStyle = "#fff"; ctx.fill(); ctx.lineWidth = 2.5; ctx.strokeStyle = C.teal; ctx.stroke();
            // magnifier: the team looks, it does not respond
            ctx.beginPath(); ctx.arc(sx - 1.2, sy - 1.2, 3.4, 0, Math.PI * 2); ctx.lineWidth = 1.6; ctx.stroke();
            ctx.beginPath(); ctx.moveTo(sx + 1.3, sy + 1.3); ctx.lineTo(sx + 4.2, sy + 4.2); ctx.stroke();
          }
          if (ph.phase === "on_site" && !reduceMotion()) {
            const k = (nowMs / 1200) % 1;
            ctx.beginPath(); ctx.arc(sx, sy, 9 + k * 14, 0, Math.PI * 2);
            ctx.globalAlpha = 1 - k; ctx.strokeStyle = C.teal; ctx.lineWidth = 1.5; ctx.stroke(); ctx.globalAlpha = 1;
          }
        }
      }

      // reports and incidents
      if (mode === "ops") {
        for (const r of s.reports) {
          if (r.status === "rejected" || r.status === "merged" || r.status === "confirmed") continue;
          const [sx, sy] = toS(...r.location);
          const sel = s.selection?.kind === "report" && s.selection.id === r.id;
          ctx.beginPath();
          ctx.moveTo(sx, sy); ctx.lineTo(sx - 6, sy - 12); ctx.arc(sx, sy - 13, 6, Math.PI, 0); ctx.lineTo(sx, sy);
          ctx.fillStyle = sel ? C.teal : C.ink; ctx.fill();
          ctx.beginPath(); ctx.arc(sx, sy - 13, 2.4, 0, Math.PI * 2); ctx.fillStyle = "#fff"; ctx.fill();
        }
        for (const i of s.incidents) {
          if (i.status === "closed") continue;
          const [sx, sy] = toS(...i.location);
          const active = i.id === inc?.id;
          const col = HAZARD[i.incidentType].color;
          if (active && !reduceMotion()) {
            const ph = ((now - t0) / 1600) % 1;
            ctx.beginPath(); ctx.arc(sx, sy, 8 + ph * 22, 0, Math.PI * 2);
            ctx.strokeStyle = col; ctx.globalAlpha = 1 - ph; ctx.lineWidth = 2; ctx.stroke(); ctx.globalAlpha = 1;
          }
          if (i.incidentType === "earthquake") {
            // an earthquake covers the whole city: red dashed frame around it
            const g = city.grid;
            const [x0, y0] = toS(0, g.rows * g.cellSize), [x1, y1] = toS(g.cols * g.cellSize, 0);
            ctx.setLineDash([8, 6]); ctx.strokeStyle = "#B3261E"; ctx.lineWidth = 3;
            ctx.strokeRect(x0 + 2, y0 + 2, x1 - x0 - 4, y1 - y0 - 4); ctx.setLineDash([]);
          }
          if (i.evacuation && !i.allClear) {
            // evacuation zone: red dashed circle at its real size
            const r = i.evacuation.radiusM * cam.current.scale;
            ctx.beginPath(); ctx.arc(sx, sy, r, 0, Math.PI * 2);
            ctx.fillStyle = "rgba(179,38,30,0.07)"; ctx.fill();
            ctx.setLineDash([6, 5]); ctx.strokeStyle = "#B3261E"; ctx.lineWidth = 2; ctx.stroke(); ctx.setLineDash([]);
          }
          ctx.beginPath(); ctx.moveTo(sx, sy - 9); ctx.lineTo(sx + 9, sy); ctx.lineTo(sx, sy + 9); ctx.lineTo(sx - 9, sy); ctx.closePath();
          ctx.fillStyle = col; ctx.strokeStyle = active ? C.ink : "#fff"; ctx.lineWidth = active ? 2 : 1.5; ctx.fill(); ctx.stroke();
          if (i.disaster) {
            // declared disaster: double red ring around the marker
            for (const r of [14, 19]) { ctx.beginPath(); ctx.arc(sx, sy, r, 0, Math.PI * 2); ctx.strokeStyle = "#B3261E"; ctx.lineWidth = 2.5; ctx.stroke(); }
          }
          if (i.disaster || (i.situation?.settled && i.situation.verdict === "out_of_control")) {
            // out of control: red "!" badge
            ctx.beginPath(); ctx.arc(sx + 10, sy - 10, 6.5, 0, Math.PI * 2); ctx.fillStyle = "#B3261E"; ctx.fill();
            ctx.lineWidth = 1.5; ctx.strokeStyle = "#fff"; ctx.stroke();
            ctx.fillStyle = "#fff"; ctx.font = "bold 10px system-ui"; ctx.textAlign = "center"; ctx.textBaseline = "middle";
            ctx.fillText("!", sx + 10, sy - 9.5);
          }
        }
      }

      // picked location (citizen app)
      const pk = g ? g.origin : pickedRef.current;
      if (pk) {
        const [sx, sy] = toS(...pk);
        ctx.beginPath(); ctx.arc(sx, sy, 14, 0, Math.PI * 2); ctx.fillStyle = "rgba(18,93,102,0.18)"; ctx.fill();
        ctx.beginPath();
        ctx.moveTo(sx, sy); ctx.lineTo(sx - 8, sy - 16); ctx.arc(sx, sy - 18, 8, Math.PI, 0); ctx.lineTo(sx, sy);
        ctx.fillStyle = C.teal; ctx.fill();
        ctx.beginPath(); ctx.arc(sx, sy - 18, 3, 0, Math.PI * 2); ctx.fillStyle = "#fff"; ctx.fill();
      }

      // wind
      const wctx = wind.getContext("2d")!;
      const p = scen?.parameters as { weather?: { windSpeedMetersPerSecond: number; windFromDegrees: number } } | undefined;
      const windOn = !!(p?.weather && layers.wind && !reduceMotion() && (run?.hazardType === "fire" || run?.hazardType === "chemical"));
      if (windOn || particles.length) {
        const [vx, vy] = p?.weather ? windVector(p.weather.windSpeedMetersPerSecond, p.weather.windFromDegrees) : [0, 0];
        drawWind(wctx, vx, vy, windOn);
        if (!windOn) particles.length = 0;
      }
    }

    // ---------- interaction ----------
    let drag: { x: number; y: number; ox: number; oy: number; moved: boolean } | null = null;
    const onDown = (e: PointerEvent) => {
      el.setPointerCapture(e.pointerId);
      drag = { x: e.clientX, y: e.clientY, ox: cam.current.ox, oy: cam.current.oy, moved: false };
    };
    const onMove = (e: PointerEvent) => {
      if (!drag) return;
      const dx = e.clientX - drag.x, dy = e.clientY - drag.y;
      if (Math.abs(dx) + Math.abs(dy) > 4) drag.moved = true;
      if (drag.moved) { cam.current.ox = drag.ox + dx; cam.current.oy = drag.oy + dy; }
    };
    const onUp = (e: PointerEvent) => {
      if (drag && !drag.moved) click(e);
      drag = null;
    };
    const zoomAt = (sx: number, sy: number, k: number) => {
      const c = cam.current;
      const min = Math.min(c.w, c.h) / (Math.max(W, H) * 1.3);
      const next = Math.min(4, Math.max(min, c.scale * k));
      const [wx, wy] = toW(sx, sy);
      c.scale = next; c.ox = sx - wx * next; c.oy = sy + wy * next;
    };
    const onWheel = (e: WheelEvent) => {
      // the citizen maps sit inside a scrolling page: let the wheel scroll it unless Ctrl is held
      if (mode !== "ops" && !e.ctrlKey && !e.metaKey) return;
      e.preventDefault();
      const r = el.getBoundingClientRect();
      zoomAt(e.clientX - r.left, e.clientY - r.top, Math.exp(-e.deltaY * 0.0015));
    };
    function click(e: PointerEvent) {
      const r = el.getBoundingClientRect();
      const sx = e.clientX - r.left, sy = e.clientY - r.top;
      const [wx, wy] = toW(sx, sy);
      if (mode === "guide") return;
      if (mode === "pick") {
        if (wx >= 0 && wy >= 0 && wx <= W && wy <= H) onPickRef.current?.([Math.round(wx), Math.round(wy)]);
        return;
      }
      const s = useStore.getState();
      const near = (x: number, y: number, px = 12) => { const [a, b] = toS(x, y); return Math.hypot(a - sx, b - sy) <= px; };
      const inc = s.incidents.find((i) => i.status !== "closed" && near(...i.location));
      if (inc) { s.select({ kind: "incident", id: inc.id }); if (inc.id !== s.activeIncidentId) s.setActiveIncident(inc.id); return; }
      const rep = s.reports.find((x) => ["received", "reviewing"].includes(x.status) && near(x.location[0], x.location[1] + 13 / cam.current.scale));
      if (rep) { s.select({ kind: "report", id: rep.id }); return; }
      const fac = cityRef.current.facilities.find((f) => near(f.x, f.y, 11));
      if (fac) { s.select({ kind: "facility", id: fac.id }); return; }
      const unit = city.units.find((u) => near(u.x, u.y, 24));
      if (unit) {
        // pick the closest of the fanned-out symbols at that station
        const atStation = city.units.filter((u) => u.station === unit.station);
        let bestId = unit.id, best = Infinity;
        atStation.forEach((u, n) => {
          const ang = (n / 5) * Math.PI * 2 - Math.PI / 2;
          const [a, b] = toS(u.x, u.y);
          const d = Math.hypot(a + Math.cos(ang) * 16 - sx, b + Math.sin(ang) * 16 - sy);
          if (d < best) { best = d; bestId = u.id; }
        });
        s.select({ kind: "unit", id: bestId }); return;
      }
      const run = activeRun(s);
      if (run?.hazardType === "earthquake") {
        const b = city.buildings.find((bb) => {
          const xs = bb.ring.map((p) => p[0]), ys = bb.ring.map((p) => p[1]);
          return wx >= Math.min(...xs) && wx <= Math.max(...xs) && wy >= Math.min(...ys) && wy <= Math.max(...ys);
        });
        if (b) { s.select({ kind: "building", id: b.id }); return; }
      }
      let road = "", best = 7 / cam.current.scale; // 7 px
      for (const r of city.roads) {
        for (let k = 0; k + 1 < r.path.length; k++) {
          const [x1, y1] = r.path[k], [x2, y2] = r.path[k + 1];
          const dx = x2 - x1, dy = y2 - y1, L = dx * dx + dy * dy;
          const t = L ? Math.max(0, Math.min(1, ((wx - x1) * dx + (wy - y1) * dy) / L)) : 0;
          const d = Math.hypot(wx - (x1 + t * dx), wy - (y1 + t * dy));
          if (d < best) { best = d; road = r.id; }
        }
      }
      if (road) s.select({ kind: "road", id: road });
    }

    const ro = new ResizeObserver(resize);
    ro.observe(el);
    resize();
    el.addEventListener("pointerdown", onDown);
    el.addEventListener("pointermove", onMove);
    el.addEventListener("pointerup", onUp);
    el.addEventListener("wheel", onWheel, { passive: false });
    const onKey = (e: KeyboardEvent) => {
      const c = cam.current;
      if (e.key === "+" || e.key === "=") zoomAt(c.w / 2, c.h / 2, 1.3);
      else if (e.key === "-") zoomAt(c.w / 2, c.h / 2, 1 / 1.3);
      else if (e.key === "0") { const g = mode === "guide" ? guideRef.current : null; if (g) fitGuide(g); else fit(); }
      else if (e.key.startsWith("Arrow")) {
        const d = 60;
        if (e.key === "ArrowLeft") c.ox += d; if (e.key === "ArrowRight") c.ox -= d;
        if (e.key === "ArrowUp") c.oy += d; if (e.key === "ArrowDown") c.oy -= d;
      } else return;
      e.preventDefault();
    };
    el.addEventListener("keydown", onKey);
    (el as HTMLDivElement & { __zoom?: (k: number) => void; __fit?: () => void }).__zoom = (k) => zoomAt(cam.current.w / 2, cam.current.h / 2, k);
    const refit = () => { const g = mode === "guide" ? guideRef.current : null; if (g) fitGuide(g); else fit(); };
    (el as HTMLDivElement & { __fit?: () => void }).__fit = refit;
    raf = requestAnimationFrame(frame);
    return () => {
      cancelAnimationFrame(raf);
      ro.disconnect();
      el.removeEventListener("pointerdown", onDown);
      el.removeEventListener("pointermove", onMove);
      el.removeEventListener("pointerup", onUp);
      el.removeEventListener("wheel", onWheel);
      el.removeEventListener("keydown", onKey);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [city.grid, city.roads, mode]);

  const zoom = (k: number) => (wrap.current as unknown as { __zoom?: (k: number) => void })?.__zoom?.(k);
  const fit = () => (wrap.current as unknown as { __fit?: () => void })?.__fit?.();

  return (
    <div className={`map map--${mode}`}>
      <div
        ref={wrap}
        className="map__surface"
        tabIndex={0}
        role="application"
        aria-label={mode === "guide" ? "خريطة طريق الابتعاد: المسار المقترح وأقرب مشفى وملجأ والطرق المعلَّمة بخطر" : mode === "pick" ? "خريطة اختيار موقع البلاغ: انقر لتحديد الموقع" : "خريطة المدينة الافتراضية: اسحب للتحريك، والعجلة أو + و - للتكبير، و0 لإعادة الضبط"}
      >
        <canvas ref={baseCv} className="map__layer" />
        <canvas ref={liveCv} className="map__layer" />
        <canvas ref={windCv} className="map__layer map__layer--wind" />
      </div>
      <div className="map__zoom" role="group" aria-label="التكبير">
        <button type="button" onClick={() => zoom(1.4)} aria-label="تكبير">+</button>
        <button type="button" onClick={() => zoom(1 / 1.4)} aria-label="تصغير">−</button>
        <button type="button" onClick={fit} aria-label="إظهار المدينة كاملة">
          <svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true"><path d="M2 6V2h4M10 2h4v4M14 10v4h-4M6 14H2v-4" fill="none" stroke="currentColor" strokeWidth="1.6" /></svg>
        </button>
      </div>
      <div className="map__scale" aria-hidden="true">
        <span className="map__north">ش</span>
        <span>الخلية ١٠٠ م</span>
      </div>
    </div>
  );
}
