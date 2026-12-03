// The side panel: whatever is selected on the map or in the queue.

import { useEffect, useMemo, useState } from "react";
import { useShallow } from "zustand/react/shallow";
import type { City, HazardType } from "../data/city";
import type { Closure, FacilityAssessment, FacilityState, Incident, Report, Task } from "../api/contracts";
import { useStore, activeRun, busyTeams, closuresIn, elapsedNow, facilityStateOf, isActiveTask, patientCount, taskProgress } from "../store/store";
import { activeIncident, closedRoadIds, scenarioOf, useAssessment } from "../store/derived";
import { useSession } from "../auth/session";
import { DEMO_SPEEDUP, METHOD, fieldReport, methodFor, phaseOf, teamTrip, useNow, verifierName, verifyTeams } from "./verification";
import { SeismicDecision } from "./QuakeDecision";
import { AfterActionReport, IncidentLog } from "./AfterAction";
import { QUAKE_ALERT } from "./seismic";
import { MAX_EVACUATION_M, PROCESSING_SECONDS, REGIONAL_SUPPORT, localUnits, situationReport } from "./situation";
import { requestRoute } from "../api/client";
import { MOCK_MODEL_VERSION } from "../api/mock/engines";
import {
  CLASS, DAMAGE, FACILITY, FACILITY_STATUS, HAZARD, INCIDENT_FLOW, INCIDENT_STATUS, REPORT_STATUS, SPECIALTY, SPECIALTY_FOR, TASK_STATUS,
  ago, clock, fmt, fmt1,
} from "../ui/theme";
import { HazardIcon } from "../ui/icons";

const km = (m: number) => (m >= 1000 ? `${fmt1(m / 1000)} كم` : `${fmt(m)} م`);
const minutes = (s: number) => `${clock(s)} د`;

function Section({ title, children, aside }: { title: string; children: React.ReactNode; aside?: React.ReactNode }) {
  return (
    <section className="sec">
      <header className="sec__head"><h3>{title}</h3>{aside}</header>
      {children}
    </section>
  );
}

// ---------------------------------------------------------------- incident

function IncidentPanel({ city, inc }: { city: City; inc: Incident }) {
  const run = useStore(activeRun);
  const isActive = useStore((s) => s.activeIncidentId === inc.id);
  const reports = useStore((s) => s.reports);
  const tasks = useStore((s) => s.tasks);
  const { startRun, setActiveIncident, setIncidentStatus, declareAllClear } = useStore.getState();
  const templates = city.scenarios.filter((s) => s.type === inc.incidentType);
  const [template, setTemplate] = useState(inc.scenarioId ?? templates[0]?.id ?? "");
  const linked = reports.filter((r) => r.incidentId === inc.id);
  const step = INCIDENT_FLOW.indexOf(inc.status);
  const myTasks = tasks.filter((t) => t.incidentId === inc.id);

  const nextAction: Partial<Record<Incident["status"], { to: Incident["status"]; label: string }>> = {
    assigned: { to: "in_progress", label: "بدء المعالجة" },
    in_progress: { to: "contained", label: "تحت السيطرة" },
    contained: { to: "closed", label: "إغلاق الحادثة" },
  };
  const next = nextAction[inc.status];
  const working = myTasks.filter(isActiveTask).length;
  // asked on the page, not with window.confirm: some browsers block that dialog silently
  const [askClose, setAskClose] = useState(false);
  const [aar, setAar] = useState(false);
  const close = () => { setIncidentStatus(inc.id, "closed"); setAskClose(false); };

  return (
    <>
      <header className="detail__head" style={{ ["--hz" as string]: HAZARD[inc.incidentType].color }}>
        <span className="detail__icon"><HazardIcon type={inc.incidentType} size={22} /></span>
        <div>
          <p className="detail__kicker">{inc.incidentNumber}، {HAZARD[inc.incidentType].label}</p>
          <h2>{inc.title}</h2>
          <p className="detail__meta">الموقع المحلي {fmt(inc.location[0])}، {fmt(inc.location[1])} م · {linked.length ? `${fmt(linked.length)} بلاغ مرتبط` : "بلا بلاغات"}</p>
        </div>
      </header>

      <ol className="stepper" aria-label="حالة الحادثة">
        {INCIDENT_FLOW.map((st, i) => (
          <li key={st} className={i < step ? "is-done" : i === step ? "is-now" : ""} aria-current={i === step ? "step" : undefined}>
            {INCIDENT_STATUS[st]}
          </li>
        ))}
      </ol>
      {inc.status !== "closed" && (
        <div className="row-actions">
          {next && next.to !== "closed" && <button type="button" className="btn" onClick={() => setIncidentStatus(inc.id, next.to)}>{next.label}</button>}
          {!askClose && <button type="button" className={`btn ${inc.status === "contained" ? "btn--primary" : "btn--danger"}`} onClick={() => setAskClose(true)}>إغلاق الحادثة</button>}
        </div>
      )}
      {inc.status !== "closed" && askClose && (
        <div className="ask" role="alertdialog" aria-labelledby={`ask-${inc.id}`}>
          <p id={`ask-${inc.id}`}>إغلاق الحادثة {inc.incidentNumber}؟{working ? ` ستعود ${fmt(working)} وحدة مسندة متاحة لحوادث أخرى.` : ""}{inc.evacuation ? " ويُلغى أمر الإخلاء." : ""}</p>
          <div className="row-actions">
            <button type="button" className="btn btn--danger" onClick={close} autoFocus>تأكيد الإغلاق</button>
            <button type="button" className="btn btn--ghost" onClick={() => setAskClose(false)}>تراجع</button>
          </div>
        </div>
      )}
      {inc.status === "closed" && <p className="hint">الحادثة مغلقة، وأُعيدت وحداتها متاحة.</p>}
      {(inc.broadcast || inc.evacuation || inc.disaster) && inc.status !== "closed" && !inc.allClear && (
        <div className="row-actions">
          <button type="button" className="btn btn--good" onClick={() => declareAllClear(inc.id)}>إعلان انتهاء الخطر للمواطنين</button>
        </div>
      )}
      {inc.allClear && <p className="hint">أُعلن انتهاء الخطر للمواطنين {ago(inc.allClear.issuedAt)}، وتوقفت التنبيهات.</p>}
      {inc.broadcast && inc.status !== "closed" && !inc.allClear && (
        <div className="broadcast" role="status">
          <p><strong>أُرسل «{QUAKE_ALERT.title}» لكل مستخدمي تطبيق المواطن</strong> {ago(inc.broadcast.issuedAt)}.</p>
          <p className="hint">الزلزال يشمل كامل المدينة؛ يبقى التنبيه ظاهرًا عند الجميع حتى إغلاق الحادثة.</p>
        </div>
      )}

      {!isActive && (
        <div className="row-actions">
          <button type="button" className="btn btn--primary" onClick={() => setActiveIncident(inc.id)}>عرض هذه الحادثة على الخريطة</button>
        </div>
      )}

      {isActive && (
        <>
          <Section title="حساب الخطر">
            {!run && (
              <div className="form-row">
                <label htmlFor="tpl">قالب السيناريو</label>
                <select id="tpl" value={template} onChange={(e) => setTemplate(e.target.value)}>
                  {templates.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
                </select>
                <p className="hint">يُثبت الطلب نسخة الخريطة والمدخلات قبل البدء. تغيير الإعدادات ينشئ تشغيلًا جديدًا ولا يمحو السابق.</p>
                <button type="button" className="btn btn--primary" disabled={!template} onClick={() => startRun(inc.id, template, true)}>تشغيل الحساب</button>
              </div>
            )}
            {run && <RunSummary />}
          </Section>
          {run?.status === "finished" && <SituationSection city={city} inc={inc} />}
          {run?.status === "finished" && <CasualtySection city={city} inc={inc} />}
          {run?.status === "finished" && <AssessmentSection city={city} />}
          <DispatchSection city={city} inc={inc} />
        </>
      )}

      {!isActive && myTasks.length > 0 && <p className="hint">{fmt(myTasks.length)} مهمة مسندة لهذه الحادثة.</p>}

      <Section
        title="سجل الأحداث"
        aside={<button type="button" className={`btn btn--small ${inc.status === "closed" ? "btn--primary" : ""}`} onClick={() => setAar(true)}>تقرير ما بعد الحادثة</button>}
      >
        <IncidentLog inc={inc} />
      </Section>
      {aar && <AfterActionReport city={city} inc={inc} onClose={() => setAar(false)} />}
    </>
  );
}

/**
 * The injured: the estimate from the calculation (or the reports, if more), how many the
 * ambulances took to which hospital, and what is left. A full hospital takes no more patients
 * and drops out of the guidance; the rest go to the next nearest, then outside the city.
 */
function CasualtySection({ city, inc }: { city: City; inc: Incident }) {
  const count = useStore(useShallow((s) => patientCount(s, inc)));
  const tasks = useStore((s) => s.tasks);
  const { transportPatients, transferOutside } = useStore.getState();
  const left = Math.max(0, count.total - count.placed);
  const ambulances = tasks
    .filter((t) => t.incidentId === inc.id && isActiveTask(t))
    .map((t) => city.units.find((u) => u.id === t.unitId))
    .filter((u) => u && u.specialty === "ambulance");
  const seats = ambulances.reduce((n, u) => n + (u?.patientCapacity ?? 0), 0);
  const hospitals = city.facilities.filter((f) => f.kind === "hospital");
  const freeBeds = hospitals.filter((f) => f.status === "open").reduce((n, f) => n + Math.max(0, f.capacity - f.occupancy), 0);
  const mine = inc.casualties?.atHospital ?? {};
  if (!count.total) return null;
  return (
    <Section title="المصابون والمشافي">
      <dl className="kv kv--tight">
        <div><dt>المصابون (تقدير)</dt><dd><strong>{fmt(count.total)}</strong></dd></div>
        <div><dt>نُقلوا إلى مشافي المدينة</dt><dd>{fmt(count.atHospital)}</dd></div>
        {count.outside > 0 && <div><dt>حُوّلوا خارج المدينة</dt><dd>{fmt(count.outside)}</dd></div>}
        <div><dt>ينتظرون النقل</dt><dd>{fmt(left)}</dd></div>
        <div><dt>أسرّة شاغرة في المدينة</dt><dd>{fmt(freeBeds)}</dd></div>
      </dl>
      <p className="hint">التقدير نسبة من السكان في المباني المتضررة حسب نوع الخطر، ولا يقل عن عدد المصابين في البلاغات.</p>

      {hospitals.length > 0 && (
        <table className="aar__table casualty__table">
          <thead><tr><th>المشفى</th><th>من هذه الحادثة</th><th>الإشغال</th><th>الحالة</th></tr></thead>
          <tbody>
            {hospitals.map((f) => {
              const free = Math.max(0, f.capacity - f.occupancy);
              const state = f.status !== "open" ? (FACILITY_STATUS[f.status]?.label ?? "مغلق") : free === 0 ? "ممتلئ، غير متاح" : `${fmt(free)} سرير شاغر`;
              return (
                <tr key={f.id} className={f.status !== "open" || free === 0 ? "is-full" : ""}>
                  <td>{f.name}</td>
                  <td>{mine[f.id] ? fmt(mine[f.id]) : "—"}</td>
                  <td>{fmt(f.occupancy)} / {fmt(f.capacity)}</td>
                  <td>{state}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      )}

      {inc.status !== "closed" && left > 0 && (
        <>
          {ambulances.length === 0
            ? <p className="hint">لا إسعاف مسند لهذه الحادثة بعد: أسند سيارة إسعاف من «إسناد الوحدات» لنقل المصابين.</p>
            : <p className="hint">{fmt(ambulances.length)} سيارة إسعاف تتسع لـ{fmt(seats)} مصاب في الرحلة: نحو {fmt(Math.ceil(left / Math.max(1, seats)))} رحلة لنقل الباقين.</p>}
          <div className="row-actions">
            {freeBeds > 0 && (
              <button type="button" className="btn btn--primary" disabled={!ambulances.length} onClick={() => transportPatients(inc.id)}>نقل المصابين إلى المشافي</button>
            )}
            {freeBeds === 0 && (
              <>
                <p className="hint">امتلأت كل مشافي المدينة.</p>
                <button type="button" className="btn btn--danger" onClick={() => transferOutside(inc.id)}>تحويل المتبقين ({fmt(left)}) إلى مشافٍ خارج المدينة</button>
              </>
            )}
          </div>
        </>
      )}
      {left === 0 && <p className="hint">كل المصابين المقدّرين لهذه الحادثة لهم أسرّة.</p>}
    </Section>
  );
}

/** "Processing" while the teams work, then the report: under control or out of control. */
function SituationSection({ city, inc }: { city: City; inc: Incident }) {
  const run = useStore(activeRun)!;
  const sit = inc.situation?.runId === run.runId ? inc.situation : undefined;
  const now = useNow(500, !!sit && !sit.settled);
  const { assessSituation, settleSituation } = useStore.getState();
  const left = sit ? Math.max(0, Math.ceil((Date.parse(sit.readyAt) - now) / 1000)) : 0;
  useEffect(() => { if (sit && !sit.settled && left === 0) settleSituation(inc.id); }, [sit, left, inc.id, settleSituation]);

  if (!sit) {
    if (inc.status === "closed") return null;
    return (
      <Section title="تقرير الوضع">
        <p className="hint">لم يصدر تقرير وضع لهذا الحساب بعد.</p>
        <button type="button" className="btn" onClick={() => assessSituation(inc.id)}>إصدار تقرير الوضع</button>
      </Section>
    );
  }
  if (!sit.settled && left > 0) {
    const done = 1 - left / PROCESSING_SECONDS;
    return (
      <Section title="تقرير الوضع">
        <p><span className="chip" style={{ ["--c" as string]: "#C98A0B" }}>قيد المعالجة</span></p>
        <div className="cap"><div className="cap__bar"><span style={{ inlineSize: `${Math.min(100, done * 100)}%` }} /></div></div>
        <p className="hint" aria-live="polite">الفرق تعمل في الموقع وتجمع المعطيات. يصدر تقرير الوضع بعد {fmt(left)} ث.</p>
      </Section>
    );
  }
  const rep = situationReport(city, run, { units: sit.units, round: sit.round, support: sit.support });
  const ok = rep.verdict === "contained";
  return (
    <Section title="تقرير الوضع">
      <div className={`field-report ${ok ? "is-contained" : "is-ok"}`} role="status">
        <p className="field-report__verdict">
          <span className="chip" style={{ ["--c" as string]: ok ? "#2F7D4F" : "#B3261E" }}>{rep.title}</span>
          {sit.round > 1 && <span className="hint">إعادة تقييم رقم {fmt(sit.round - 1)}</span>}
        </p>
        <ul>{rep.lines.map((l) => <li key={l}>{l}</li>)}</ul>
        {rep.reasons.length > 0 && (
          <>
            <p><strong>لماذا خارج السيطرة:</strong></p>
            <ul>{rep.reasons.map((l) => <li key={l}>{l}</li>)}</ul>
          </>
        )}
        <p className="field-report__rec"><strong>التوصية:</strong> {rep.recommendation}</p>
      </div>
      {ok && inc.status === "contained" && <p className="hint">انتقلت الحادثة إلى «تحت السيطرة».</p>}
      {!ok && inc.status !== "closed" && <OutOfControlActions inc={inc} need={rep.unitsNeeded} />}
    </Section>
  );
}

/**
 * What the room can do about an out-of-control incident, stage by stage. Each stage opens when
 * a re-evaluation after the previous one still finds the situation out of control.
 */
function OutOfControlActions({ inc, need }: { inc: Incident; need: number }) {
  const working = useStore((s) => s.tasks.filter((t) => t.incidentId === inc.id && isActiveTask(t)).length);
  const city = useStore((s) => s.city)!;
  const a = useAssessment();
  const { orderEvacuation, widenEvacuation, dispatchSuggested, assessSituation, requestSupport, declareDisaster } = useStore.getState();
  const [note, setNote] = useState("");
  const excluded = a?.excludedRoadIds ?? [];
  const sit = inc.situation!;
  const local = localUnits(city, inc.incidentType);
  const missing = Math.max(0, need - working);
  const send = () => {
    const n = dispatchSuggested(inc.id, need, excluded);
    setNote(n ? `أُرسلت ${fmt(n)} وحدة.` : "لا توجد وحدات مناسبة متاحة في المدينة يمكنها الوصول الآن.");
  };
  // stage 2 opens after a re-evaluation without outside support; stage 3 after one with regional support
  const stage2 = sit.round > 1 || !!inc.support;
  const stage3 = (sit.round > 1 && sit.support === "regional") || !!inc.disaster;
  return (
    <div className="ooc">
      <p className="hint">الحادثة صُعّدت إلى خطورة عالية وباقية «قيد المعالجة».</p>

      <h4 className="ooc__stage">المرحلة ١: استجابة المدينة</h4>
      <ol className="ooc__steps">
        {inc.broadcast ? (
          <li><p><strong>تنبيه الزلزال وصل لكل المستخدمين</strong>: الخروج من البيوت بعد توقف الاهتزاز والوقوف في مكان مكشوف بعيدًا عن المباني.</p></li>
        ) : <li>
          {inc.evacuation
            ? <p><strong>{inc.evacuation.widened ? "وُسّع أمر الإخلاء" : "صدر أمر الإخلاء"}</strong> ضمن {fmt(inc.evacuation.radiusM)} م من الحادثة {ago(inc.evacuation.issuedAt)}. يظهر تنبيه للمواطنين داخل هذه المسافة.</p>
            : <><p>أمر إخلاء للمواطنين القريبين من الحادثة.</p><button type="button" className="btn btn--danger btn--small" onClick={() => orderEvacuation(inc.id)}>إصدار أمر إخلاء</button></>}
        </li>}
        <li>
          <p>الوحدات العاملة: {fmt(working)} من {fmt(need)} مطلوبة · وحدات المدينة المناسبة {fmt(local)}.</p>
          {missing > 0
            ? <button type="button" className="btn btn--primary btn--small" onClick={send}>إرسال الوحدات المقترحة ({fmt(missing)})</button>
            : <p className="hint">عدد الوحدات كافٍ.</p>}
          {note && <p className="hint" role="status">{note}</p>}
        </li>
      </ol>

      {stage2 && (
        <>
          <h4 className="ooc__stage">المرحلة ٢: دعم من خارج المدينة</h4>
          <ol className="ooc__steps">
            <li>
              {inc.support
                ? <p><strong>وصل طلب الدعم:</strong> {fmt(inc.support.units)} وحدة من خارج المدينة تدخل من أقرب مدخل وتتجه إلى الحادثة.</p>
                : <><p>{need > local ? `وحدات المدينة لا تكفي (المطلوب ${fmt(need)}، المتاح في المدينة ${fmt(local)}).` : "الوحدات العاملة لا تكفي بعد."}</p>
                    <button type="button" className="btn btn--primary btn--small" disabled={missing === 0} onClick={() => requestSupport(inc.id, "regional", excluded)}>
                      طلب دعم من خارج المدينة ({fmt(Math.min(REGIONAL_SUPPORT, missing))} وحدات)
                    </button></>}
            </li>
            {inc.evacuation && (
              <li>
                {inc.evacuation.widened
                  ? <p>منطقة الإخلاء موسّعة إلى {fmt(inc.evacuation.radiusM)} م.</p>
                  : <><p>توسيع منطقة الإخلاء مرة ونصف، ويصل التنبيه إلى مواطنين جدد.</p>
                      <button type="button" className="btn btn--danger btn--small" disabled={inc.evacuation.radiusM >= MAX_EVACUATION_M} onClick={() => widenEvacuation(inc.id)}>توسيع الإخلاء</button></>}
              </li>
            )}
          </ol>
        </>
      )}

      {stage3 && (
        <>
          <h4 className="ooc__stage">المرحلة ٣: حالة كارثة</h4>
          <ol className="ooc__steps">
            <li>
              {inc.disaster
                ? <p><strong>أُعلنت حالة كارثة</strong> {ago(inc.disaster.declaredAt)}. وصل تنبيه عام إلى كل مستخدمي تطبيق المواطن، وطُلب دعم وطني للوحدات الناقصة.</p>
                : <><p>حتى مع الدعم الإقليمي لم تتحقق السيطرة. إعلان حالة كارثة يرسل تنبيهًا عامًا لكل المواطنين في المدينة ويطلب دعمًا وطنيًا ({fmt(missing)} وحدة).</p>
                    <button type="button" className="btn btn--danger btn--small" onClick={() => declareDisaster(inc.id, excluded)}>إعلان حالة كارثة</button></>}
            </li>
          </ol>
        </>
      )}

      <div className="ooc__again">
        <p className="hint">بعد كل خطوة، أعد التقييم ليحسب الوحدات العاملة.</p>
        <button type="button" className="btn btn--small" onClick={() => assessSituation(inc.id, true)}>إعادة تقييم الوضع</button>
      </div>
    </div>
  );
}

function RunSummary() {
  const run = useStore(activeRun)!;
  const [open, setOpen] = useState(false);
  const statusText = { ready: "مثبت، بانتظار الحساب", running: "قيد الحساب", finished: "مكتمل", failed: "فشل" }[run.status];
  return (
    <div className="run">
      <dl className="kv">
        <div><dt>الحالة</dt><dd><span className={`dot dot--${run.status}`} />{statusText}</dd></div>
        <div><dt>النموذج</dt><dd>{run.modelVersion === MOCK_MODEL_VERSION ? "محرك بديل للواجهة، ليس محرك الخادم" : run.modelVersion}</dd></div>
        <div><dt>الدقة</dt><dd>خلايا {fmt(run.resolutionMeters)} م</dd></div>
        <div><dt>المعايرة</dt><dd>غير معايرة، تقديرات تدريبية</dd></div>
        <div><dt>المؤشر</dt><dd>{run.metric.label} ({run.metric.unit})</dd></div>
      </dl>
      {run.warnings.length > 0 && (
        <ul className="warnings">
          {run.warnings.map((w) => <li key={w}>{w}</li>)}
        </ul>
      )}
      <button type="button" className="link" aria-expanded={open} onClick={() => setOpen(!open)}>
        {open ? "إخفاء التشخيصات" : "عرض التشخيصات والمدخلات غير المستخدمة"}
      </button>
      {open && (
        <div className="diag">
          <dl className="kv kv--tight">
            {Object.entries(run.diagnostics).map(([k, v]) => (
              <div key={k}><dt>{k}</dt><dd>{typeof v === "number" ? fmt1(v) : v}</dd></div>
            ))}
          </dl>
          {run.ignoredInputs.length > 0 && (
            <p className="hint">مدخلات محفوظة غير مستخدمة في هذا النموذج: <bdi>{run.ignoredInputs.join("، ")}</bdi></p>
          )}
          <p className="hint">معرف التشغيل <bdi>{run.runId}</bdi> · بصمة المدخلات <bdi>{run.inputsSha256}</bdi></p>
        </div>
      )}
    </div>
  );
}

function AssessmentSection({ city }: { city: City }) {
  const a = useAssessment();
  const windowMinutes = useStore((s) => s.windowMinutes);
  const setWindow = useStore((s) => s.setWindow);
  const select = useStore((s) => s.select);
  if (!a) return null;
  const counts = { not_flagged: 0, review: 0, excluded: 0 };
  a.facilities.forEach((f) => counts[f.classification]++);
  const rows = a.facilities
    .map((f) => ({ f, fac: city.facilities.find((x) => x.id === f.facilityId)! }))
    .filter((r) => r.fac.kind !== "station")
    .sort((x, y) => ({ excluded: 0, review: 1, not_flagged: 2 })[x.f.classification] - ({ excluded: 0, review: 1, not_flagged: 2 })[y.f.classification]);

  return (
    <Section
      title="المرافق والطرق"
      aside={
        <label className="inline-select">
          <span>النافذة</span>
          <select value={windowMinutes} onChange={(e) => setWindow(Number(e.target.value))}>
            {[5, 10, 20, 30].map((m) => <option key={m} value={m}>{fmt(m)} دقائق</option>)}
          </select>
        </label>
      }
    >
      <p className="hint">من ت+{clock(a.fromSeconds)} إلى ت+{clock(a.toSeconds)}. الطريق أو المرفق المتأثر في أي لحظة من النافذة يُستبعد طوالها.</p>
      <div className="class-bar" role="img" aria-label={`${counts.excluded} مستبعد، ${counts.review} للمراجعة، ${counts.not_flagged} غير معلّم`}>
        {(["excluded", "review", "not_flagged"] as const).map((k) => counts[k] > 0 && (
          <span key={k} style={{ flexGrow: counts[k], background: CLASS[k].color }} title={CLASS[k].label} />
        ))}
      </div>
      <p className="hint">طرق مستبعدة {fmt(a.excludedRoadIds.length)} · للمراجعة {fmt(a.reviewRoadIds.length)} من {fmt(city.roads.length)}</p>
      <ul className="fac-list">
        {rows.map(({ f, fac }) => (
          <li key={fac.id}>
            <button type="button" onClick={() => select({ kind: "facility", id: fac.id })}>
              <span className="chip" style={{ ["--c" as string]: CLASS[f.classification].color }}>{CLASS[f.classification].label}</span>
              <span className="fac-list__name">{fac.name}</span>
              <span className="fac-list__cap">{fac.status === "open" ? `${fmt(f.remainingCapacity)} ${FACILITY[fac.kind].unit} متاح` : "غير متاح"}</span>
            </button>
          </li>
        ))}
      </ul>
      <p className="hint">«غير معلّم» يعني أن النموذج لم يرصد تأثرًا ضمن النافذة، وليس أن المكان آمن.</p>
    </Section>
  );
}

function DispatchSection({ city, inc }: { city: City; inc: Incident }) {
  const tasks = useStore((s) => s.tasks);
  const elapsed = useStore(elapsedNow);
  const windowMinutes = useStore((s) => s.windowMinutes);
  const a = useAssessment();
  const { assignUnit, setTaskStatus, select } = useStore.getState();
  const busy = new Set(tasks.filter(isActiveTask).map((t) => t.unitId));
  const wanted = SPECIALTY_FOR[inc.incidentType as HazardType];
  // without a finished run there is no hazard assessment, but closures still apply
  const closedNow = useStore((s) => closedRoadIds(s, inc, elapsedNow(s), elapsedNow(s) + s.windowMinutes * 60).join(","));
  const excluded = useMemo(() => a?.excludedRoadIds ?? (closedNow ? closedNow.split(",") : []), [a, closedNow]);

  const candidates = useMemo(() => {
    return city.units
      .filter((u) => wanted.includes(u.specialty) && !busy.has(u.id))
      .map((u) => ({ u, r: requestRoute(city, u.node, inc.location, excluded, elapsed, windowMinutes * 60) }))
      .sort((x, y) =>
        wanted.indexOf(x.u.specialty) - wanted.indexOf(y.u.specialty) ||
        (x.r.status === "reachable" ? x.r.estimatedSeconds : 1e9) - (y.r.status === "reachable" ? y.r.estimatedSeconds : 1e9));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [city, inc.location, excluded, elapsed, windowMinutes, tasks]);

  const mine = tasks.filter((t) => t.incidentId === inc.id);

  return (
    <Section title="إسناد الوحدات">
      {mine.length > 0 && (
        <ul className="tasks">
          {mine.map((t) => <TaskRow key={t.id} city={city} t={t} elapsed={elapsed} onCancel={() => setTaskStatus(t.id, "cancelled")} />)}
        </ul>
      )}
      {candidates.length === 0 && <p className="hint">لا توجد وحدات متاحة من الاختصاصات المناسبة.</p>}
      <ul className="units">
        {candidates.slice(0, 7).map(({ u, r }) => (
          <li key={u.id}>
            <span className="unit-badge" style={{ ["--c" as string]: SPECIALTY[u.specialty].color }}>{SPECIALTY[u.specialty].label}</span>
            <button type="button" className="units__name link" onClick={() => select({ kind: "unit", id: u.id })}>{u.name}</button>
            {r.status === "reachable"
              ? <span className="units__eta">{km(r.lengthMeters)} · {minutes(r.estimatedSeconds)}</span>
              : <span className="units__eta units__eta--bad" title={r.reason}>تعذّر الوصول</span>}
            <button type="button" className="btn btn--small" disabled={r.status !== "reachable"} onClick={() => assignUnit(inc.id, u.id, excluded)}>إسناد</button>
          </li>
        ))}
      </ul>
      <p className="hint">زمن تقديري بحد ٣٠ كم/س على شبكة الطرق، بلا زحام، ويتجنب الطرق المستبعدة والمغلقة خلال النافذة. ليس ضمانًا لوقت الوصول.</p>
    </Section>
  );
}

function TaskRow({ city, t, elapsed, onCancel }: { city: City; t: Task; elapsed: number; onCancel: () => void }) {
  const u = city.units.find((x) => x.id === t.unitId)!;
  const pr = taskProgress(t, elapsed);
  const active = isActiveTask(t);
  let status = TASK_STATUS[t.status];
  if (t.status === "en_route" && pr.arrived) status = TASK_STATUS.on_site;
  if (t.status === "en_route" && elapsed < t.assignedElapsedSeconds) status = "أُسندت لاحقًا في الخط الزمني";
  const left = Math.max(0, t.route.estimatedSeconds - Math.max(0, elapsed - t.assignedElapsedSeconds));
  return (
    <li className={active ? "" : "is-off"}>
      <span className="unit-badge" style={{ ["--c" as string]: SPECIALTY[u.specialty].color }}>{SPECIALTY[u.specialty].label}</span>
      <span className="tasks__name">{u.name}</span>
      <span className="tasks__status">{status}{active && t.route.status === "reachable" && !pr.arrived && elapsed >= t.assignedElapsedSeconds ? `، متبقٍ ${minutes(left)}` : ""}</span>
      {active && <button type="button" className="link" onClick={onCancel}>إلغاء</button>}
      {t.route.status === "unreachable" && <span className="tasks__why">{t.route.reason}</span>}
    </li>
  );
}

// ---------------------------------------------------------------- report

function VerificationSection({ city, r }: { city: City; r: Report }) {
  const verifications = useStore((s) => s.verifications);
  const closedNow = useStore((s) => closedRoadIds(s, undefined, elapsedNow(s), elapsedNow(s) + s.windowMinutes * 60).join(","));
  const { dispatchVerification, cancelVerification, confirmReport, rejectReport } = useStore.getState();
  const user = useSession((s) => s.user);
  const v = verifications.find((x) => x.reportId === r.id && x.status === "active");
  // tick while any team is out, so teams show up as free again when they finish
  const now = useNow(1000, verifications.some((x) => x.status === "active"));
  const open = r.status === "received" || r.status === "reviewing";

  const busy = busyTeams(verifications, now);
  const teams = useMemo(() => {
    const ex = closedNow ? closedNow.split(",") : [];
    return verifyTeams(city)
      .map((t) => ({ t, route: teamTrip(city, t, r.location, r.incidentType, ex) }))
      .sort((a, b) => (a.route.status === "reachable" ? a.route.estimatedSeconds : 1e9) - (b.route.status === "reachable" ? b.route.estimatedSeconds : 1e9));
  }, [city, r.location, r.incidentType, closedNow]);
  const free = teams.filter(({ t }) => !busy.has(t.id));
  const method = methodFor(r.incidentType);

  if (!v) {
    if (!open) return null;
    return (
      <Section title="التحقق الميداني">
        <p className="hint">{method === "drone"
          ? "بلاغ حريق أو فيضان: يرسل فريق التحقق درونًا بدل الذهاب بنفسه. الدرون يطير مباشرة إلى الموقع ويصوّره، فيصل التقرير أسرع. القرار يبقى لغرفة العمليات."
          : r.incidentType === "chemical"
            ? "بلاغ تسرب كيميائي: يجب أن يذهب الفريق ميدانيًا ليقيس ويتأكد، ولا تكفي الصور. القرار يبقى لغرفة العمليات."
            : "أرسل فريق تحقق إلى موقع البلاغ. يعاين الفريق المكان ويرسل تقريرًا مختصرًا، والقرار يبقى لغرفة العمليات."}</p>
        {free.length === 0 && <p className="hint">كل فرق التحقق في مهام الآن.</p>}
        <ul className="units">
          {free.slice(0, 3).map(({ t, route }, i) => (
            <li key={t.id}>
              <span className="unit-badge" style={{ ["--c" as string]: "#125D66" }}>{method === "drone" ? "درون" : "ميداني"}</span>
              <span className="units__name">{method === "drone" ? `درون ${t.name}` : t.name}<small className="hint"> · {t.station}</small></span>
              {route.status === "reachable"
                ? <span className="units__eta">{km(route.lengthMeters)} · {minutes(route.estimatedSeconds)}</span>
                : <span className="units__eta units__eta--bad" title={route.reason}>تعذّر الوصول</span>}
              <button type="button" className={`btn btn--small ${i === 0 ? "btn--primary" : ""}`} disabled={route.status !== "reachable"}
                onClick={() => dispatchVerification(r.id, t.id, closedNow ? closedNow.split(",") : [], user?.name)}>
                {i === 0 ? (method === "drone" ? "إرسال الدرون الأقرب" : "إرسال الأقرب") : "إرسال"}
              </button>
            </li>
          ))}
        </ul>
      </Section>
    );
  }

  const ph = phaseOf(v, now);
  if (ph.phase === "en_route" || ph.phase === "on_site") {
    return (
      <Section title="التحقق الميداني" aside={<button type="button" className="link" onClick={() => cancelVerification(v.id)}>إلغاء</button>}>
        <p><strong>{verifierName(v)}</strong>: {ph.phase === "en_route" ? METHOD[v.method ?? "ground"].going : METHOD[v.method ?? "ground"].there}</p>
        <div className="cap"><div className="cap__bar"><span style={{ inlineSize: `${ph.phase === "en_route" ? ph.fraction * 100 : 100}%` }} /></div></div>
        <p className="hint">
          {ph.phase === "en_route"
            ? `${v.method === "drone" ? "تصل" : "يصل"} خلال ${fmt(ph.secondsLeft)} ث في العرض (${km(v.route.lengthMeters)}${v.method === "drone" ? " طيرانًا مباشرًا" : ""}، نحو ${minutes(v.route.estimatedSeconds)} في الواقع؛ الوقت مسرّع ×${fmt(DEMO_SPEEDUP)}).`
            : `التقرير خلال ${fmt(ph.secondsLeft)} ث.`}
        </p>
      </Section>
    );
  }

  const fr = fieldReport(city, r, v);
  const ok = fr.verdict === "confirmed";
  const accept = () => confirmReport(r.id, fr.suggestedType);
  const reject = () => rejectReport(r.id, `بلاغ كاذب: ${fr.lines[1]}`);
  return (
    <Section title="تقرير فريق التحقق">
      <div className={`field-report ${ok ? "is-ok" : "is-false"}`}>
        <p className="field-report__verdict">
          <span className="chip" style={{ ["--c" as string]: ok ? "#B3261E" : "#56656C" }}>{ok ? "مؤكد ميدانيًا" : "لم يُرصد شيء"}</span>
          <strong>{fr.title}</strong>
          <span className="hint">{verifierName(v)}</span>
        </p>
        <ul>{fr.lines.map((l) => <li key={l}>{l}</li>)}</ul>
        <p className="field-report__rec"><strong>توصية الفريق:</strong> {fr.recommendation}</p>
      </div>
      {open ? (
        <div className="row-actions">
          {ok ? <>
            <button type="button" className="btn btn--primary" onClick={accept}>قبول وإنشاء حادثة {HAZARD[fr.suggestedType].label}</button>
            <button type="button" className="btn btn--danger" onClick={reject}>رفض كبلاغ كاذب</button>
          </> : <>
            <button type="button" className="btn btn--danger" onClick={reject}>رفض كبلاغ كاذب</button>
            <button type="button" className="btn" onClick={accept}>قبول رغم ذلك</button>
          </>}
        </div>
      ) : <p className="hint">القرار: {REPORT_STATUS[r.status]}.</p>}
    </Section>
  );
}

function ReportPanel({ city, r }: { city: City; r: Report }) {
  const incidents = useStore((s) => s.incidents);
  const { reviewReport, rejectReport, confirmReport, attachToIncident } = useStore.getState();
  const [type, setType] = useState<HazardType>(r.incidentType === "other" ? "fire" : r.incidentType);
  const [reason, setReason] = useState("");
  const nearby = incidents.filter((i) => i.status !== "closed" && Math.hypot(i.location[0] - r.location[0], i.location[1] - r.location[1]) < 800);
  const open = r.status === "received" || r.status === "reviewing";
  return (
    <>
      <header className="detail__head" style={{ ["--hz" as string]: r.incidentType === "other" ? "#56656C" : HAZARD[r.incidentType].color }}>
        <span className="detail__icon"><HazardIcon type={r.incidentType} size={22} /></span>
        <div>
          <p className="detail__kicker">بلاغ <bdi>{r.trackingCode}</bdi>، {ago(r.receivedAt)}</p>
          <h2>{r.incidentType === "other" ? "نوع آخر" : HAZARD[r.incidentType].label}</h2>
          <p className="detail__meta">{REPORT_STATUS[r.status]} · مصابون تقديريًا {fmt(r.estimatedInjured)}</p>
        </div>
      </header>
      <blockquote className="quote">{r.description || "بلا ملاحظات."}</blockquote>
      <p className="hint">الموقع المحلي {fmt(r.location[0])}، {fmt(r.location[1])} م. البلاغ يحدد موضع الملاحظة فقط، ولا يُستخدم كمصدر لمعاملات النموذج.</p>
      {r.incidentType === "earthquake"
        ? open && <Section title="مقياس الاهتزاز"><SeismicDecision r={r} /></Section>
        : <VerificationSection city={city} r={r} />}

      {open && (
        <Section title="قرار يدوي">
          {r.status === "received" && <button type="button" className="btn" onClick={() => reviewReport(r.id)}>بدء التحقق</button>}
          <div className="form-row">
            <label htmlFor="ctype">نوع الحادثة المؤكد</label>
            <select id="ctype" value={type} onChange={(e) => setType(e.target.value as HazardType)}>
              {(Object.keys(HAZARD) as HazardType[]).map((k) => <option key={k} value={k}>{HAZARD[k].label}</option>)}
            </select>
            <button type="button" className="btn btn--primary" onClick={() => confirmReport(r.id, type)}>تأكيد وإنشاء حادثة</button>
          </div>
          {nearby.length > 0 && (
            <div className="form-row">
              <p className="hint">حوادث مفتوحة ضمن ٨٠٠ م:</p>
              {nearby.map((i) => (
                <button key={i.id} type="button" className="btn btn--ghost" onClick={() => attachToIncident(r.id, i.id)}>
                  دمج مع {i.incidentNumber}: {i.title}
                </button>
              ))}
            </div>
          )}
          <div className="form-row">
            <label htmlFor="rj">سبب الرفض</label>
            <input id="rj" value={reason} onChange={(e) => setReason(e.target.value)} placeholder="مثال: بلاغ مكرر أو خارج نطاق المدينة" />
            <button type="button" className="btn btn--danger" disabled={!reason.trim()} onClick={() => rejectReport(r.id, reason.trim())}>رفض البلاغ</button>
          </div>
        </Section>
      )}
      {r.status === "rejected" && <p className="hint">رُفض: {r.rejectReason}</p>}
    </>
  );
}

// ---------------------------------------------------------------- facility / unit / building

function FacilityPanel({ city, id }: { city: City; id: string }) {
  const f = city.facilities.find((x) => x.id === id)!;
  const a = useAssessment();
  const fa: FacilityAssessment | undefined = a?.facilities.find((x) => x.facilityId === id);
  const caps = f.capabilities;
  const capList = [
    caps.medicalCare && "رعاية طبية", caps.shelter && "إيواء", caps.decontamination && "إزالة تلوث (قدرة افتراضية)",
    caps.backupPower && "طاقة احتياطية",
  ].filter(Boolean) as string[];
  return (
    <>
      <header className="detail__head" style={{ ["--hz" as string]: "#125D66" }}>
        <div>
          <p className="detail__kicker">{FACILITY[f.kind].label}، منشأة خيالية</p>
          <h2>{f.name}</h2>
          <p className="detail__meta">المدخل عند <bdi>{f.entrance}</bdi> عبر رابط وصول {fmt(f.accessDistance)} م سيرًا</p>
        </div>
      </header>
      {f.kind === "station" ? null : <FacilityStateSection id={id} kind={f.kind} />}
      {fa && (
        <Section title="التقييم ضمن النافذة">
          <p><span className="chip" style={{ ["--c" as string]: CLASS[fa.classification].color }}>{CLASS[fa.classification].label}</span> {CLASS[fa.classification].hint}</p>
          <ul className="reasons">{fa.reasons.map((x) => <li key={x}>{x}</li>)}</ul>
        </Section>
      )}
      <Section title="التجهيزات">
        <p>{capList.length ? capList.join("، ") : "لا تجهيزات مسجلة"}</p>
        <p className="hint">حماية كيميائية معتمدة: لا. هشاشة زلزالية: {({ low: "منخفضة", medium: "متوسطة", high: "مرتفعة" })[f.vuln]}.</p>
      </Section>
    </>
  );
}

function FacilityStateSection({ id, kind }: { id: string; kind: "hospital" | "shelter" }) {
  const st = useStore(useShallow((s) => facilityStateOf(s, id))); // a fresh object when not edited yet
  const [editing, setEditing] = useState(false);
  const unit = FACILITY[kind].unit;
  const used = st.occupiedCount + st.reservedCount;
  const free = Math.max(0, st.effectiveCapacity - used);
  const pct = (n: number) => `${st.effectiveCapacity ? (n / st.effectiveCapacity) * 100 : 0}%`;
  return (
    <Section
      title="الحالة والسعة"
      aside={!editing && <button type="button" className="btn btn--small" onClick={() => setEditing(true)}>تعديل</button>}
    >
      {editing ? <FacilityForm id={id} st={st} unit={unit} onDone={() => setEditing(false)} /> : (
        <>
          <p><span className="chip" style={{ ["--c" as string]: FACILITY_STATUS[st.status].color }}>{FACILITY_STATUS[st.status].label}</span></p>
          <div className="cap">
            <div className="cap__bar cap__bar--split">
              <span style={{ inlineSize: pct(st.occupiedCount) }} />
              <span className="is-reserved" style={{ inlineSize: pct(st.reservedCount) }} />
            </div>
            <p>{fmt(st.occupiedCount)} مشغول · {fmt(st.reservedCount)} محجوز · {fmt(free)} متاح من {fmt(st.effectiveCapacity)} {unit}</p>
          </div>
          {st.status === "closed" && st.closedByIncident && <p className="hint">أُغلق تلقائيًا لأنه في منطقة حادثة مؤكدة، ويعود مفتوحًا عند إغلاق الحادثة.</p>}
          {st.status !== "open" && <p className="hint">المرفق غير المفتوح لا يُقترح في التقييم ولا في إرشاد المواطن.</p>}
          {st.version > 1 && <p className="hint">عُدّل {fmt(st.version - 1)} مرة من غرفة العمليات.</p>}
        </>
      )}
    </Section>
  );
}

function FacilityForm({ id, st, unit, onDone }: { id: string; st: FacilityState; unit: string; onDone: () => void }) {
  const updateFacility = useStore((s) => s.updateFacility);
  const [status, setStatus] = useState(st.status);
  const [cap, setCap] = useState(String(st.effectiveCapacity));
  const [occ, setOcc] = useState(String(st.occupiedCount));
  const [res, setRes] = useState(String(st.reservedCount));
  const [error, setError] = useState("");
  const num = (v: string) => (v.trim() === "" ? NaN : Number(v));
  const save = () => {
    const e = updateFacility(id, { status, effectiveCapacity: num(cap), occupiedCount: num(occ), reservedCount: num(res) });
    if (e) setError(e); else onDone();
  };
  const field = (label: string, v: string, set: (v: string) => void, k: string) => (
    <label className="ops-field" htmlFor={`fac-${k}`}>
      <span>{label}</span>
      <input id={`fac-${k}`} type="number" inputMode="numeric" min={0} step={1} value={v} onChange={(e) => set(e.target.value)} />
      <small>{unit}</small>
    </label>
  );
  return (
    <form className="ops-form" onSubmit={(e) => { e.preventDefault(); save(); }} noValidate>
      <fieldset className="seg" aria-label="حالة المرفق">
        {(["open", "limited", "closed"] as const).map((k) => (
          <label key={k} className={status === k ? "is-on" : ""}>
            <input type="radio" name="fac-status" value={k} checked={status === k} onChange={() => setStatus(k)} />
            {FACILITY_STATUS[k].label}
          </label>
        ))}
      </fieldset>
      {field("السعة الفعلية", cap, setCap, "cap")}
      {field("مشغول", occ, setOcc, "occ")}
      {field("محجوز", res, setRes, "res")}
      {error && <p className="form-error" role="alert">{error}</p>}
      <div className="ops-form__actions">
        <button type="submit" className="btn btn--primary btn--small">حفظ</button>
        <button type="button" className="btn btn--ghost btn--small" onClick={onDone}>إلغاء</button>
      </div>
    </form>
  );
}

// ---------------------------------------------------------------- road and closures

const tPlus = (sec: number | null) => (sec === null ? "بلا نهاية مخططة" : `ت+${clock(sec)}`);

function ClosureRow({ c, city }: { c: Closure; city: City }) {
  const cancelClosure = useStore((s) => s.cancelClosure);
  const select = useStore((s) => s.select);
  const road = city.roads.find((r) => r.id === c.roadId);
  return (
    <li className="closure">
      <button type="button" className="link" onClick={() => select({ kind: "road", id: c.roadId })}>{road?.name || c.roadId}</button>
      <span className="closure__when">من {tPlus(c.validFromSeconds)} إلى {tPlus(c.validToSeconds)}</span>
      <span className="closure__why">{c.reason}{c.createdBy ? ` — ${c.createdBy}` : ""}</span>
      <button type="button" className="btn btn--small btn--ghost" onClick={() => cancelClosure(c.id)}>إعادة الفتح</button>
    </li>
  );
}

function ClosureForm({ roadId }: { roadId: string }) {
  const addClosure = useStore((s) => s.addClosure);
  const elapsed = useStore(elapsedNow);
  const user = useSession((s) => s.user);
  const startMin = Math.floor(elapsed / 60);
  const [reason, setReason] = useState("");
  const [from, setFrom] = useState(String(startMin));
  const [open, setOpen] = useState(true);
  const [to, setTo] = useState(String(startMin + 30));
  const [error, setError] = useState("");
  const save = () => {
    const f = Number(from), t = Number(to);
    if (!reason.trim()) return setError("اكتب سبب الإغلاق.");
    if (reason.trim().length > 1000) return setError("السبب أطول من ١٠٠٠ حرف.");
    if (from.trim() === "" || !Number.isInteger(f) || f < 0) return setError("بداية الإغلاق عدد دقائق صحيح من صفر فأكثر.");
    if (!open && (to.trim() === "" || !Number.isInteger(t) || t <= f)) return setError("نهاية الإغلاق يجب أن تكون بعد بدايته.");
    setError("");
    addClosure({ roadId, reason, validFromSeconds: f * 60, validToSeconds: open ? null : t * 60, createdBy: user?.name });
    setReason("");
  };
  return (
    <form className="ops-form" onSubmit={(e) => { e.preventDefault(); save(); }} noValidate>
      <label className="ops-field ops-field--wide" htmlFor="clo-reason">
        <span>السبب</span>
        <input id="clo-reason" value={reason} maxLength={1000} onChange={(e) => setReason(e.target.value)} placeholder="مثل: أنقاض، أو مسار مخصص للإسعاف" />
      </label>
      <label className="ops-field" htmlFor="clo-from">
        <span>يبدأ عند ت+</span>
        <input id="clo-from" type="number" inputMode="numeric" min={0} step={1} value={from} onChange={(e) => setFrom(e.target.value)} />
        <small>دقيقة</small>
      </label>
      <label className="check">
        <input type="checkbox" checked={open} onChange={(e) => setOpen(e.target.checked)} />
        بلا نهاية مخططة
      </label>
      {!open && (
        <label className="ops-field" htmlFor="clo-to">
          <span>ينتهي عند ت+</span>
          <input id="clo-to" type="number" inputMode="numeric" min={0} step={1} value={to} onChange={(e) => setTo(e.target.value)} />
          <small>دقيقة</small>
        </label>
      )}
      {error && <p className="form-error" role="alert">{error}</p>}
      <div className="ops-form__actions">
        <button type="submit" className="btn btn--primary btn--small">إغلاق الطريق</button>
      </div>
      <p className="hint">الوقت من بدء الخطر في المحاكاة. الطريق المغلق في أي لحظة من نافذة التقييم يُستبعد من مسارات الوحدات وإرشاد المواطن طوال النافذة.</p>
    </form>
  );
}

function RoadPanel({ city, id }: { city: City; id: string }) {
  const r = city.roads.find((x) => x.id === id)!;
  const closures = useStore((s) => s.closures);
  const inScenario = useStore((s) => scenarioOf(s.city, activeIncident(s))?.blockedRoads.includes(id) ?? false);
  const mine = closures.filter((c) => c.roadId === id && c.status === "active");
  return (
    <>
      <header className="detail__head" style={{ ["--hz" as string]: "#56656C" }}>
        <div>
          <p className="detail__kicker">طريق {r.cls === "primary" ? "رئيسي" : "فرعي"}، {r.oneWay ? "باتجاه واحد" : "باتجاهين"}</p>
          <h2>{r.name || r.id}</h2>
          <p className="detail__meta">{km(r.length)} · عرض {fmt(r.width)} م · حد السرعة {fmt(r.speed)} كم/س</p>
        </div>
      </header>
      {inScenario && (
        <Section title="إغلاق من السيناريو">
          <p className="hint">سيناريو الحادثة النشطة يغلق هذا الطريق. هذا من مدخلات التجربة ولا يُعدَّل من هنا.</p>
        </Section>
      )}
      <Section title="الإغلاقات">
        {mine.length ? <ul className="closures">{mine.map((c) => <ClosureRow key={c.id} c={c} city={city} />)}</ul>
          : <p className="hint">لا إغلاق من غرفة العمليات على هذا الطريق.</p>}
      </Section>
      <Section title="إغلاق جديد"><ClosureForm key={id} roadId={id} /></Section>
    </>
  );
}

function UnitPanel({ city, id }: { city: City; id: string }) {
  const u = city.units.find((x) => x.id === id)!;
  const allTasks = useStore((s) => s.tasks);
  const tasks = allTasks.filter((t) => t.unitId === id);
  const station = city.facilities.find((f) => f.id === u.station);
  const active = tasks.find(isActiveTask);
  const capLabels: Record<string, string> = {
    fireSuppression: "إطفاء", medicalTransport: "نقل طبي", debrisRescue: "إنقاذ من الأنقاض", waterRescue: "إنقاذ مائي", hazardousMaterialResponse: "مواد خطرة",
  };
  return (
    <>
      <header className="detail__head" style={{ ["--hz" as string]: SPECIALTY[u.specialty].color }}>
        <div>
          <p className="detail__kicker">وحدة {SPECIALTY[u.specialty].label}</p>
          <h2>{u.name}</h2>
          <p className="detail__meta">{fmt(u.crew)} أفراد · {station ? `المركز: ${station.name}` : u.station === "aid-national" ? "دعم وطني من خارج المدينة" : "دعم إقليمي من خارج المدينة"}</p>
        </div>
      </header>
      <Section title="الحالة">
        <p>{active ? `مسندة: ${TASK_STATUS[active.status]}` : "متاحة في المركز"}</p>
      </Section>
      <Section title="القدرات التدريبية">
        <p>{Object.entries(u.capabilities).filter(([, v]) => v).map(([k]) => capLabels[k] ?? k).join("، ") || "—"}</p>
        {u.patientCapacity > 0 && <p className="hint">تتسع لـ{fmt(u.patientCapacity)} مصاب.</p>}
      </Section>
    </>
  );
}

function BuildingPanel({ city, id }: { city: City; id: string }) {
  const b = city.buildings.find((x) => x.id === id)!;
  const run = useStore(activeRun);
  const d = run?.buildings?.find((x) => x.buildingId === id);
  const uses: Record<string, string> = { residential: "سكني", commercial: "تجاري", industrial: "صناعي" };
  return (
    <>
      <header className="detail__head" style={{ ["--hz" as string]: d ? DAMAGE[d.damageClass].color : "#56656C" }}>
        <div>
          <p className="detail__kicker">مبنى {uses[b.use] ?? b.use}، خصائص افتراضية</p>
          <h2>{d ? DAMAGE[d.damageClass].label : "مبنى"}</h2>
          <p className="detail__meta">{fmt(b.floors)} طوابق · إشغال تقديري {fmt(b.occ)}</p>
        </div>
      </header>
      {d && (
        <Section title="أسباب التقدير">
          <p>مؤشر ضرر نسبي {fmt1(d.damageIndex * 100)} من ١٠٠</p>
          <ul className="reasons">{d.reasons.map((x) => <li key={x}>{x}</li>)}</ul>
          <p className="hint">فئة تدريبية وليست شهادة سلامة هندسية. لا يُحسب عدد ضحايا من الإشغال.</p>
        </Section>
      )}
    </>
  );
}

// ---------------------------------------------------------------- overview

function ClosuresOverview({ city }: { city: City }) {
  const closures = useStore((s) => s.closures);
  const elapsed = useStore(elapsedNow);
  const active = closures.filter((c) => c.status === "active");
  const now = new Set(closuresIn(active, elapsed, elapsed).map((c) => c.id));
  return (
    <Section title="إغلاقات الطرق" aside={<span className="hint">{fmt(now.size)} سارٍ الآن</span>}>
      {active.length ? <ul className="closures">{active.map((c) => <ClosureRow key={c.id} c={c} city={city} />)}</ul>
        : <p className="hint">لا إغلاقات من غرفة العمليات. انقر على طريق في الخريطة لإغلاقه.</p>}
    </Section>
  );
}

function FacilitiesOverview({ city }: { city: City }) {
  const select = useStore((s) => s.select);
  const states = useStore((s) => s.facilityStates);
  const rows = city.facilities.filter((f) => f.kind !== "station");
  return (
    <Section title="المشافي والملاجئ">
      <ul className="fac-list">
        {rows.map((f) => {
          const st = FACILITY_STATUS[f.status] ?? FACILITY_STATUS.closed;
          return (
            <li key={f.id}>
              <button type="button" onClick={() => select({ kind: "facility", id: f.id })}>
                <span className="chip" style={{ ["--c" as string]: st.color }}>{st.label}</span>
                <span className="fac-list__name">{f.name}{states[f.id]?.closedByIncident && f.status === "closed" ? " · منطقة حادثة" : states[f.id] ? " · معدّل" : ""}</span>
                <span className="fac-list__cap">{f.status === "open" && f.capacity - f.occupancy > 0 ? `${fmt(f.capacity - f.occupancy)} ${FACILITY[f.kind].unit} متاح` : f.status === "open" ? "ممتلئ، غير متاح" : "غير متاح"}</span>
              </button>
            </li>
          );
        })}
      </ul>
    </Section>
  );
}

function Overview({ city }: { city: City }) {
  const tasks = useStore((s) => s.tasks);
  const busy = new Set(tasks.filter(isActiveTask).map((t) => t.unitId));
  const select = useStore((s) => s.select);
  return (
    <>
      <header className="detail__head"><div><h2>الموارد</h2><p className="detail__meta">اختر عنصرًا على الخريطة أو في القائمة لعرض تفاصيله. انقر على طريق لإغلاقه.</p></div></header>
      <ClosuresOverview city={city} />
      <FacilitiesOverview city={city} />
      <Section title="الوحدات">
        <ul className="units">
          {city.units.map((u) => (
            <li key={u.id}>
              <span className="unit-badge" style={{ ["--c" as string]: SPECIALTY[u.specialty].color }}>{SPECIALTY[u.specialty].label}</span>
              <button type="button" className="units__name link" onClick={() => select({ kind: "unit", id: u.id })}>{u.name}</button>
              <span className="units__eta">{busy.has(u.id) ? "مسندة" : "متاحة"}</span>
            </li>
          ))}
        </ul>
      </Section>
    </>
  );
}

export function Detail({ city }: { city: City }) {
  const sel = useStore((s) => s.selection);
  const incidents = useStore((s) => s.incidents);
  const reports = useStore((s) => s.reports);
  const select = useStore((s) => s.select);
  let body: React.ReactNode = <Overview city={city} />;
  if (sel?.kind === "incident") { const inc = incidents.find((i) => i.id === sel.id); if (inc) body = <IncidentPanel key={inc.id} city={city} inc={inc} />; }
  if (sel?.kind === "report") { const r = reports.find((x) => x.id === sel.id); if (r) body = <ReportPanel key={r.id} city={city} r={r} />; }
  if (sel?.kind === "facility") body = <FacilityPanel city={city} id={sel.id} />;
  if (sel?.kind === "unit") body = <UnitPanel city={city} id={sel.id} />;
  if (sel?.kind === "building") body = <BuildingPanel city={city} id={sel.id} />;
  if (sel?.kind === "road" && city.roads.some((r) => r.id === sel.id)) body = <RoadPanel key={sel.id} city={city} id={sel.id} />;
  return (
    <aside className="detail" aria-label="التفاصيل">
      {sel && <button type="button" className="detail__close link" onClick={() => select(null)}>عرض الموارد</button>}
      {body}
    </aside>
  );
}
