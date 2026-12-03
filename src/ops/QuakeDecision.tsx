// Earthquake reports: the operations room decides from its seismometer readings.
// A window opens for each new earthquake report; accepting sends the earthquake alert to every
// user of the citizen app at once (see src/ops/seismic.ts).

import { useEffect, useMemo, useRef, useState } from "react";
import type { Report } from "../api/contracts";
import { useStore } from "../store/store";
import { mulberry32, hashString } from "../api/mock/engines";
import { ago, fmt } from "../ui/theme";
import { INTENSITY_LABEL, QUAKE_ALERT, ROMAN, STRONG_INTENSITY } from "./seismic";

/** The recorded trace around the report: quiet, small P waves, then the S waves, then decay. */
function Seismogram({ r }: { r: Report }) {
  const s = r.seismic!;
  const points = useMemo(() => {
    const rnd = mulberry32(hashString(`trace:${r.id}`));
    const W = 320, H = 72, mid = H / 2, n = 160;
    const peak = Math.min(mid - 3, 2 + s.intensity * s.intensity * 0.55);
    const pts: string[] = [];
    for (let i = 0; i < n; i++) {
      const t = i / n;
      let amp = 1.2; // background noise
      if (t > 0.25) amp += peak * 0.18 * Math.min(1, (t - 0.25) * 12); // P waves
      if (t > 0.42) amp += peak * Math.exp(-(t - 0.42) * 5) * Math.min(1, (t - 0.42) * 20); // S waves, then decay
      const y = mid + (rnd() * 2 - 1) * amp;
      pts.push(`${((i / (n - 1)) * W).toFixed(1)},${y.toFixed(1)}`);
    }
    return pts.join(" ");
  }, [r.id, s.intensity]);
  return (
    <svg className="seismo__trace" viewBox="0 0 320 72" role="img" aria-label={`سجل مقياس الاهتزاز: شدة ${ROMAN[s.intensity]}`}>
      <line x1="0" y1="36" x2="320" y2="36" />
      <polyline points={points} />
    </svg>
  );
}

/** Readings, the recommendation and the two decisions. Used in the window and in the report panel. */
export function SeismicDecision({ r, onDone }: { r: Report; onDone?: () => void }) {
  const reports = useStore((s) => s.reports);
  const { confirmReport, rejectReport } = useStore.getState();
  const s = r.seismic;
  if (!s) return <p className="hint">لا توجد قراءة لمقياس الاهتزاز لهذا البلاغ. القرار لغرفة العمليات من القرار اليدوي.</p>;
  const since = Date.parse(r.receivedAt) - 10 * 60_000;
  const others = reports.filter((x) => x.incidentType === "earthquake" && Date.parse(x.receivedAt) >= since).length;
  const accept = () => { confirmReport(r.id, "earthquake"); onDone?.(); };
  const reject = () => { rejectReport(r.id, `قراءة مقياس الاهتزاز ${INTENSITY_LABEL[s.intensity] ?? "ضعيفة"} (${ROMAN[s.intensity]}): لا تؤكد زلزالًا.`); onDone?.(); };
  return (
    <div className="seismo">
      <Seismogram r={r} />
      <dl className="kv kv--tight">
        <div><dt>الشدة (EMS-98)</dt><dd><strong>{ROMAN[s.intensity]}</strong>، {INTENSITY_LABEL[s.intensity]}</dd></div>
        <div><dt>أقصى تسارع للأرض</dt><dd><bdi>{s.pga.toLocaleString("ar-SY", { maximumFractionDigits: 3 })} g</bdi></dd></div>
        <div><dt>عتبة القبول</dt><dd>{ROMAN[STRONG_INTENSITY]} فأعلى</dd></div>
        <div><dt>بلاغات زلزال آخر ١٠ دقائق</dt><dd>{fmt(others)}</dd></div>
      </dl>
      <p className={`seismo__rec ${s.strong ? "is-strong" : ""}`}>
        {s.strong
          ? "القراءات تؤكد اهتزازًا قويًا: يُنصح بقبول البلاغ وإرسال تنبيه الزلزال لكل المستخدمين."
          : "القراءات ضعيفة ولا تؤكد زلزالًا (قد يكون مصدر الاهتزاز شاحنة أو أعمال بناء): يُنصح برفض البلاغ ومتابعة المقياس."}
      </p>
      <details className="seismo__alert">
        <summary>نص التنبيه الذي سيصل لكل المستخدمين عند القبول</summary>
        <p><strong>{QUAKE_ALERT.title}</strong></p>
        <ul>{QUAKE_ALERT.lines.map((l) => <li key={l}>{l}</li>)}</ul>
      </details>
      <div className="row-actions">
        <button type="button" className={`btn ${s.strong ? "btn--danger" : ""}`} onClick={accept}>قبول البلاغ وإرسال التنبيه للجميع</button>
        <button type="button" className={`btn ${s.strong ? "btn--ghost" : "btn--primary"}`} onClick={reject}>رفض البلاغ</button>
      </div>
    </div>
  );
}

/** Opens for each new earthquake report waiting for a decision. "Later" closes it in this tab only. */
export function QuakeDecisionWindow() {
  const reports = useStore((s) => s.reports);
  const [later, setLater] = useState<string[]>([]);
  const r = reports
    .filter((x) => x.incidentType === "earthquake" && x.seismic && (x.status === "received" || x.status === "reviewing") && !later.includes(x.id))
    .sort((a, b) => a.receivedAt.localeCompare(b.receivedAt))[0];
  const box = useRef<HTMLDivElement>(null);
  const close = () => r && setLater((l) => [...l, r.id]);

  useEffect(() => {
    if (!r) return;
    box.current?.querySelector<HTMLButtonElement>(".row-actions button")?.focus();
    const key = (e: KeyboardEvent) => { if (e.key === "Escape") setLater((l) => [...l, r.id]); };
    addEventListener("keydown", key);
    return () => removeEventListener("keydown", key);
  }, [r]);

  if (!r) return null;
  return (
    <div className="modal" role="presentation">
      <div className="modal__box" role="dialog" aria-modal="true" aria-labelledby="quake-h" ref={box}>
        <header className="modal__head">
          <h2 id="quake-h">بلاغ زلزال: هل نقبله؟</h2>
          <button type="button" className="link" onClick={close}>لاحقًا</button>
        </header>
        <p className="hint">بلاغ <bdi>{r.trackingCode}</bdi>، {ago(r.receivedAt)}. لا يُرسل فريق تحقق للزلزال؛ القرار من قراءات مقياس الاهتزاز في المركز.</p>
        {r.description && <blockquote className="quote">{r.description}</blockquote>}
        <SeismicDecision r={r} onDone={() => undefined} />
      </div>
    </div>
  );
}
