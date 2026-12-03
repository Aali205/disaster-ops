// UI STAND-IN ENGINES — not Haidar's models.
//
// These exist only so the interface can be built and demonstrated before the real API is
// connected. They follow the documented contracts (100 m grid, elapsed seconds, wind "from"
// convention, mass/volume budgets, no zero-filled unknowns) so the screens behave like they
// will with real results, but every coefficient here is an arbitrary display assumption.
// Every run they produce is labelled with MOCK_MODEL_VERSION in the interface.

import type { City, Scenario } from "../../data/city";
import { cellIndexAt } from "../../data/city";
import type { BuildingDamage, DamageClass, GridFrame, Series, SimulationRun } from "../contracts";

export const MOCK_MODEL_VERSION = "ui-standin-0.1";

type EngineOutput = Pick<
  SimulationRun,
  "frames" | "series" | "buildings" | "warnings" | "ignoredInputs" | "diagnostics" | "metric" | "timeOrigin"
>;

// ---------- helpers ----------

/** Deterministic PRNG so the same scenario + seed gives the same frames. */
export function mulberry32(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function hashString(s: string): number {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619);
  return h >>> 0;
}

/** Wind blowing FROM `fromDeg` (clockwise from north) moves things TOWARDS the opposite side. */
export function windVector(speed: number, fromDeg: number): [number, number] {
  const t = (fromDeg * Math.PI) / 180;
  return [-speed * Math.sin(t), -speed * Math.cos(t)];
}

const NEIGHBOURS: Array<[number, number, number]> = [
  [1, 0, 1], [-1, 0, 1], [0, 1, 1], [0, -1, 1],
  [1, 1, Math.SQRT2], [1, -1, Math.SQRT2], [-1, 1, Math.SQRT2], [-1, -1, Math.SQRT2],
];

function frameTimes(s: Scenario): number[] {
  const t: number[] = [];
  for (let e = 0; e <= s.duration; e += s.step) t.push(e);
  return t;
}

function closeFrames(frames: GridFrame[], duration: number) {
  // validUntil = start of the next frame, or the end of the horizon for the last one.
  for (let i = 0; i < frames.length; i++) {
    frames[i].validUntilSeconds = i + 1 < frames.length ? frames[i + 1].elapsedSeconds : duration;
  }
}

// ---------- fire: cellular states on the fuel grid ----------

export function runFire(city: City, s: Scenario, seed: number): EngineOutput {
  const { grid } = city;
  const N = grid.cols * grid.rows;
  const p = s.parameters as {
    weather: { windSpeedMetersPerSecond: number; windFromDegrees: number; humidityPercent: number };
    initialFireRadiusMeters: number;
  };
  const [wx, wy] = windVector(p.weather.windSpeedMetersPerSecond, p.weather.windFromDegrees);
  const speed = p.weather.windSpeedMetersPerSecond;
  const humidityFactor = 1 - (p.weather.humidityPercent / 100) * 0.8;
  const rand = mulberry32(seed);

  const state = new Uint8Array(N);
  const arrival = new Float32Array(N).fill(-1);
  const burnEnds = new Float32Array(N);
  const dt = 10;

  const origin = cellIndexAt(grid, s.x, s.y);
  const warnings: string[] = [];
  if (origin < 0 || !(grid.fuel[origin] > 0)) {
    return {
      frames: [], series: [], warnings: ["لا يوجد وقود قابل للتمثيل في موقع البداية؛ لم يُشعل أي خلية."],
      ignoredInputs: [], diagnostics: {}, metric: { label: "حالة الخلية", unit: "حالة" }, timeOrigin: "hazard-onset",
    };
  }
  // initial radius: every cell whose centre lies inside the radius, and at least the origin cell
  for (let i = 0; i < N; i++) {
    const cx = ((i % grid.cols) + 0.5) * grid.cellSize;
    const cy = (Math.floor(i / grid.cols) + 0.5) * grid.cellSize;
    if (i === origin || Math.hypot(cx - s.x, cy - s.y) <= p.initialFireRadiusMeters) {
      state[i] = 1; arrival[i] = 0; burnEnds[i] = 180 + 240 * grid.fuel[i];
    }
  }

  const times = frameTimes(s);
  const frames: GridFrame[] = [];
  const burningArea: Array<[number, number]> = [];
  const consumedArea: Array<[number, number]> = [];
  const snapshot = (t: number) => {
    let b = 0, c = 0;
    for (let i = 0; i < N; i++) { if (state[i] === 1) b++; else if (state[i] === 2) c++; }
    frames.push({ elapsedSeconds: t, validUntilSeconds: t, coverage: "complete", values: arrival.slice(), state: state.slice() });
    const a = grid.cellSize * grid.cellSize;
    burningArea.push([t, b * a]);
    consumedArea.push([t, (b + c) * a]);
  };

  let next = 0;
  for (let t = 0; t <= s.duration; t += dt) {
    if (t >= times[next]) { snapshot(times[next]); next++; if (next >= times.length) break; }
    const ignite: number[] = [];
    for (let i = 0; i < N; i++) {
      if (state[i] !== 0 || !(grid.fuel[i] > 0)) continue;
      const c = i % grid.cols, r = Math.floor(i / grid.cols);
      let survive = 1;
      for (const [dc, dr, dist] of NEIGHBOURS) {
        const nc = c - dc, nr = r - dr; // source neighbour; spread direction is (dc, dr)
        if (nc < 0 || nr < 0 || nc >= grid.cols || nr >= grid.rows) continue;
        const j = nr * grid.cols + nc;
        if (state[j] !== 1) continue;
        const cos = speed > 0 ? (dc * wx + dr * wy) / (dist * speed) : 0;
        const slope = (grid.elevation[i] - grid.elevation[j]) / (dist * grid.cellSize);
        const rate = 0.0024 * grid.fuel[i] * Math.exp(0.3 * speed * cos) * Math.exp(3 * slope) * humidityFactor / dist;
        survive *= Math.exp(-rate * dt);
      }
      if (survive < 1 && rand() > survive) ignite.push(i);
    }
    for (let i = 0; i < N; i++) if (state[i] === 1 && t >= burnEnds[i]) state[i] = 2;
    for (const i of ignite) { state[i] = 1; arrival[i] = t + dt; burnEnds[i] = t + dt + 180 + 240 * grid.fuel[i]; }
  }
  while (next < times.length) { snapshot(times[next]); next++; }
  closeFrames(frames, s.duration);

  const reached = arrival.reduce((n, v) => n + (v >= 0 ? 1 : 0), 0);
  const series: Series[] = [
    { key: "affected", label: "مساحة مشتعلة أو مستهلكة", unit: "م²", points: consumedArea },
    { key: "burning", label: "مساحة مشتعلة الآن", unit: "م²", points: burningArea },
  ];
  return {
    frames, series, warnings,
    ignoredInputs: ["buildings.floors", "buildings.constructionMaterial"],
    diagnostics: { "خطوة داخلية (ث)": dt, "خلايا وصلتها النار": reached, "حالة المعايرة": "غير معايرة" },
    metric: { label: "حالة الخلية وزمن الوصول", unit: "ث" },
    timeOrigin: "hazard-onset",
  };
}

// ---------- flood: volume-conserving transfer between cells ----------

export function runFlood(city: City, s: Scenario): EngineOutput {
  const { grid } = city;
  const N = grid.cols * grid.rows;
  const A = grid.cellSize * grid.cellSize;
  const p = s.parameters as {
    watercourseId: string;
    rainfallMillimetersPerHour: number;
    rainfallDurationSeconds: number;
    inflowHydrograph: Array<{ elapsedSeconds: number; cubicMetersPerSecond: number }>;
    initialWaterDepthMeters: number;
  };
  const wc = city.watercourses.find((w) => w.id === p.watercourseId);
  if (!wc) {
    return {
      frames: [], series: [], warnings: [`المجرى ${p.watercourseId} غير موجود في نسخة الخريطة؛ رُفض التشغيل.`],
      ignoredInputs: [], diagnostics: {}, metric: { label: "عمق الماء", unit: "م" }, timeOrigin: "hazard-onset",
    };
  }

  // Channel cells and their bed elevation (profile is one value per 100 m of the axis, north to south).
  const z = Float64Array.from(grid.elevation);
  const channel = new Uint8Array(N);
  wc.path.forEach(([x, y], k) => {
    const i = cellIndexAt(grid, Math.min(x, city.meta.width - 1), Math.min(y, city.meta.height - 1));
    if (i < 0) return;
    channel[i] = 1;
    // channel bed, but never deeper than bankfull below the surrounding ground, so it can overtop
    z[i] = Math.max(wc.bed[Math.min(k, wc.bed.length - 1)], grid.elevation[i] - wc.bankfullDepth);
  });
  const [ex, ey] = wc.path[0];
  const entry = cellIndexAt(grid, Math.min(ex, city.meta.width - 1), Math.min(ey, city.meta.height - 1));

  const h = new Float64Array(N);
  let initial = 0;
  for (let i = 0; i < N; i++) if (channel[i]) { h[i] = p.initialWaterDepthMeters; initial += h[i] * A; }

  const inflowAt = (t: number) => {
    const hg = p.inflowHydrograph;
    if (t <= hg[0].elapsedSeconds) return hg[0].cubicMetersPerSecond;
    for (let k = 1; k < hg.length; k++) {
      if (t <= hg[k].elapsedSeconds) {
        const a = hg[k - 1], b = hg[k];
        return a.cubicMetersPerSecond + ((t - a.elapsedSeconds) / (b.elapsedSeconds - a.elapsedSeconds)) * (b.cubicMetersPerSecond - a.cubicMetersPerSecond);
      }
    }
    return hg[hg.length - 1].cubicMetersPerSecond;
  };

  const k = 0.012; // transfer coefficient per metre of head per second (display assumption)
  const dt = 5;
  const budget = { inflow: 0, rain: 0, outflow: 0, infiltration: 0, drainage: 0 };
  const times = frameTimes(s);
  const frames: GridFrame[] = [];
  const flooded: Array<[number, number]> = [];
  const storage: Array<[number, number]> = [];
  const errorPts: Array<[number, number]> = [];
  const out = new Float64Array(N * 4);
  const dirs: Array<[number, number]> = [[1, 0], [-1, 0], [0, 1], [0, -1]];

  const stored = () => { let v = 0; for (let i = 0; i < N; i++) v += h[i] * A; return v; };
  const snapshot = (t: number) => {
    const values = new Float32Array(N);
    let wet = 0;
    for (let i = 0; i < N; i++) { values[i] = h[i]; if (!channel[i] && h[i] > 0.05) wet++; }
    frames.push({ elapsedSeconds: t, validUntilSeconds: t, coverage: "complete", values });
    const st = stored();
    const expected = initial + budget.inflow + budget.rain - budget.outflow - budget.infiltration - budget.drainage;
    flooded.push([t, wet * A]);
    storage.push([t, st]);
    errorPts.push([t, expected > 0 ? (Math.abs(st - expected) / expected) * 100 : 0]);
  };

  let next = 0;
  for (let t = 0; t <= s.duration; t += dt) {
    if (t >= times[next]) { snapshot(times[next]); next++; if (next >= times.length) break; }
    // sources
    if (entry >= 0) { const v = inflowAt(t) * dt; h[entry] += v / A; budget.inflow += v; }
    if (t < p.rainfallDurationSeconds) {
      const d = (p.rainfallMillimetersPerHour / 1000 / 3600) * dt;
      for (let i = 0; i < N; i++) h[i] += d;
      budget.rain += d * A * N;
    }
    // losses, never more than the water present
    for (let i = 0; i < N; i++) {
      if (h[i] <= 0) continue;
      const inf = Math.min(h[i], (grid.infiltration[i] / 1000 / 3600) * dt);
      h[i] -= inf; budget.infiltration += inf * A;
      const dr = Math.min(h[i], (grid.drainage[i] / 1000 / 3600) * dt);
      h[i] -= dr; budget.drainage += dr * A;
    }
    // transfer by water-surface difference, scaled so a cell never gives more than it has
    out.fill(0);
    for (let i = 0; i < N; i++) {
      if (h[i] <= 1e-6) continue;
      const c = i % grid.cols, r = Math.floor(i / grid.cols);
      const Hi = z[i] + h[i];
      let total = 0;
      for (let d = 0; d < 4; d++) {
        const nc = c + dirs[d][0], nr = r + dirs[d][1];
        if (nc < 0 || nc >= grid.cols || nr >= grid.rows) continue;
        if (nr < 0) {
          // open southern boundary: only the channel drains out
          if (!channel[i]) continue;
          const q = Math.min(k * dt * h[i] * 0.3, h[i] * 0.5);
          out[i * 4 + d] = q; total += q; continue;
        }
        const j = nr * grid.cols + nc;
        const dH = Hi - (z[j] + h[j]);
        if (dH <= 0) continue;
        const q = Math.min(k * dt * h[i] * dH, dH / 5);
        out[i * 4 + d] = q; total += q;
      }
      if (total > h[i]) { const sc = h[i] / total; for (let d = 0; d < 4; d++) out[i * 4 + d] *= sc; }
    }
    for (let i = 0; i < N; i++) {
      const c = i % grid.cols, r = Math.floor(i / grid.cols);
      for (let d = 0; d < 4; d++) {
        const q = out[i * 4 + d];
        if (!q) continue;
        h[i] -= q;
        const nr = r + dirs[d][1];
        if (nr < 0) { budget.outflow += q * A; continue; }
        h[nr * grid.cols + c + dirs[d][0]] += q;
      }
    }
  }
  while (next < times.length) { snapshot(times[next]); next++; }
  closeFrames(frames, s.duration);

  const maxErr = Math.max(...errorPts.map((e) => e[1]));
  const warnings = ["الخلايا ١٠٠م لا تكفي لتقدير سرعة الماء على الطرق أو سلامة عبور المركبات."];
  if (maxErr > 0.5) warnings.push(`خطأ ميزانية الحجم بلغ ${maxErr.toFixed(2)}٪، أعلى من التحمل المعلن ٠٫٥٪.`);
  return {
    frames,
    series: [
      { key: "flooded", label: "مساحة مغمورة خارج المجرى (عمق > ٥ سم)", unit: "م²", points: flooded },
      { key: "storage", label: "حجم الماء المخزون", unit: "م³", points: storage },
      { key: "error", label: "خطأ الميزانية", unit: "٪", points: errorPts },
    ],
    warnings,
    ignoredInputs: ["terrain.surfaceRoughnessRelative"],
    diagnostics: {
      "خطوة داخلية (ث)": dt,
      "ماء البداية (م³)": Math.round(initial),
      "الوارد (م³)": Math.round(budget.inflow),
      "المطر (م³)": Math.round(budget.rain),
      "الخارج جنوبًا (م³)": Math.round(budget.outflow),
      "التسرب (م³)": Math.round(budget.infiltration),
      "التصريف (م³)": Math.round(budget.drainage),
      "أقصى خطأ ميزانية (٪)": Number(maxErr.toFixed(3)),
    },
    metric: { label: "عمق الماء", unit: "م" },
    timeOrigin: "hazard-onset",
  };
}

// ---------- chemical: fictional passive tracer, advection + diffusion ----------

export function runTracer(city: City, s: Scenario): EngineOutput {
  const { grid } = city;
  const N = grid.cols * grid.rows;
  const dx = grid.cellSize;
  const p = s.parameters as {
    weather: { windSpeedMetersPerSecond: number; windFromDegrees: number };
    sourceStrengthRelative: number;
    releaseDurationSeconds: number;
  };
  const [u, v] = windVector(p.weather.windSpeedMetersPerSecond, p.weather.windFromDegrees);
  const K = 20; // m²/s, training diffusion coefficient
  const dt = 10;
  const injection = p.sourceStrengthRelative; // relative index units per second
  const src = cellIndexAt(grid, s.x, s.y);

  let c = new Float64Array(N);
  let n = new Float64Array(N);
  let injected = 0, exited = 0;
  const times = frameTimes(s);
  const frames: GridFrame[] = [];
  const inDomain: Array<[number, number]> = [];
  const outPts: Array<[number, number]> = [];
  const peak: Array<[number, number]> = [];

  const snapshot = (t: number) => {
    const values = new Float32Array(N);
    let tot = 0, mx = 0;
    for (let i = 0; i < N; i++) { values[i] = c[i]; tot += c[i]; if (c[i] > mx) mx = c[i]; }
    frames.push({ elapsedSeconds: t, validUntilSeconds: t, coverage: "complete", values });
    inDomain.push([t, tot]); outPts.push([t, exited]); peak.push([t, mx]);
  };

  const at = (col: number, row: number) =>
    col < 0 || row < 0 || col >= grid.cols || row >= grid.rows ? 0 : c[row * grid.cols + col];

  let next = 0;
  for (let t = 0; t <= s.duration; t += dt) {
    if (t >= times[next]) { snapshot(times[next]); next++; if (next >= times.length) break; }
    if (src >= 0 && t < p.releaseDurationSeconds) { c[src] += injection * dt; injected += injection * dt; }
    for (let i = 0; i < N; i++) {
      const col = i % grid.cols, row = Math.floor(i / grid.cols);
      const ci = c[i];
      // first-order upwind advection
      const fx = u > 0 ? u * (ci - at(col - 1, row)) : u * (at(col + 1, row) - ci);
      const fy = v > 0 ? v * (ci - at(col, row - 1)) : v * (at(col, row + 1) - ci);
      const lap = at(col + 1, row) + at(col - 1, row) + at(col, row + 1) + at(col, row - 1) - 4 * ci;
      n[i] = Math.max(0, ci - (dt / dx) * (fx + fy) + ((K * dt) / (dx * dx)) * lap);
    }
    let before = 0, after = 0;
    for (let i = 0; i < N; i++) { before += c[i]; after += n[i]; }
    exited += Math.max(0, before - after); // nothing re-enters from the opposite side
    [c, n] = [n, c];
  }
  while (next < times.length) { snapshot(times[next]); next++; }
  closeFrames(frames, s.duration);

  const last = inDomain[inDomain.length - 1][1];
  const balance = injected > 0 ? (Math.abs(injected - last - exited) / injected) * 100 : 0;
  return {
    frames,
    series: [
      { key: "mass", label: "مجموع المؤشر داخل النطاق", unit: "وحدة نسبية", points: inDomain },
      { key: "exited", label: "المؤشر الخارج من النطاق", unit: "وحدة نسبية", points: outPts },
      { key: "peak", label: "أعلى قيمة خلية", unit: "وحدة نسبية", points: peak },
    ],
    warnings: [
      "متتبع افتراضي فقط: لا مادة حقيقية ولا عتبات سمية. انخفاض المؤشر لا يعني أن المكان آمن صحيًا.",
      "كل المرافق chemicalProtectionCertified=false؛ لا يوصى بأي ملجأ كحماية كيميائية.",
    ],
    ignoredInputs: ["weather.humidityPercent"],
    diagnostics: {
      "خطوة داخلية (ث)": dt,
      "معامل الانتشار (م²/ث)": K,
      "المحقون (وحدة نسبية)": Number(injected.toFixed(1)),
      "الخارج من النطاق": Number(exited.toFixed(1)),
      "فرق الميزانية (٪)": Number(balance.toFixed(3)),
    },
    metric: { label: "مؤشر المتتبع النسبي", unit: "وحدة نسبية" },
    timeOrigin: "hazard-onset",
  };
}

// ---------- earthquake: static academic damage index per building ----------

const VULN = { low: 0, medium: 1, high: 2 } as const;
const COND = { maintained: 0, ordinary: 1, poor: 2 } as const;
const VULN_AR = { low: "هشاشة منخفضة", medium: "هشاشة متوسطة", high: "هشاشة مرتفعة" };
const COND_AR = { maintained: "حالة إنشائية جيدة", ordinary: "حالة إنشائية عادية", poor: "حالة إنشائية سيئة" };

export function classOf(d: number): DamageClass {
  return d < 0.2 ? "none" : d < 0.45 ? "light" : d < 0.7 ? "moderate" : "heavy";
}

export function runQuake(city: City, s: Scenario): EngineOutput {
  const { grid } = city;
  const N = grid.cols * grid.rows;
  const p = s.parameters as { referenceShakingIntensity: number; shakingDurationSeconds: number };
  const intensity = new Float32Array(N);
  for (let i = 0; i < N; i++) intensity[i] = Math.min(12, p.referenceShakingIntensity + 1.5 * (grid.amplification[i] - 1));

  const byId = new Map<string, number>();
  const buildings: BuildingDamage[] = city.buildings.map((b) => {
    const ci = cellIndexAt(grid, b.x, b.y);
    const I = ci >= 0 ? intensity[ci] : NaN;
    const threshold = 9.5 - 1.0 * VULN[b.vuln] - 0.6 * COND[b.cond];
    const d = Number.isFinite(I) ? 1 / (1 + Math.exp(-(I - threshold) * 0.9)) : NaN;
    const cls = Number.isFinite(d) ? classOf(d) : "none";
    byId.set(cls, (byId.get(cls) || 0) + 1);
    const reasons = [
      `شدة محلية مفترضة ${I.toFixed(1)} (EMS-98)`,
      grid.soil[ci] === 1 ? "تربة رسوبية لينة تضخم الاهتزاز" : "تربة متماسكة",
      VULN_AR[b.vuln],
      COND_AR[b.cond],
    ];
    return { buildingId: b.id, localIntensity: I, damageIndex: d, damageClass: cls, reasons };
  });

  const frames: GridFrame[] = frameTimes(s).map((t) => ({ elapsedSeconds: t, validUntilSeconds: t, coverage: "complete", values: intensity }));
  closeFrames(frames, s.duration);
  const heavy = byId.get("heavy") || 0;
  return {
    frames,
    buildings,
    series: [{ key: "heavy", label: "مبانٍ بفئة ضرر كبير", unit: "مبنى", points: frames.map((f) => [f.elapsedSeconds, heavy]) }],
    warnings: [
      "فئة الضرر تدريبية وليست شهادة سلامة هندسية.",
      "لا هزات ارتدادية في هذا الإصدار؛ الضرر ثابت بعد انتهاء الاهتزاز.",
      "المبنى المتضرر لا يعني إغلاق الطريق المجاور تلقائيًا.",
    ],
    ignoredInputs: ["shakingDurationSeconds", "buildings.occupantEstimate", "buildings.floors", "buildings.constructionMaterial"],
    diagnostics: {
      "شدة مرجعية": p.referenceShakingIntensity,
      "بلا ضرر ملحوظ": byId.get("none") || 0,
      "ضرر خفيف": byId.get("light") || 0,
      "ضرر متوسط": byId.get("moderate") || 0,
      "ضرر كبير": heavy,
    },
    metric: { label: "الشدة المحلية المفترضة", unit: "EMS-98" },
    timeOrigin: "after-shaking",
  };
}
