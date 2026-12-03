// "Move away" guidance shown to the person who sent a report: the suggested way out to the
// nearest open shelter, the nearest hospital, and which roads are flagged. It starts as a
// preliminary estimate around the reported point and switches to the incident's simulation
// as soon as the operations room runs one (the run is recomputed here, deterministically).
//
// Wording rule from the model contracts: never "safe". Roads that are not flagged are
// described as "no hazard detected in this estimate", with that caveat on screen.

import { useEffect, useMemo, useState } from "react";
import type { City } from "../data/city";
import type { GuidanceDestination, Report } from "../api/contracts";
import { requestGuidance } from "../api/client";
import { useStore } from "../store/store";
import { closedRoadIds } from "../store/derived";
import { MapView } from "../map/MapView";
import { C, CLASS, FACILITY, HAZARD, fmt, fmt1 } from "../ui/theme";

const started = new Set<string>();

const dist = (m: number) => (m >= 1000 ? `${fmt1(m / 1000)} كم` : `${fmt(Math.max(10, Math.round(m / 10) * 10))} م`);

function Dest({ d, kind }: { d: GuidanceDestination | null; kind: "shelter" | "hospital" }) {
  if (!d) {
    return <p className="guide__none">لا يوجد {kind === "shelter" ? "ملجأ" : "مشفى"} مفتوح خارج المنطقة المعلَّمة في هذا التقدير. ابتعد عن الموقع وانتظر تعليمات الفرق.</p>;
  }
  if (d.status === "unreachable") {
    return <p className="guide__none"><strong>{d.name}</strong>: تعذّر إيجاد طريق. {d.reason}</p>;
  }
  return (
    <div className="guide__dest">
      <p className="guide__name">{d.name}</p>
      <p className="guide__meta">{dist(d.lengthMeters)} على الطرق، نحو {fmt(d.walkMinutes)} دقيقة مشيًا</p>
      <p className="guide__meta">السعة المتبقية {fmt(d.remainingCapacity)} {FACILITY[d.kind].unit}</p>
      {d.flaggedMeters > 0 && (
        <p className="guide__warn">أول {dist(d.flaggedMeters)} من المسار تمر بطرق معلَّمة: تحرك فيها بسرعة وابتعد عن مصدر الخطر.</p>
      )}
      {d.classification === "review" && (
        <p><span className="chip" style={{ ["--c" as string]: CLASS.review.color }}>{CLASS.review.label}</span> {d.notes.join("، ")}</p>
      )}
      {d.classification !== "review" && d.notes.length > 0 && <p className="guide__meta">{d.notes.join("، ")}</p>}
    </div>
  );
}

export function EscapeGuide({ city, report }: { city: City; report: Report }) {
  const live = useStore((s) => s.reports.find((r) => r.id === report.id)) ?? report;
  const inc = useStore((s) => (live.incidentId ? s.incidents.find((i) => i.id === live.incidentId) : undefined));
  const run = useStore((s) => (inc?.runId ? s.runs[inc.runId] : undefined));
  const [focus, setFocus] = useState<"shelter" | "hospital">(live.estimatedInjured > 0 ? "hospital" : "shelter");

  // the run lives in the operations tab's memory; recompute it here (same inputs, same result)
  useEffect(() => {
    if (!inc?.scenarioId || run) return;
    const key = `${inc.id}:${inc.scenarioId}`;
    if (started.has(key)) return;
    started.add(key);
    void useStore.getState().startRun(inc.id, inc.scenarioId);
  }, [inc?.id, inc?.scenarioId, run]);

  const finished = run?.status === "finished" ? run : undefined;
  // closures in force during the guidance window (the run's first hour; the same hour before a run)
  const horizon = Math.min(3600, finished?.frames[finished.frames.length - 1]?.validUntilSeconds ?? 3600);
  const closed = useStore((s) => closedRoadIds(s, inc, 0, horizon).join(","));
  const guidance = useMemo(
    () => requestGuidance(city, live.location, live.incidentType, closed ? closed.split(",") : [],
      finished && inc ? { run: finished, incidentId: inc.id } : undefined),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [city, live.location[0], live.location[1], live.incidentType, finished?.runId, inc?.id, closed],
  );

  const hz = live.incidentType === "other" ? "الحالة" : HAZARD[live.incidentType].label;
  const pick = (k: "shelter" | "hospital") => guidance[k];

  return (
    <section className="guide" aria-labelledby={`guide-${live.id}`}>
      <h2 id={`guide-${live.id}`} className="guide__title">ابتعد عن موقع {hz}</h2>
      <p className="guide__lead">إن كنت قريبًا من الموقع فاتبع المسار المقترح. في حالة حقيقية اتصل برقم الطوارئ المحلي أولًا.</p>

      <div className="guide__seg" role="group" aria-label="وجهة المسار">
        {(["shelter", "hospital"] as const).map((k) => {
          const d = pick(k);
          return (
            <button key={k} type="button" aria-pressed={focus === k} onClick={() => setFocus(k)}>
              <span>{k === "shelter" ? "أقرب ملجأ" : "أقرب مشفى"}</span>
              <small>{d?.status === "reachable" ? `${dist(d.lengthMeters)} · ${fmt(d.walkMinutes)} د مشيًا` : "غير متاح"}</small>
            </button>
          );
        })}
      </div>

      <div className="guide-map">
        <MapView city={city} mode="guide" guide={guidance} focus={focus} />
      </div>

      <Dest d={pick(focus)} kind={focus} />

      <ul className="guide__legend" aria-label="مفتاح الخريطة">
        <li><i className="line" style={{ background: C.teal }} />المسار المقترح</li>
        <li><i className="line" style={{ background: C.excluded }} />طريق مستبعد: تجنّبه</li>
        <li><i className="line line--dash" style={{ color: C.review }} />طريق يحتاج حذرًا</li>
        <li><i className="dot" />موقع البلاغ</li>
      </ul>

      <ul className="guide__advice">
        {guidance.advice.map((a) => <li key={a}>{a}</li>)}
      </ul>

      <div className={`guide__basis ${guidance.basis === "model" ? "is-model" : ""}`}>
        <p className="guide__basis-title">
          {guidance.basis === "model" ? `مبني على محاكاة الحادثة ${inc?.incidentNumber ?? ""}` : run?.status === "running" || run?.status === "ready" ? "يجري تحديث الإرشاد من محاكاة الحادثة…" : "تقدير أولي قبل تحقق غرفة العمليات"}
        </p>
        {guidance.notes.map((n) => <p key={n}>{n}</p>)}
      </div>
    </section>
  );
}
