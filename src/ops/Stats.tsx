// Statistics of the training session: reports, decisions, verification (drone against ground),
// incidents and units. Everything is computed from what is stored in this browser.

import { useEffect, useMemo } from "react";
import type { City } from "../data/city";
import { requestRoute } from "../api/client";
import { useStore, isActiveTask, patientCount } from "../store/store";
import { HAZARD, SPECIALTY, fmt } from "../ui/theme";
import { verifyTeams } from "./verification";

const avg = (xs: number[]) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : NaN);
const mins = (s: number) => (Number.isFinite(s) ? `${fmt(Math.round((s / 60) * 10) / 10)} د` : "—");
const pct = (a: number, b: number) => (b ? `${fmt(Math.round((a / b) * 100))}٪` : "—");

function Bars({ rows, unit = "" }: { rows: Array<{ label: string; value: number; color?: string; text?: string }>; unit?: string }) {
  const max = Math.max(1, ...rows.map((r) => r.value));
  return (
    <ul className="bars">
      {rows.map((r) => (
        <li key={r.label}>
          <span className="bars__label">{r.label}</span>
          <span className="bars__track"><span style={{ inlineSize: `${(r.value / max) * 100}%`, background: r.color ?? "#125D66" }} /></span>
          <span className="bars__value">{r.text ?? `${fmt(r.value)}${unit}`}</span>
        </li>
      ))}
    </ul>
  );
}

export function StatsPanel({ city, onClose }: { city: City; onClose: () => void }) {
  const st = useStore.getState();
  const { reports, incidents, tasks, verifications, log } = st;

  useEffect(() => {
    const key = (e: KeyboardEvent) => { if (e.key === "Escape") onClose(); };
    addEventListener("keydown", key);
    return () => removeEventListener("keydown", key);
  }, [onClose]);

  // reports and decisions
  const accepted = reports.filter((r) => r.status === "confirmed" || r.status === "merged").length;
  const rejected = reports.filter((r) => r.status === "rejected").length;
  const pending = reports.filter((r) => r.status === "received" || r.status === "reviewing").length;
  const decidedAt = new Map<string, string>();
  for (const e of log) if (e.kind === "decision" && e.reportId && !decidedAt.has(e.reportId)) decidedAt.set(e.reportId, e.at);
  const decisionSec = reports.filter((r) => decidedAt.has(r.id)).map((r) => (Date.parse(decidedAt.get(r.id)!) - Date.parse(r.receivedAt)) / 1000);

  const types = (["fire", "flood", "chemical", "earthquake"] as const).map((t) => ({
    label: HAZARD[t].label, value: reports.filter((r) => r.incidentType === t).length, color: HAZARD[t].color,
  }));
  const other = reports.filter((r) => r.incidentType === "other").length;
  if (other) types.push({ label: "نوع آخر", value: other, color: "#56656C" });

  // verification: drone against a ground team on the same trip
  const verify = useMemo(() => {
    const teams = new Map(verifyTeams(city).map((t) => [t.id, t]));
    const done = verifications.filter((v) => v.status !== "cancelled");
    const drone = done.filter((v) => v.method === "drone");
    const ground = done.filter((v) => v.method !== "drone");
    const saved = drone.map((v) => {
      const team = teams.get(v.teamId);
      const r = reports.find((x) => x.id === v.reportId);
      if (!team || !r) return NaN;
      const road = requestRoute(city, team.node, r.location, [], 0, 0);
      return road.status === "reachable" ? road.estimatedSeconds - v.route.estimatedSeconds : NaN;
    }).filter(Number.isFinite);
    return {
      drone: drone.length, ground: ground.length,
      droneSec: avg(drone.map((v) => v.route.estimatedSeconds)),
      groundSec: avg(ground.map((v) => v.route.estimatedSeconds)),
      savedSec: avg(saved),
    };
  }, [city, verifications, reports]);

  // incidents
  const open = incidents.filter((i) => i.status !== "closed").length;
  const closed = incidents.length - open;
  const outOfControl = incidents.filter((i) => i.situation?.settled && i.situation.verdict === "out_of_control").length;
  const contained = incidents.filter((i) => i.situation?.settled && i.situation.verdict === "contained").length;
  const firstLog = new Map<string, string>(), closeLog = new Map<string, string>();
  for (const e of log) {
    if (!e.incidentId) continue;
    if (!firstLog.has(e.incidentId)) firstLog.set(e.incidentId, e.at);
    if (e.kind === "status" && e.text.startsWith("أُغلقت")) closeLog.set(e.incidentId, e.at);
  }
  const durations = [...closeLog].filter(([id]) => firstLog.has(id)).map(([id, at]) => (Date.parse(at) - Date.parse(firstLog.get(id)!)) / 1000);

  // injured and hospitals
  const injured = incidents.map((i) => patientCount(st, i)).reduce(
    (a, c) => ({ total: a.total + c.total, atHospital: a.atHospital + c.atHospital, outside: a.outside + c.outside }),
    { total: 0, atHospital: 0, outside: 0 },
  );
  const hospitals = city.facilities.filter((f) => f.kind === "hospital");
  const full = hospitals.filter((f) => f.status === "open" && f.capacity - f.occupancy <= 0).length;

  // units
  const busy = new Set(tasks.filter(isActiveTask).map((t) => t.unitId));
  const local = city.units.filter((u) => !u.station.startsWith("aid"));
  const bySpecialty = (Object.keys(SPECIALTY) as Array<keyof typeof SPECIALTY>).map((k) => ({
    label: SPECIALTY[k].label, value: tasks.filter((t) => city.units.find((u) => u.id === t.unitId)?.specialty === k).length, color: SPECIALTY[k].color,
  }));
  const eta = avg(tasks.filter((t) => t.route.status === "reachable").map((t) => t.route.estimatedSeconds));

  return (
    <div className="modal" role="presentation">
      <section className="modal__box stats" role="dialog" aria-modal="true" aria-labelledby="stats-h">
        <header className="modal__head">
          <h2 id="stats-h">إحصائيات التدريب</h2>
          <button type="button" className="btn btn--ghost btn--small" onClick={onClose} autoFocus>إغلاق</button>
        </header>
        <p className="hint">من البيانات المحفوظة في هذا المتصفح. الأزمنة تقديرية بمقياس الواقع، لا بزمن العرض المسرّع.</p>

        <div className="kpis">
          <div className="kpi"><span className="kpi__v">{fmt(reports.length)}</span><span className="kpi__l">بلاغ</span></div>
          <div className="kpi"><span className="kpi__v">{pct(rejected, accepted + rejected)}</span><span className="kpi__l">بلاغات كاذبة من المحسومة</span></div>
          <div className="kpi"><span className="kpi__v">{mins(avg(decisionSec))}</span><span className="kpi__l">متوسط زمن القرار</span></div>
          <div className="kpi"><span className="kpi__v">{mins(verify.savedSec)}</span><span className="kpi__l">وفّر الدرون بالمتوسط</span></div>
        </div>

        <div className="stats__grid">
          <section>
            <h3>البلاغات</h3>
            <Bars rows={[
              { label: "مقبولة", value: accepted, color: "#2F7D4F" },
              { label: "كاذبة (مرفوضة)", value: rejected, color: "#B3261E" },
              { label: "تنتظر القرار", value: pending, color: "#C98A0B" },
            ]} />
            <h3>حسب نوع الخطر</h3>
            <Bars rows={types} />
          </section>

          <section>
            <h3>التحقق: الدرون مقابل الفريق الميداني</h3>
            <Bars rows={[
              { label: `درون (${fmt(verify.drone)})`, value: Number.isFinite(verify.droneSec) ? verify.droneSec : 0, text: mins(verify.droneSec), color: "#125D66" },
              { label: `فريق ميداني (${fmt(verify.ground)})`, value: Number.isFinite(verify.groundSec) ? verify.groundSec : 0, text: mins(verify.groundSec), color: "#56656C" },
            ]} />
            <p className="hint">متوسط زمن الوصول إلى موقع البلاغ. {Number.isFinite(verify.savedSec)
              ? `لو ذهب فريق بالسيارة بدل الدرون في المهام نفسها لاحتاج ${mins(verify.savedSec)} أكثر بالمتوسط.`
              : "يظهر التوفير بعد أول مهمة درون."}</p>

            <h3>الحوادث</h3>
            <dl className="kv kv--tight">
              <div><dt>مفتوحة / مغلقة</dt><dd>{fmt(open)} / {fmt(closed)}</dd></div>
              <div><dt>آخر تقييم: تحت السيطرة</dt><dd>{fmt(contained)}</dd></div>
              <div><dt>آخر تقييم: خارج السيطرة</dt><dd>{fmt(outOfControl)}</dd></div>
              <div><dt>أوامر إخلاء</dt><dd>{fmt(incidents.filter((i) => i.evacuation).length)}</dd></div>
              <div><dt>دعم من خارج المدينة</dt><dd>{fmt(incidents.filter((i) => i.support).length)}</dd></div>
              <div><dt>حالات كارثة</dt><dd>{fmt(incidents.filter((i) => i.disaster).length)}</dd></div>
              <div><dt>متوسط مدة الحادثة المغلقة</dt><dd>{mins(avg(durations))}</dd></div>
            </dl>
          </section>

          <section>
            <h3>الوحدات</h3>
            <dl className="kv kv--tight">
              <div><dt>وحدات المدينة</dt><dd>{fmt(local.length)}</dd></div>
              <div><dt>وحدات دعم وصلت</dt><dd>{fmt(city.units.length - local.length)}</dd></div>
              <div><dt>مسندة الآن</dt><dd>{fmt(busy.size)} ({pct(busy.size, city.units.length)})</dd></div>
              <div><dt>متوسط زمن الوصول المقدّر</dt><dd>{mins(eta)}</dd></div>
            </dl>
            <h3>المهام حسب الاختصاص</h3>
            <Bars rows={bySpecialty} />

            <h3>المصابون والمشافي</h3>
            <dl className="kv kv--tight">
              <div><dt>المصابون (تقدير)</dt><dd>{fmt(injured.total)}</dd></div>
              <div><dt>نُقلوا إلى مشافي المدينة</dt><dd>{fmt(injured.atHospital)}</dd></div>
              <div><dt>حُوّلوا خارج المدينة</dt><dd>{fmt(injured.outside)}</dd></div>
              <div><dt>مشافٍ ممتلئة</dt><dd>{fmt(full)} من {fmt(hospitals.length)}</dd></div>
            </dl>
            <Bars rows={hospitals.map((f) => ({
              label: f.name, value: f.capacity ? f.occupancy / f.capacity : 0,
              text: `${fmt(f.occupancy)} / ${fmt(f.capacity)}`,
              color: f.capacity - f.occupancy <= 0 ? "#B3261E" : f.occupancy / f.capacity > 0.8 ? "#C98A0B" : "#2F7D4F",
            }))} />
          </section>
        </div>
      </section>
    </div>
  );
}
