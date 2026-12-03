// Incident log and after-action report.
// The log comes from the operations log (store.log): every line about the incident or one of
// its reports, plus the moments field reports came back (derived from the verification trips).
// The report is a printable page: the browser's "print / save as PDF" makes the file.

import { useEffect, useState } from "react";
import type { Incident, LogEntry, Verification } from "../api/contracts";
import type { City } from "../data/city";
import { useStore, patientCount } from "../store/store";
import { HAZARD, INCIDENT_STATUS, SPECIALTY, fmt } from "../ui/theme";
import { DEMO_SPEEDUP, DRONE_ON_SITE_SECONDS, ON_SITE_SECONDS, verifierName } from "./verification";

export interface TimelineLine { at: string; text: string; kind: LogEntry["kind"]; by?: string }

/** When a team's (or drone's) field report came back, on the wall clock. */
export function fieldReportAt(v: Verification): number {
  const look = v.method === "drone" ? DRONE_ON_SITE_SECONDS : ON_SITE_SECONDS;
  return Date.parse(v.dispatchedAt) + (v.route.estimatedSeconds / DEMO_SPEEDUP + look) * 1000;
}

export function incidentTimeline(log: LogEntry[], verifications: Verification[], inc: Incident, now = Date.now()): TimelineLine[] {
  const reports = new Set(inc.reportIds);
  const lines: TimelineLine[] = log
    .filter((e) => e.incidentId === inc.id || (e.reportId && reports.has(e.reportId)))
    .map((e) => ({ at: e.at, text: e.text, kind: e.kind, by: e.by }));
  for (const v of verifications) {
    if (!reports.has(v.reportId) || v.status === "cancelled") continue;
    const t = fieldReportAt(v);
    if (t <= now) lines.push({ at: new Date(t).toISOString(), kind: "verify", text: `وصل تقرير التحقق من ${verifierName(v)}.` });
  }
  return lines.sort((a, b) => a.at.localeCompare(b.at));
}

const time = (iso: string) => new Date(iso).toLocaleTimeString("ar-SY", { hour: "2-digit", minute: "2-digit", second: "2-digit" });
const date = (iso: string) => new Date(iso).toLocaleDateString("ar-SY", { year: "numeric", month: "long", day: "numeric" });
const span = (ms: number) => {
  const m = Math.max(0, Math.round(ms / 60000));
  return m < 60 ? `${fmt(m)} دقيقة` : `${fmt(Math.floor(m / 60))} ساعة و${fmt(m % 60)} دقيقة`;
};

const KIND: Record<LogEntry["kind"], string> = {
  report: "بلاغ", verify: "تحقق", decision: "قرار", run: "حساب", situation: "تقييم", alert: "تنبيه", unit: "وحدات", support: "دعم", status: "حالة",
};

/** The incident's log in its panel: the latest lines, all of them on request. */
export function IncidentLog({ inc }: { inc: Incident }) {
  const log = useStore((s) => s.log);
  const verifications = useStore((s) => s.verifications);
  const [all, setAll] = useState(false);
  const lines = incidentTimeline(log, verifications, inc);
  if (!lines.length) return <p className="hint">لا أحداث مسجلة بعد. السجل يبدأ من هذه النسخة.</p>;
  const shown = all ? lines : lines.slice(-6);
  return (
    <>
      <ol className="logx">
        {shown.map((l, i) => (
          <li key={`${l.at}-${i}`}>
            <time dateTime={l.at}>{time(l.at)}</time>
            <span className={`logx__kind logx__kind--${l.kind}`}>{KIND[l.kind]}</span>
            <span>{l.text}{l.by && l.by !== "إرسال تلقائي" ? <small className="hint"> · {l.by}</small> : null}</span>
          </li>
        ))}
      </ol>
      {lines.length > 6 && <button type="button" className="link" onClick={() => setAll(!all)}>{all ? "عرض آخر الأحداث فقط" : `عرض كل الأحداث (${fmt(lines.length)})`}</button>}
    </>
  );
}

/** Printable after-action report for one incident. */
export function AfterActionReport({ city, inc, onClose }: { city: City; inc: Incident; onClose: () => void }) {
  const st = useStore.getState();
  const { log, verifications, reports, tasks } = st;
  const injured = patientCount(st, inc);
  const beds = Object.entries(inc.casualties?.atHospital ?? {});
  const fullNow = city.facilities.filter((f) => f.kind === "hospital" && f.status === "open" && f.capacity - f.occupancy <= 0);
  const lines = incidentTimeline(log, verifications, inc);
  const mine = reports.filter((r) => inc.reportIds.includes(r.id));
  const vers = verifications.filter((v) => inc.reportIds.includes(v.reportId) && v.status !== "cancelled");
  const myTasks = tasks.filter((t) => t.incidentId === inc.id);
  const start = lines[0]?.at ?? inc.verifiedAt ?? new Date().toISOString();
  const closedAt = inc.status === "closed" ? [...lines].reverse().find((l) => l.kind === "status" && l.text.startsWith("أُغلقت"))?.at : undefined;
  const firstReport = mine.map((r) => r.receivedAt).sort()[0];
  const accepted = lines.find((l) => l.kind === "decision")?.at ?? inc.verifiedAt ?? undefined;
  const firstUnit = lines.find((l) => l.kind === "unit")?.at;
  const sit = inc.situation;

  useEffect(() => {
    const prev = document.title;
    document.title = `تقرير ما بعد الحادثة ${inc.incidentNumber}`;
    const key = (e: KeyboardEvent) => { if (e.key === "Escape") onClose(); };
    addEventListener("keydown", key);
    return () => { document.title = prev; removeEventListener("keydown", key); };
  }, [inc.incidentNumber, onClose]);

  return (
    <div className="modal aar-wrap" role="presentation">
      <article className="modal__box aar" role="dialog" aria-modal="true" aria-labelledby="aar-h">
        <header className="modal__head no-print">
          <span className="hint">للحفظ كملف PDF اختر «حفظ بتنسيق PDF» في نافذة الطباعة.</span>
          <span className="row-actions">
            <button type="button" className="btn btn--primary btn--small" onClick={() => print()}>طباعة / حفظ PDF</button>
            <button type="button" className="btn btn--ghost btn--small" onClick={onClose}>إغلاق</button>
          </span>
        </header>

        <h1 id="aar-h">تقرير ما بعد الحادثة {inc.incidentNumber}</h1>
        <p className="aar__sub">{HAZARD[inc.incidentType].label} · {inc.title} · {date(start)}</p>
        <p className="aar__note">محاكاة أكاديمية، بيانات افتراضية لمدينة تدريب. ليست سجلًا لحادثة حقيقية.</p>

        <h2>الملخص</h2>
        <dl className="kv">
          <div><dt>الحالة</dt><dd>{INCIDENT_STATUS[inc.status]}</dd></div>
          <div><dt>المدة</dt><dd>{span((closedAt ? Date.parse(closedAt) : Date.now()) - Date.parse(firstReport ?? start))}{closedAt ? "" : " حتى الآن"}</dd></div>
          <div><dt>البلاغات</dt><dd>{fmt(mine.length)}</dd></div>
          <div><dt>من البلاغ إلى القرار</dt><dd>{firstReport && accepted ? span(Date.parse(accepted) - Date.parse(firstReport)) : "—"}</dd></div>
          <div><dt>من القرار إلى أول وحدة</dt><dd>{accepted && firstUnit ? span(Date.parse(firstUnit) - Date.parse(accepted)) : "—"}</dd></div>
          <div><dt>التحقق</dt><dd>{vers.length ? vers.map((v) => `${verifierName(v)} (${fmt(Math.max(1, Math.round(v.route.estimatedSeconds / 60)))} د)`).join("، ") : inc.incidentType === "earthquake" ? "مقياس الاهتزاز في المركز" : "—"}</dd></div>
          <div><dt>آخر تقييم للوضع</dt><dd>{sit?.settled ? `${sit.verdict === "contained" ? "تحت السيطرة" : "خارج نطاق السيطرة"}${sit.round > 1 ? ` بعد ${fmt(sit.round - 1)} إعادة تقييم` : ""}` : "—"}</dd></div>
          <div><dt>التصعيد</dt><dd>{[
            inc.evacuation && `إخلاء ${fmt(inc.evacuation.radiusM)} م${inc.evacuation.widened ? " (موسّع)" : ""}`,
            inc.broadcast && "تنبيه زلزال لكل المستخدمين",
            inc.support && `دعم ${inc.support.level === "regional" ? "إقليمي" : "وطني"} ${fmt(inc.support.units)} وحدة`,
            inc.disaster && "حالة كارثة",
          ].filter(Boolean).join("، ") || "لا تصعيد"}</dd></div>
          <div><dt>انتهاء الخطر</dt><dd>{inc.allClear ? `أُعلن ${time(inc.allClear.issuedAt)}` : "لم يُعلن"}</dd></div>
        </dl>

        <h2>المصابون والمشافي</h2>
        {injured.total ? (
          <>
            <p>
              قُدّر عدد المصابين بـ{fmt(injured.total)}: نُقل {fmt(injured.atHospital)} إلى مشافي المدينة
              {injured.outside ? `، وحُوّل ${fmt(injured.outside)} إلى مشافٍ خارج المدينة` : ""}
              {injured.total - injured.placed > 0 ? `، وبقي ${fmt(injured.total - injured.placed)} دون نقل` : ""}.
              {fullNow.length ? ` امتلأ ${fullNow.map((f) => f.name).join(" و")}.` : ""}
            </p>
            {beds.length > 0 && (
              <table className="aar__table">
                <thead><tr><th>المشفى</th><th>مصابو الحادثة</th><th>الإشغال الآن</th></tr></thead>
                <tbody>
                  {beds.map(([id, n]) => {
                    const f = city.facilities.find((x) => x.id === id);
                    return <tr key={id}><td>{f?.name ?? id}</td><td>{fmt(n)}</td><td>{f ? `${fmt(f.occupancy)} / ${fmt(f.capacity)}` : "—"}</td></tr>;
                  })}
                </tbody>
              </table>
            )}
          </>
        ) : <p>لا تقدير للمصابين (لم يُشغّل الحساب ولم تذكر البلاغات مصابين).</p>}

        <h2>الوحدات ({fmt(myTasks.length)})</h2>
        {myTasks.length ? (
          <table className="aar__table">
            <thead><tr><th>الوحدة</th><th>الاختصاص</th><th>المسافة</th><th>الوصول التقديري</th></tr></thead>
            <tbody>
              {myTasks.map((t) => {
                const u = city.units.find((x) => x.id === t.unitId);
                return (
                  <tr key={t.id}>
                    <td>{u?.name ?? t.unitId}</td>
                    <td>{u ? SPECIALTY[u.specialty].label : "—"}</td>
                    <td>{t.route.status === "reachable" ? `${fmt(Math.round(t.route.lengthMeters / 100) / 10)} كم` : "تعذّر الوصول"}</td>
                    <td>{t.route.status === "reachable" ? `${fmt(Math.max(1, Math.round(t.route.estimatedSeconds / 60)))} د` : "—"}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        ) : <p>لم تُسند وحدات.</p>}

        <h2>الخط الزمني</h2>
        {lines.length ? (
          <table className="aar__table">
            <thead><tr><th>الوقت</th><th>النوع</th><th>الحدث</th><th>بواسطة</th></tr></thead>
            <tbody>
              {lines.map((l, i) => (
                <tr key={`${l.at}-${i}`}><td>{time(l.at)}</td><td>{KIND[l.kind]}</td><td>{l.text}</td><td>{l.by ?? "النظام"}</td></tr>
              ))}
            </tbody>
          </table>
        ) : <p>لا أحداث مسجلة.</p>}
      </article>
    </div>
  );
}
