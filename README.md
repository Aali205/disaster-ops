# Disaster platform: frontend

Frontend for the university disaster-management and simulation platform: an operations room and a
citizen reporting app, in Arabic (RTL), on the synthetic 6 × 6 km training city.

> محاكاة أكاديمية — بيانات افتراضية. Not for real emergencies.

## Run

```sh
npm install
npm run dev          # http://localhost:5173  (#/ops = operations room, #/citizen = citizen app)
npm run build
```

Open `#/citizen` in a second tab: a report sent there appears in the operations room straight away
(tabs sync through localStorage). Confirming it, running a simulation and assigning a unit changes
the status the citizen sees.

Tabs of one browser share data through localStorage. To share it between devices (a phone and a
laptop), turn on the Supabase sync: see [docs/realtime-sync.md](docs/realtime-sync.md).

## What is real and what is a stand-in

| Part | Status |
|---|---|
| City data (roads, buildings, terrain, facilities, units, scenarios) | Real package data, converted to local metres by `tools/build-city-data.mjs` |
| Hazard results (fire, flood, earthquake, chemical tracer) | **Stand-in engines in the browser** (`src/api/mock/engines.ts`, model version `ui-standin-0.1`). Same output contract as the backend, labelled in the UI. Replace with the API. |
| Road/facility assessment and routing | Stand-in following model-contracts §8 (`src/api/mock/assessment.ts`) |
| Reports, incidents, tasks | Local state (`src/store/store.ts`) until the API is connected |
| Field verification | **UI addition, not in Madar's backend** (`src/ops/verification.ts`). Six verification teams (two per station). Fire and flood reports are checked by the team's drone (straight flight at 54 km/h, 6 s of filming); chemical leaks and other reports need the team on the ground (road network, 12 s on site). Each new citizen report gets the nearest free team automatically (the room can send one when none is free); it drives on the road network (closures respected) on a wall clock sped up ×10, then sends one of five field reports, chosen at random per report (three confirm at different strengths, two find nothing). Accepting a report closes hospitals and shelters within 500 m; they reopen when the incident is closed. |
| Situation report | **UI addition** (`src/ops/situation.ts`). "تشغيل الحساب" moves the incident to in progress; after the calculation and 10 s of processing, a report says the situation is under control (the incident moves to contained) or out of control (it stays in progress), from the scenario's results: affected area, buildings and people inside it, hospitals or shelters reached, and whether it is still growing. Fixed thresholds per hazard type, tuned on the training city. Out of control: the incident is escalated to high severity; the room can order an evacuation (citizens whose report lies inside the radius get an alert with the way out), send the suggested units (3 to 14, by hazard size) in one step, and ask for a re-evaluation that counts the units working on the incident. If the city's 9 suitable units are not enough, the response escalates: stage 2 brings up to 4 regional support units in from the nearest city edge and can widen the evacuation (×1.5, up to 3 km); stage 3 declares a disaster, alerts every citizen in the app and brings national support for the units still missing. Most scenarios end at stage 1; a large woodland fire reaches stage 2; the earthquake needs stage 3. |
| Earthquake reports | **UI addition** (`src/ops/seismic.ts`, `src/ops/QuakeDecision.tsx`). No verification team: the operations room reads its seismometer. Each earthquake report opens a window with the recorded trace, EMS-98 intensity, peak ground acceleration and a recommendation (accept from intensity V). Accepting opens one city-wide earthquake incident, sends the earthquake alert to every user of the citizen app (drop, cover and hold on while it shakes; after it stops, leave the building and wait in an open place away from buildings, glass, power lines and trees), and starts the damage calculation. Later earthquake reports join that incident. Simulated readings, fixed per report (about one in five weak). |
| All-clear | **UI addition** (`src/ops/alerts.ts`). "إعلان انتهاء الخطر" ends the alerts of an incident and shows citizens a green message with what to check first (per hazard type). Closing an incident that alerted citizens sends it too. Everyone sees it after a city-wide alert; after an evacuation order, those whose report lay inside it. |
| Operations log and after-action report | **UI addition** (`src/ops/AfterAction.tsx`). Every action that matters writes a line with time and who did it (reports, verification, decisions, calculation, situation reports, alerts, units, support, status). Each incident shows its log; "تقرير ما بعد الحادثة" opens a printable report (summary, units, timeline) that the browser saves as PDF. |
| Statistics | **UI addition** (`src/ops/Stats.tsx`). Reports by outcome and hazard type, false-report share, decision time, drone against ground verification (with the time drones saved on the same trips), incidents and escalations, unit use. |
| Injured and hospitals | **UI addition** (`injuredEstimate` in `src/ops/situation.ts`, `transportPatients` in the store). After the calculation, injured = a share of the people in damaged buildings by hazard (fire 3%, flood 1%, chemical 5%, earthquake 4%), never fewer than reported. With an ambulance on the incident, "نقل المصابين إلى المشافي" fills the nearest reachable open hospital, then the next; a full hospital shows as unavailable and drops out of the guidance. When all are full, the rest go to hospitals outside the city. Shown in the incident panel, the log, the statistics and the after-action report. |
| User guide | `docs/guide/user-guide.html` and its PDF: an Arabic guide for the teacher (roles, every feature, a 10-minute demo scenario). Re-make the PDF with Edge: `msedge --headless=new --no-pdf-header-footer --print-to-pdf=user-guide.pdf user-guide.html`. |
| Road closures, hospital/shelter status and capacity | Local state, shaped like Madar's operations commands (`create_closure`, `update_closure`, `update_facility`). Closures use Madar's overlap rule (a road closed at any moment of the window is out for the whole window) and apply to unit routes, the assessment and citizen guidance. A facility that is not "open" is not suggested; available = capacity − occupied − reserved. |
| Sign-in | Demo sign-in with no password (`src/auth/`): roles citizen and operations staff, accounts remembered in the browser, one account per tab. Citizens see only their own reports; the operations room is staff-only. Replace with Clerk (as in Madar's backend) when the API is connected. |
| Citizen guidance (way out, nearest shelter and hospital, flagged roads) | Stand-in (`src/api/mock/guidance.ts`): a buffer around the reported point until the incident has a finished run, then that run's assessment over its first hour. Walking routes; flagged roads cost more instead of being removed, because the person may already be inside. Needs a backend endpoint later. |

## Connecting Haidar's backend

1. Copy `.env.example` to `.env.local`, set `VITE_API_MODE=http` and `VITE_API_BASE_URL`.
   Keys go only in `.env.local` (git-ignored), never in code or chat.
2. Fill `src/api/http.ts` and the `http` branches in `src/api/client.ts`, mapping responses onto
   `src/api/contracts.ts`. The screens only use those types, so they do not change.

## Project rules the UI keeps

- Never shows "safe": `not_flagged` is labelled as "not flagged", with that caveat.
- Hazard cells are drawn at their real 100 m resolution (no smoothing into false detail).
- No route → "unreachable" with the reason, never a straight line.
- Wind is "from"; the compass arrow points where it blows to.
- No real basemap under the fictional roads.

## Token usage

`node tools/token-counter.mjs` sums Claude's token usage for this project from the session
transcripts listed in `tools/token-sessions.json` (add new session ids there).
