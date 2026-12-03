import type { HazardType } from "../data/city";

const P = { fill: "none", stroke: "currentColor", strokeWidth: 1.7, strokeLinecap: "round" as const, strokeLinejoin: "round" as const };

export function HazardIcon({ type, size = 18 }: { type: HazardType | "other"; size?: number }) {
  return (
    <svg viewBox="0 0 24 24" width={size} height={size} aria-hidden="true">
      {type === "fire" && <path {...P} d="M12 3c1 3.5 5 5.5 5 10a5 5 0 0 1-10 0c0-2.4 1.3-3.8 2.3-4.8.2 1.6 1 2.6 2 3 0-3 .2-5.5.7-8.2z" />}
      {type === "earthquake" && <path {...P} d="M2 13h4l2-5 3 10 3-12 2.5 9 1.5-2H22" />}
      {type === "flood" && <><path {...P} d="M3 9c2 0 2-1.5 4.5-1.5S10 9 12 9s2-1.5 4.5-1.5S19 9 21 9" /><path {...P} d="M3 14c2 0 2-1.5 4.5-1.5S10 14 12 14s2-1.5 4.5-1.5S19 14 21 14" /><path {...P} d="M3 19c2 0 2-1.5 4.5-1.5S10 19 12 19s2-1.5 4.5-1.5S19 19 21 19" /></>}
      {type === "chemical" && <><circle {...P} cx="7" cy="15" r="2.2" /><circle {...P} cx="13" cy="10" r="3" /><circle {...P} cx="18.5" cy="15.5" r="1.6" /><circle {...P} cx="16" cy="5" r="1.2" /></>}
      {type === "other" && <><circle {...P} cx="12" cy="12" r="8" /><path {...P} d="M12 8v5M12 16v.5" /></>}
    </svg>
  );
}

export function PlayIcon({ playing }: { playing: boolean }) {
  return (
    <svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true">
      {playing
        ? <path fill="currentColor" d="M7 5h3.5v14H7zM13.5 5H17v14h-3.5z" />
        : <path fill="currentColor" d="M17 5v14L6 12z" /> /* points left: time runs right-to-left in this RTL timeline */}
    </svg>
  );
}

export function Chevron({ open }: { open: boolean }) {
  return (
    <svg viewBox="0 0 16 16" width="12" height="12" aria-hidden="true" style={{ transform: open ? "rotate(90deg)" : "none", transition: "transform .15s" }}>
      <path {...P} d="M10 3 5 8l5 5" />
    </svg>
  );
}
