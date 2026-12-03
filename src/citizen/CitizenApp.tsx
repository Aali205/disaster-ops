// Citizen reporting app. The citizen gives type, location and notes only — never wind,
// flow or fuel values (model-contracts.html §2). Status shown to them is derived from the
// report, its incident and that incident's tasks.

import { useEffect, useState } from "react";
import type { City, HazardType, XY } from "../data/city";
import type { Report } from "../api/contracts";
import { useStore, isActiveTask } from "../store/store";
import { MapView } from "../map/MapView";
import { HAZARD, ago, fmt } from "../ui/theme";
import { HazardIcon } from "../ui/icons";
import { EscapeGuide } from "./EscapeGuide";
import { QUAKE_ALERT } from "../ops/seismic";
import { ALL_CLEAR } from "../ops/alerts";
import { useSession } from "../auth/session";
import { UserMenu } from "../auth/SignIn";

type Kind = HazardType | "other";
const KINDS: Array<{ k: Kind; label: string; hint: string }> = [
  { k: "fire", label: "حريق", hint: "نار أو دخان" },
  { k: "flood", label: "فيضان", hint: "ماء يغمر طريقًا أو مبنى" },
  { k: "earthquake", label: "زلزال", hint: "اهتزاز أو مبنى متضرر" },
  { k: "chemical", label: "رائحة أو مادة غريبة", hint: "تدريب على المتتبع الافتراضي" },
  { k: "other", label: "حالة أخرى", hint: "صفها في الملاحظات" },
];

function citizenSteps(r: Report) {
  const s = useStore.getState();
  const inc = r.incidentId ? s.incidents.find((i) => i.id === r.incidentId) : undefined;
  const tasks = inc ? s.tasks.filter((t) => t.incidentId === inc.id) : [];
  const sent = tasks.some((t) => isActiveTask(t) || t.status === "completed");
  return [
    { label: "استُلم البلاغ", done: true },
    { label: "قيد التحقق", done: r.status !== "received" },
    { label: r.status === "rejected" ? "لم يُعتمد البلاغ" : "تأكدت الحادثة", done: r.status === "confirmed" || r.status === "merged" || r.status === "rejected", bad: r.status === "rejected" },
    { label: "أُرسل فريق استجابة", done: sent },
    { label: "أُغلقت الحادثة", done: inc?.status === "closed" },
  ];
}

function Track({ r, city }: { r: Report; city: City }) {
  const [open, setOpen] = useState(false);
  useStore((s) => s.tasks); // re-render on task / incident changes
  useStore((s) => s.incidents);
  const steps = citizenSteps(r);
  return (
    <article className="track">
      <header>
        <span className="track__icon" style={{ color: r.incidentType === "other" ? "#56656C" : HAZARD[r.incidentType].color }}><HazardIcon type={r.incidentType} size={20} /></span>
        <div>
          <p className="track__code">رقم التتبع <bdi>{r.trackingCode}</bdi></p>
          <p className="track__when">{ago(r.receivedAt)}</p>
        </div>
      </header>
      <ol className="track__steps">
        {steps.map((s) => <li key={s.label} className={`${s.done ? "is-done" : ""} ${s.bad ? "is-bad" : ""}`}>{s.label}</li>)}
      </ol>
      {r.status === "rejected" && r.rejectReason && <p className="track__note">السبب: {r.rejectReason}</p>}
      {r.status !== "rejected" && (
        <>
          <button type="button" className="btn btn--ghost" aria-expanded={open} onClick={() => setOpen(!open)}>
            {open ? "إخفاء طريق الابتعاد" : "طريق الابتعاد وأقرب مشفى وملجأ"}
          </button>
          {open && <EscapeGuide city={city} report={r} />}
        </>
      )}
    </article>
  );
}

/**
 * The danger is over. Everyone sees it after a city-wide alert (earthquake, disaster); after an
 * evacuation order only those whose report lay inside it. Shown for 12 hours, until dismissed.
 */
function AllClear({ reports }: { reports: Report[] }) {
  const incidents = useStore((s) => s.incidents);
  const key = "disaster-ops/all-clear-seen";
  const [seen, setSeen] = useState<string[]>(() => { try { return JSON.parse(localStorage.getItem(key) || "[]"); } catch { return []; } });
  const inc = incidents
    .filter((i) => i.allClear && !seen.includes(i.id) && Date.now() - Date.parse(i.allClear.issuedAt) < 12 * 3600_000)
    .filter((i) => i.broadcast || i.disaster || (i.evacuation && reports.some((r) =>
      Math.hypot(r.location[0] - i.location[0], r.location[1] - i.location[1]) <= i.evacuation!.radiusM)))
    .sort((a, b) => b.allClear!.issuedAt.localeCompare(a.allClear!.issuedAt))[0];
  if (!inc) return null;
  const msg = ALL_CLEAR[inc.incidentType];
  const dismiss = () => { const next = [...seen, inc.id]; setSeen(next); localStorage.setItem(key, JSON.stringify(next)); };
  return (
    <section className="evac evac--clear" role="status">
      <strong>{msg.title}</strong>
      <ul>{msg.lines.map((l) => <li key={l}>{l}</li>)}</ul>
      <p className="evac__when">من غرفة العمليات {ago(inc.allClear!.issuedAt)}</p>
      <button type="button" className="btn btn--small" onClick={dismiss}>حسنًا</button>
    </section>
  );
}

/** An accepted earthquake: every user of the app gets this, wherever they are. */
function QuakeAlert() {
  const inc = useStore((s) => s.incidents.find((i) => i.status !== "closed" && i.broadcast && !i.allClear));
  if (!inc) return null;
  return (
    <section className="evac evac--quake" role="alert">
      <strong>{QUAKE_ALERT.title}</strong>
      <ul>{QUAKE_ALERT.lines.map((l) => <li key={l}>{l}</li>)}</ul>
      <p className="evac__when">من غرفة العمليات {ago(inc.broadcast!.issuedAt)}</p>
    </section>
  );
}

/** A declared disaster: every citizen sees this, whatever they reported. */
function DisasterAlert() {
  const incidents = useStore((s) => s.incidents);
  const inc = incidents.find((i) => i.status !== "closed" && i.disaster && !i.allClear);
  if (!inc) return null;
  return (
    <section className="evac evac--disaster" role="alert">
      <strong>حالة كارثة معلنة في المدينة</strong>
      <p>{HAZARD[inc.incidentType].label} خارج نطاق السيطرة: {inc.title}.</p>
      <p>ابتعد عن منطقة الحادثة، والتزم بأوامر الإخلاء، ولا تستخدم الطرق المؤدية إليها إلا للخروج. وحدات دعم وطني في الطريق.</p>
    </section>
  );
}

/** The operations room ordered an evacuation and one of this citizen's reports lies inside it. */
function EvacuationAlert({ city, reports }: { city: City; reports: Report[] }) {
  const incidents = useStore((s) => s.incidents);
  const [open, setOpen] = useState(false);
  let hit: { r: Report; label: string; radius: number; widened?: boolean } | null = null;
  for (const inc of incidents) {
    if (inc.status === "closed" || !inc.evacuation || inc.allClear) continue;
    const r = reports.find((x) => x.status !== "rejected" &&
      Math.hypot(x.location[0] - inc.location[0], x.location[1] - inc.location[1]) <= inc.evacuation!.radiusM);
    if (r) { hit = { r, label: HAZARD[inc.incidentType].label, radius: inc.evacuation.radiusM, widened: inc.evacuation.widened }; break; }
  }
  if (!hit) return null;
  return (
    <section className="evac" role="alert">
      <strong>{hit.widened ? "أمر إخلاء فوري: وُسّعت منطقة الإخلاء" : "أمر إخلاء فوري"}</strong>
      <p>غرفة العمليات أصدرت أمر إخلاء بسبب {hit.label} خارج نطاق السيطرة. موقع بلاغك (<bdi>{hit.r.trackingCode}</bdi>) داخل مسافة {fmt(hit.radius)} م من الحادثة.</p>
      <p>غادر المنطقة الآن مشيًا بعيدًا عن الخطر، واتجه إلى أقرب ملجأ.</p>
      <button type="button" className="btn btn--small" aria-expanded={open} onClick={() => setOpen(!open)}>
        {open ? "إخفاء طريق الإخلاء" : "طريق الإخلاء وأقرب ملجأ"}
      </button>
      {open && <div className="evac__guide"><EscapeGuide city={city} report={hit.r} /></div>}
    </section>
  );
}

export function CitizenApp({ city }: { city: City }) {
  const reports = useStore((s) => s.reports);
  const submitReport = useStore((s) => s.submitReport);
  const user = useSession((s) => s.user)!;
  const [view, setView] = useState<"new" | "mine">("new");
  const [kind, setKind] = useState<Kind | null>(null);
  const [where, setWhere] = useState<XY | null>(null);
  const [notes, setNotes] = useState("");
  const [injured, setInjured] = useState(0);
  const [sent, setSent] = useState<Report | null>(null);
  const [error, setError] = useState("");

  useEffect(() => { document.title = "الإبلاغ عن حادثة — مدينة التدريب الافتراضية"; }, []);

  const send = () => {
    if (!kind) { setError("اختر نوع الحالة أولًا."); return; }
    if (!where) { setError("حدد موقع الحالة على الخريطة."); return; }
    setError("");
    const r = submitReport({ incidentType: kind, location: where, description: notes.trim(), estimatedInjured: injured, ownerId: user.id });
    setSent(r);
    setKind(null); setWhere(null); setNotes(""); setInjured(0);
  };

  const my = reports.filter((r) => r.ownerId === user.id);

  return (
    <div className="citizen">
      <div className="phone">
        <header className="citizen__top">
          <div className="citizen__head">
            <h1>الإبلاغ عن حالة طارئة</h1>
            <UserMenu />
          </div>
          <p className="citizen__synthetic">محاكاة أكاديمية — بيانات افتراضية. هذه المنصة لا تستقبل بلاغات طوارئ حقيقية.</p>
          <nav className="tabs" aria-label="أقسام التطبيق">
            <button type="button" aria-pressed={view === "new"} onClick={() => setView("new")}>بلاغ جديد</button>
            <button type="button" aria-pressed={view === "mine"} onClick={() => setView("mine")}>بلاغاتي {my.length ? `(${fmt(my.length)})` : ""}</button>
          </nav>
        </header>

        <AllClear reports={my} />
        <QuakeAlert />
        <DisasterAlert />
        <EvacuationAlert city={city} reports={my} />

        {view === "new" && sent && (
          <section className="sent" aria-live="polite">
            <p className="sent__ok">وصل بلاغك إلى غرفة العمليات.</p>
            <p className="sent__code">رقم التتبع <bdi>{sent.trackingCode}</bdi></p>
            <p>احتفظ بالرقم لمتابعة حالة البلاغ. ستراجع غرفة العمليات البلاغ قبل إرسال أي فريق.</p>
            <EscapeGuide city={city} report={sent} />
            <div className="sent__actions">
              <button type="button" className="btn btn--primary" onClick={() => { setSent(null); setView("mine"); }}>متابعة البلاغ</button>
              <button type="button" className="btn btn--ghost" onClick={() => setSent(null)}>إرسال بلاغ آخر</button>
            </div>
          </section>
        )}

        {view === "new" && !sent && (
          <form className="report-form" onSubmit={(e) => { e.preventDefault(); send(); }}>
            <fieldset>
              <legend>ما الذي يحدث؟</legend>
              <div className="kinds">
                {KINDS.map(({ k, label, hint }) => (
                  <label key={k} className={`kind ${kind === k ? "is-on" : ""}`} style={{ ["--hz" as string]: k === "other" ? "#56656C" : HAZARD[k].color }}>
                    <input type="radio" name="kind" value={k} checked={kind === k} onChange={() => setKind(k)} />
                    <span className="kind__icon"><HazardIcon type={k} size={24} /></span>
                    <span className="kind__label">{label}</span>
                    <span className="kind__hint">{hint}</span>
                  </label>
                ))}
              </div>
            </fieldset>

            <fieldset>
              <legend>أين؟</legend>
              <p className="hint">انقر على الخريطة لتحديد الموقع. اسحب للتحريك، وكبّر بالزرين أو بـ Ctrl مع العجلة.</p>
              <div className="pick-map">
                <MapView city={city} mode="pick" picked={where} onPick={setWhere} />
              </div>
              <p className="hint">{where ? `الموقع المحدد: ${fmt(where[0])}، ${fmt(where[1])} م من الركن الجنوبي الغربي` : "لم يُحدد موقع بعد."}</p>
            </fieldset>

            <fieldset>
              <legend>تفاصيل تساعد الفريق</legend>
              <label htmlFor="notes" className="sr-only">ملاحظات</label>
              <textarea id="notes" rows={3} maxLength={500} value={notes} onChange={(e) => setNotes(e.target.value)} placeholder="ماذا ترى؟ هل هناك أشخاص محاصرون؟" />
              <div className="stepper-input">
                <span id="inj-l">عدد المصابين التقريبي</span>
                <div role="group" aria-labelledby="inj-l">
                  <button type="button" onClick={() => setInjured(Math.max(0, injured - 1))} aria-label="إنقاص">−</button>
                  <output aria-live="polite">{fmt(injured)}</output>
                  <button type="button" onClick={() => setInjured(Math.min(99, injured + 1))} aria-label="زيادة">+</button>
                </div>
              </div>
            </fieldset>

            {error && <p className="form-error" role="alert">{error}</p>}
            <button type="submit" className="btn btn--primary btn--block">إرسال البلاغ</button>
          </form>
        )}

        {view === "mine" && (
          <section className="mine">
            {my.length === 0 && <p className="hint">لم ترسل أي بلاغ من هذا الحساب بعد.</p>}
            {my.map((r) => <Track key={r.id} r={r} city={city} />)}
          </section>
        )}
      </div>
      <aside className="citizen__side">
        <h2>تجربة العرض</h2>
        <p>افتح غرفة العمليات في نافذة أخرى، ثم أرسل بلاغًا من هنا: يظهر فورًا في قائمة البلاغات. عند تأكيده وإسناد وحدة، تتغير حالته هنا.</p>
        <a className="btn btn--ghost" href="#/ops" target="_blank" rel="noreferrer">فتح غرفة العمليات</a>
      </aside>
    </div>
  );
}
