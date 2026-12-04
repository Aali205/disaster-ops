import { useEffect, useState } from "react";
import type { City } from "../data/city";
import { useStore, activeRun, elapsedNow } from "../store/store";
import { activeIncident } from "../store/derived";
import { MapView } from "../map/MapView";
import { Timeline } from "./Timeline";
import { Detail } from "./Detail";
import { C, CLASS, DAMAGE, HAZARD, REPORT_STATUS, ago, clock, fmt } from "../ui/theme";
import { HazardIcon } from "../ui/icons";
import { API_MODE } from "../api/client";
import { useSync } from "../store/sync";
import { UserMenu } from "../auth/SignIn";
import { phaseOf, useNow, verifierName } from "./verification";
import { QuakeDecisionWindow } from "./QuakeDecision";
import { StatsPanel } from "./Stats";
import { ROMAN } from "./seismic";
import type { Layers } from "../store/store";

function TopBar({ city }: { city: City }) {
  const elapsed = useStore(elapsedNow);
  const run = useStore(activeRun);
  const resetDemo = useStore((s) => s.resetDemo);
  const [askReset, setAskReset] = useState(false);
  const [stats, setStats] = useState(false);
  const sync = useSync((s) => s.status);
  return (
    <header className="topbar">
      <div className="topbar__brand">
        <svg viewBox="0 0 32 32" width="30" height="30" aria-hidden="true"><rect width="32" height="32" rx="7" fill={C.teal} /><path d="M6 22c4-1 6-5 10-5s6 3 10 2" fill="none" stroke="#E7EBE4" strokeWidth="2" /><path d="M6 15c4-1 6-5 10-5s6 3 10 2" fill="none" stroke="#E7EBE4" strokeWidth="2" opacity=".55" /><circle cx="21" cy="19" r="3" fill={C.fire} /></svg>
        <div>
          <h1>غرفة العمليات</h1>
          <p>{city.meta.name}، ٦ × ٦ كم</p>
        </div>
      </div>
      <p className="topbar__synthetic" title={city.meta.warning}>محاكاة أكاديمية — بيانات افتراضية</p>
      <div className="topbar__clock" aria-label="زمن المحاكاة المنقضي">
        <span>زمن التجربة</span>
        <strong>{run?.status === "finished" ? `ت+${clock(elapsed)}` : "—"}</strong>
      </div>
      <div className="topbar__end">
        <SyncBadge />
        <button type="button" className="btn btn--ghost" onClick={() => setStats(true)}>الإحصائيات</button>
        <a className="btn btn--ghost" href="#/citizen" target="_blank" rel="noreferrer">فتح تطبيق المواطن</a>
        <UserMenu />
        {askReset ? (
          <span className="ask ask--inline" role="alertdialog" aria-label="تأكيد إعادة التجربة">
            <span>{sync === "off" ? "تُحذف البلاغات والمهام المحلية في هذا المتصفح." : "تُحذف البلاغات والمهام من كل الأجهزة المتصلة."}</span>
            <button type="button" className="btn btn--danger btn--small" onClick={() => { resetDemo(); setAskReset(false); }} autoFocus>تأكيد الإعادة</button>
            <button type="button" className="btn btn--ghost btn--small" onClick={() => setAskReset(false)}>تراجع</button>
          </span>
        ) : <button type="button" className="btn btn--ghost" onClick={() => setAskReset(true)}>إعادة التجربة</button>}
        {stats && <StatsPanel city={city} onClose={() => setStats(false)} />}
        <small className="topbar__ver" title="رقم النسخة المنشورة؛ إن لم يتغير بعد التحديث فالمتصفح يعرض نسخة قديمة">نسخة {__BUILD_ID__}</small>
      </div>
    </header>
  );
}

const SYNC_TEXT = {
  live: ["مشاركة مباشرة بين الأجهزة", "البلاغات والحوادث والمهام تصل إلى كل جهاز يفتح الموقع"],
  connecting: ["جارٍ الاتصال بالمشاركة…", "يتصل بقاعدة البيانات المشتركة"],
  error: ["المشاركة متوقفة، يُعاد المحاولة", ""],
} as const;

/** Where the data lives: this browser only, or shared with every device. */
function SyncBadge() {
  const { status, detail } = useSync();
  if (status === "off") return (
    <span className="topbar__mode" title={API_MODE === "mock" ? "النتائج من محرك بديل داخل المتصفح حتى ربط الخادم" : "متصل بخادم المشروع"}>
      {API_MODE === "mock" ? "بيانات محلية، غير متصل بالخادم" : "متصل بالخادم"}
    </span>
  );
  const [text, title] = SYNC_TEXT[status];
  return <span className={`topbar__mode topbar__mode--${status}`} role="status" title={detail || title}>{text}</span>;
}

function Queue() {
  const reports = useStore((s) => s.reports);
  const incidents = useStore((s) => s.incidents);
  const selection = useStore((s) => s.selection);
  const activeId = useStore((s) => s.activeIncidentId);
  const { select, setActiveIncident } = useStore.getState();
  const pending = reports.filter((r) => r.status === "received" || r.status === "reviewing");
  const verifications = useStore((s) => s.verifications);
  const live = verifications.filter((v) => v.status === "active" && pending.some((r) => r.id === v.reportId));
  const now = useNow(1000, live.length > 0);
  const verifyNote = (id: string) => {
    const v = live.find((x) => x.reportId === id);
    if (!v) return "";
    const p = phaseOf(v, now);
    const who = verifierName(v);
    return p.phase === "en_route" ? ` · ${who} ${v.method === "drone" ? "في الجو" : "في الطريق"} (${fmt(p.secondsLeft)} ث)`
      : p.phase === "on_site" ? ` · ${who} ${v.method === "drone" ? "فوق الموقع" : "في الموقع"}`
      : " · وصل تقرير التحقق";
  };
  const open = incidents.filter((i) => i.status !== "closed");
  const closed = incidents.filter((i) => i.status === "closed");

  return (
    <aside className="queue" aria-label="البلاغات والحوادث">
      <section>
        <h2 className="queue__title">بلاغات تنتظر المراجعة <span className="count">{fmt(pending.length)}</span></h2>
        {pending.length === 0 && <p className="queue__empty">لا بلاغات جديدة. البلاغات المرسلة من تطبيق المواطن تظهر هنا مباشرة.</p>}
        <ul className="cards">
          {pending.map((r) => {
            const color = r.incidentType === "other" ? "#56656C" : HAZARD[r.incidentType].color;
            const sel = selection?.kind === "report" && selection.id === r.id;
            return (
              <li key={r.id}>
                <button type="button" className={`card ${sel ? "is-sel" : ""}`} style={{ ["--hz" as string]: color }} onClick={() => select({ kind: "report", id: r.id })} aria-pressed={sel}>
                  <span className="card__icon"><HazardIcon type={r.incidentType} /></span>
                  <span className="card__body">
                    <span className="card__line">
                      <strong>{r.incidentType === "other" ? "نوع آخر" : HAZARD[r.incidentType].label}</strong>
                      <span className="card__time">{ago(r.receivedAt)}</span>
                    </span>
                    <span className="card__text">{r.description}</span>
                    <span className={`card__status ${verifyNote(r.id).includes("تقرير") ? "is-new" : ""}`}>{REPORT_STATUS[r.status]}{r.estimatedInjured ? ` · ${fmt(r.estimatedInjured)} مصاب تقديريًا` : ""}{r.seismic ? ` · مقياس الاهتزاز ${ROMAN[r.seismic.intensity]}${r.seismic.strong ? "، قوي" : "، ضعيف"}` : verifyNote(r.id)}</span>
                  </span>
                </button>
              </li>
            );
          })}
        </ul>
      </section>
      <section>
        <h2 className="queue__title">حوادث مفتوحة <span className="count">{fmt(open.length)}</span></h2>
        <ul className="cards">
          {open.map((i) => {
            const sel = selection?.kind === "incident" && selection.id === i.id;
            return (
              <li key={i.id}>
                <button
                  type="button" className={`card card--incident ${sel ? "is-sel" : ""} ${i.id === activeId ? "is-active" : ""}`}
                  style={{ ["--hz" as string]: HAZARD[i.incidentType].color }}
                  onClick={() => { select({ kind: "incident", id: i.id }); if (i.id !== activeId) setActiveIncident(i.id); }}
                  aria-pressed={sel}
                >
                  <span className="card__icon"><HazardIcon type={i.incidentType} /></span>
                  <span className="card__body">
                    <span className="card__line"><strong>{i.incidentNumber}</strong><span className="card__time">{i.id === activeId ? "معروضة على الخريطة" : ""}</span></span>
                    <span className="card__text">{i.title}</span>
                    {i.situation?.settled && (
                      <span className={`card__status ${i.situation.verdict === "out_of_control" ? "is-alarm" : ""}`}>
                        {i.disaster ? "حالة كارثة" : i.situation.verdict === "out_of_control" ? "خارج نطاق السيطرة" : "تحت السيطرة"}{i.evacuation ? " · أمر إخلاء" : ""}{i.support ? ` · دعم خارجي ${fmt(i.support.units)}` : ""}
                      </span>
                    )}
                  </span>
                </button>
              </li>
            );
          })}
        </ul>
        {closed.length > 0 && <p className="queue__empty">{fmt(closed.length)} حادثة مغلقة.</p>}
      </section>
    </aside>
  );
}

const LAYER_LABELS: Record<keyof Layers, string> = {
  hazard: "الخطر", assessment: "التقييم", wind: "الرياح", buildings: "المباني", terrain: "التضاريس", grid: "شبكة ١٠٠ م",
};

function LayerToggles() {
  const layers = useStore((s) => s.layers);
  const toggle = useStore((s) => s.toggleLayer);
  return (
    <fieldset className="layers">
      <legend className="sr-only">طبقات الخريطة</legend>
      {(Object.keys(LAYER_LABELS) as Array<keyof Layers>).map((k) => (
        <label key={k} className="layers__item">
          <input type="checkbox" checked={layers[k]} onChange={() => toggle(k)} />
          <span>{LAYER_LABELS[k]}</span>
        </label>
      ))}
    </fieldset>
  );
}

function Legend() {
  const run = useStore(activeRun);
  const inc = useStore(activeIncident);
  const scen = useStore((s) => s.city?.scenarios.find((x) => x.id === inc?.scenarioId));
  const w = (scen?.parameters as { weather?: { windSpeedMetersPerSecond: number; windFromDegrees: number } } | undefined)?.weather;
  return (
    <div className="legend">
      {run?.status === "finished" && (
        <div className="legend__group">
          <p className="legend__title">{run.metric.label}</p>
          {run.hazardType === "fire" && (
            <ul>
              <li><i style={{ background: C.fire }} />مشتعلة</li>
              <li><i style={{ background: C.ember, opacity: 0.6 }} />مستهلكة</li>
            </ul>
          )}
          {run.hazardType === "flood" && (
            <div className="ramp"><span style={{ background: `linear-gradient(to left, ${C.flood}33, ${C.flood})` }} /><small>٥ سم</small><small>٢ م فأكثر</small></div>
          )}
          {run.hazardType === "chemical" && (
            <div className="ramp"><span style={{ background: `linear-gradient(to left, ${C.tracer}22, ${C.tracer})` }} /><small>١/١٠٠٠ من الذروة</small><small>الذروة</small></div>
          )}
          {run.hazardType === "earthquake" && (
            <ul>
              {(Object.keys(DAMAGE) as Array<keyof typeof DAMAGE>).map((k) => <li key={k}><i style={{ background: DAMAGE[k].color }} />{DAMAGE[k].label}</li>)}
            </ul>
          )}
        </div>
      )}
      {run?.status === "finished" && (
        <div className="legend__group">
          <p className="legend__title">الطرق والمرافق</p>
          <ul>
            <li><i className="line" style={{ background: CLASS.excluded.color }} />{CLASS.excluded.label}</li>
            <li><i className="line line--dash" style={{ color: CLASS.review.color }} />{CLASS.review.label}</li>
            <li><i className="closure" />إغلاق مُدخل في السيناريو</li>
          </ul>
        </div>
      )}
      {w && (
        <div className="legend__group legend__wind">
          <svg viewBox="0 0 40 40" width="38" height="38" aria-hidden="true">
            <circle cx="20" cy="20" r="17" fill="none" stroke="currentColor" strokeOpacity=".3" />
            <text x="20" y="9" textAnchor="middle" fontSize="7" fill="currentColor">ش</text>
            {/* arrow points where the wind blows TO */}
            <g transform={`rotate(${w.windFromDegrees + 180} 20 20)`}><path d="M20 30V11M14 17l6-6 6 6" fill="none" stroke={C.ink} strokeWidth="2" strokeLinecap="round" /></g>
          </svg>
          <p>رياح {fmt(w.windSpeedMetersPerSecond)} م/ث قادمة من {fmt(w.windFromDegrees)}°</p>
        </div>
      )}
    </div>
  );
}

export function OpsRoom({ city }: { city: City }) {
  useEffect(() => { document.title = "غرفة العمليات — مدينة التدريب الافتراضية"; }, []);
  return (
    <div className="ops">
      <TopBar city={city} />
      <Queue />
      <main className="stage">
        <MapView city={city} mode="ops" />
        <LayerToggles />
        <Legend />
        <Timeline />
      </main>
      <Detail city={city} />
      <QuakeDecisionWindow />
    </div>
  );
}
