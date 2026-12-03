import { useEffect } from "react";
import { useStore, activeRun } from "../store/store";
import { HAZARD, clock, fmt, fmt2, area } from "../ui/theme";
import { PlayIcon } from "../ui/icons";
import type { Series, SimulationRun } from "../api/contracts";

function valueText(s: Series, v: number) {
  if (s.unit === "م²") return area(v);
  if (s.unit === "م³") return `${fmt(v)} م³`;
  if (s.unit === "٪") return `${fmt2(v)}٪`;
  return `${fmt2(v)} ${s.unit}`;
}

/** Sparkline of the run's main series. Drawn right-to-left to match the RTL scrubber. */
function Spark({ run, index }: { run: SimulationRun; index: number }) {
  const s = run.series[0];
  if (!s) return null;
  const W = 1000, H = 56;
  const max = Math.max(1e-9, ...s.points.map((p) => p[1]));
  const T = s.points[s.points.length - 1][0] || 1;
  const x = (t: number) => W - (t / T) * W;
  const y = (v: number) => H - 4 - (v / max) * (H - 10);
  const d = s.points.map((p, i) => `${i ? "L" : "M"}${x(p[0]).toFixed(1)},${y(p[1]).toFixed(1)}`).join("");
  const cut = run.frames[index]?.elapsedSeconds ?? 0;
  const past = s.points.filter((p) => p[0] <= cut);
  const dPast = past.map((p, i) => `${i ? "L" : "M"}${x(p[0]).toFixed(1)},${y(p[1]).toFixed(1)}`).join("");
  const color = HAZARD[run.hazardType].color;
  return (
    <svg className="spark" viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" aria-hidden="true">
      <path d={`${d}L${x(T)},${H}L${W},${H}Z`} fill={color} opacity="0.08" />
      <path d={d} fill="none" stroke={color} strokeOpacity="0.35" strokeWidth="1.5" vectorEffect="non-scaling-stroke" />
      {past.length > 1 && <path d={dPast} fill="none" stroke={color} strokeWidth="2.2" vectorEffect="non-scaling-stroke" />}
      <line x1={x(cut)} x2={x(cut)} y1="0" y2={H} stroke="currentColor" strokeWidth="1" vectorEffect="non-scaling-stroke" />
    </svg>
  );
}

export function Timeline() {
  const run = useStore(activeRun);
  const frameIndex = useStore((s) => s.frameIndex);
  const playing = useStore((s) => s.playing);
  const speed = useStore((s) => s.speed);
  const { setFrame, setPlaying, setSpeed } = useStore.getState();

  const n = run?.frames.length ?? 0;
  useEffect(() => {
    if (!playing || !n) return;
    const id = setInterval(() => {
      const i = useStore.getState().frameIndex;
      if (i >= n - 1) { setPlaying(false); return; }
      setFrame(i + 1);
    }, 420 / speed);
    return () => clearInterval(id);
  }, [playing, speed, n, setFrame, setPlaying]);

  if (!run) {
    return (
      <div className="timeline timeline--empty">
        <p>لا يوجد حساب نشط. اختر حادثة مؤكدة من القائمة، ثم شغّل الحساب على قالب سيناريو متوافق معها.</p>
      </div>
    );
  }
  if (run.status === "ready" || run.status === "running") {
    return (
      <div className="timeline timeline--empty" aria-live="polite">
        <p>{run.status === "ready" ? "ثُبتت مدخلات التشغيل وينتظر الحساب" : `جارٍ الحساب: ${HAZARD[run.hazardType].verb}`}</p>
        <div className="progress"><span style={{ inlineSize: `${Math.round(run.progress * 100)}%` }} /></div>
      </div>
    );
  }
  if (run.status === "failed") {
    return (
      <div className="timeline timeline--empty" role="alert">
        <p>فشل الحساب ولم تُنشر نتائج. {run.warnings[0]}</p>
      </div>
    );
  }

  const f = run.frames[Math.min(frameIndex, n - 1)];
  const horizon = run.frames[n - 1].validUntilSeconds;
  const main = run.series[0];
  const cur = main?.points.find((p) => p[0] === f.elapsedSeconds)?.[1];
  const origin = run.timeOrigin === "after-shaking" ? "منذ انتهاء الاهتزاز" : "منذ بدء الخطر";

  return (
    <div
      className="timeline"
      onKeyDown={(e) => {
        if (e.key === " " && (e.target as HTMLElement).tagName !== "BUTTON") { e.preventDefault(); setPlaying(!playing); }
      }}
    >
      <div className="timeline__row">
        <button
          type="button" className="timeline__play"
          onClick={() => { if (frameIndex >= n - 1) setFrame(0); setPlaying(!playing); }}
          aria-label={playing ? "إيقاف التشغيل مؤقتًا" : "تشغيل الإطارات"}
        >
          <PlayIcon playing={playing} />
        </button>
        <div className="timeline__clock">
          <span className="timeline__t" aria-live="off">ت+{clock(f.elapsedSeconds)}</span>
          <span className="timeline__sub">{origin} · صالح حتى ت+{clock(f.validUntilSeconds)}</span>
        </div>
        {main && cur !== undefined && (
          <div className="timeline__metric">
            <span className="timeline__metric-v">{valueText(main, cur)}</span>
            <span className="timeline__sub">{main.label}</span>
          </div>
        )}
        <div className="timeline__speed" role="group" aria-label="سرعة العرض">
          {([1, 2, 4] as const).map((s) => (
            <button key={s} type="button" aria-pressed={speed === s} onClick={() => setSpeed(s)}>{fmt(s)}×</button>
          ))}
        </div>
      </div>
      <div className="timeline__track">
        <Spark run={run} index={frameIndex} />
        <input
          type="range" min={0} max={n - 1} step={1} value={frameIndex}
          onChange={(e) => { setPlaying(false); setFrame(Number(e.target.value)); }}
          aria-label="زمن المحاكاة المنقضي"
          aria-valuetext={`ت+${clock(f.elapsedSeconds)} من ${clock(horizon)}`}
        />
        <div className="timeline__ends" aria-hidden="true">
          <span>٠٠:٠٠</span>
          <span>نهاية الأفق {clock(horizon)}</span>
        </div>
      </div>
    </div>
  );
}
