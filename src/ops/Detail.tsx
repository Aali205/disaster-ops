// The side panel: whatever is selected on the map or in the queue.

import { useMemo, useState } from "react";
import type { City, HazardType } from "../data/city";
import type { FacilityAssessment, Incident, Report, Task } from "../api/contracts";
import { useStore, activeRun, elapsedNow, isActiveTask, taskProgress } from "../store/store";
import { useAssessment } from "../store/derived";
import { requestRoute } from "../api/client";
import { MOCK_MODEL_VERSION } from "../api/mock/engines";
import {
  CLASS, DAMAGE, FACILITY, HAZARD, INCIDENT_FLOW, INCIDENT_STATUS, REPORT_STATUS, SPECIALTY, SPECIALTY_FOR, TASK_STATUS,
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
  const { startRun, setActiveIncident, setIncidentStatus } = useStore.getState();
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
      {next && (
        <div className="row-actions">
          <button type="button" className="btn" onClick={() => setIncidentStatus(inc.id, next.to)}>{next.label}</button>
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
                <button type="button" className="btn btn--primary" disabled={!template} onClick={() => startRun(inc.id, template)}>تشغيل الحساب</button>
              </div>
            )}
            {run && <RunSummary />}
          </Section>
          {run?.status === "finished" && <AssessmentSection city={city} />}
          <DispatchSection city={city} inc={inc} />
        </>
      )}

      {!isActive && myTasks.length > 0 && <p className="hint">{fmt(myTasks.length)} مهمة مسندة لهذه الحادثة.</p>}
    </>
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
              <span className="fac-list__cap">{fmt(f.remainingCapacity)} {FACILITY[fac.kind].unit} متاح</span>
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
  const excluded = useMemo(() => a?.excludedRoadIds ?? [], [a]);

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

function ReportPanel({ r }: { r: Report }) {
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

      {open && (
        <Section title="مراجعة البلاغ">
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
  const used = f.occupancy;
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
      <Section title="السعة">
        <div className="cap">
          <div className="cap__bar"><span style={{ inlineSize: `${(used / f.capacity) * 100}%` }} /></div>
          <p>{fmt(used)} مشغول من {fmt(f.capacity)} {FACILITY[f.kind].unit} · {fmt(f.capacity - used)} متاح</p>
        </div>
        <p className="hint">السعة لا تُحجز تلقائيًا من هذه الشاشة.</p>
      </Section>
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
          <p className="detail__meta">{fmt(u.crew)} أفراد · المركز: {station?.name}</p>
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

function Overview({ city }: { city: City }) {
  const tasks = useStore((s) => s.tasks);
  const busy = new Set(tasks.filter(isActiveTask).map((t) => t.unitId));
  const select = useStore((s) => s.select);
  return (
    <>
      <header className="detail__head"><div><h2>الموارد</h2><p className="detail__meta">اختر عنصرًا على الخريطة أو في القائمة لعرض تفاصيله.</p></div></header>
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
  if (sel?.kind === "report") { const r = reports.find((x) => x.id === sel.id); if (r) body = <ReportPanel key={r.id} r={r} />; }
  if (sel?.kind === "facility") body = <FacilityPanel city={city} id={sel.id} />;
  if (sel?.kind === "unit") body = <UnitPanel city={city} id={sel.id} />;
  if (sel?.kind === "building") body = <BuildingPanel city={city} id={sel.id} />;
  return (
    <aside className="detail" aria-label="التفاصيل">
      {sel && <button type="button" className="detail__close link" onClick={() => select(null)}>عرض الموارد</button>}
      {body}
    </aside>
  );
}
