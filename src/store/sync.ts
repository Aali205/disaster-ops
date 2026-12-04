// Shares the app state between devices through one row of a Supabase table (see docs/realtime-sync.md).
// Without VITE_SYNC_URL and VITE_SYNC_KEY nothing here runs and each browser keeps its own state.
//
// Every device holds the whole state. A write only succeeds when the row is still at the version
// this device last saw; when another device wrote first, this device pulls the newer row, merges it
// with its own unsent changes (item by item, by id) and writes again. So two devices acting at the
// same moment both keep their changes.

import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { create } from "zustand";
import type { Persisted } from "./store";

const URL_ = (import.meta.env.VITE_SYNC_URL as string | undefined)?.trim();
const KEY = (import.meta.env.VITE_SYNC_KEY as string | undefined)?.trim();
const ROOM = (import.meta.env.VITE_SYNC_ROOM as string | undefined)?.trim() || "main";
const TABLE = "ops_rooms";
const POLL_MS = 4_000; // only reads the version number unless the row changed
const LOG_MAX = 600;

export const SYNC_ENABLED = !!(URL_ && KEY);

export type SyncStatus = "off" | "connecting" | "live" | "error";
/** Connection state for the top bar. */
export const useSync = create<{ status: SyncStatus; detail: string }>(() => ({ status: SYNC_ENABLED ? "connecting" : "off", detail: "" }));
const setStatus = (status: SyncStatus, detail = "") => useSync.setState({ status, detail });

// ---- merging ----

type WithId = { id: string };
/** JSON with sorted keys: the database (jsonb) does not keep key order. */
const key = (v: unknown): string => JSON.stringify(v, (_k, x) =>
  x && typeof x === "object" && !Array.isArray(x) ? Object.fromEntries(Object.entries(x).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))) : x);
const same = (a: unknown, b: unknown) => key(a) === key(b);

/** Three-way merge of one list: items this device changed since `base` win, everything else comes from `remote`. */
function mergeList<T extends WithId>(base: T[], local: T[], remote: T[]): T[] {
  const b = new Map(base.map((x) => [x.id, key(x)]));
  const l = new Map(local.map((x) => [x.id, x]));
  const changedHere = (x: T) => key(x) !== b.get(x.id);
  const out: T[] = [];
  const inRemote = new Set<string>();
  for (const r of remote) {
    inRemote.add(r.id);
    const mine = l.get(r.id);
    if (mine === undefined) { if (!b.has(r.id)) out.push(r); continue; } // new there, or removed here
    out.push(changedHere(mine) ? mine : r);
  }
  // new here, or removed there after this device changed it
  for (const mine of local) if (!inRemote.has(mine.id) && (!b.has(mine.id) || changedHere(mine))) out.push(mine);
  return out;
}

function mergeRecord<T>(base: Record<string, T>, local: Record<string, T>, remote: Record<string, T>): Record<string, T> {
  const toList = (r: Record<string, T>) => Object.entries(r).map(([id, v]) => ({ id, v }));
  return Object.fromEntries(mergeList(toList(base), toList(local), toList(remote)).map((e) => [e.id, e.v]));
}

/** The log only grows: keep every entry from both sides, oldest first. */
function mergeLog(local: Persisted["log"], remote: Persisted["log"]): Persisted["log"] {
  const all = new Map([...remote, ...local].map((e) => [e.id, e]));
  return [...all.values()].sort((a, b) => a.at.localeCompare(b.at)).slice(-LOG_MAX);
}

export function mergeState(base: Persisted, local: Persisted, remote: Persisted): Persisted {
  return {
    reports: mergeList(base.reports, local.reports, remote.reports),
    incidents: mergeList(base.incidents, local.incidents, remote.incidents),
    tasks: mergeList(base.tasks, local.tasks, remote.tasks),
    closures: mergeList(base.closures, local.closures, remote.closures),
    verifications: mergeList(base.verifications, local.verifications, remote.verifications),
    aidUnits: mergeList(base.aidUnits, local.aidUnits, remote.aidUnits),
    facilityStates: mergeRecord(base.facilityStates, local.facilityStates, remote.facilityStates),
    log: mergeLog(local.log, remote.log),
  };
}

// ---- syncing ----

interface Hooks {
  /** The state this device has now. */
  read: () => Persisted;
  /** Replace this device's state with one that came from the shared row. */
  apply: (p: Persisted) => void;
  /** Fill in fields an older row may lack. */
  normalise: (p: Partial<Persisted>) => Persisted;
}

let db: SupabaseClient | null = null;
let hooks: Hooks | null = null;
let base: Persisted | null = null; // the row's state as this device last saw it
let version = 0;                   // the row's version as this device last saw it (0 = not read yet)
let pushing = false, again = false, timer: ReturnType<typeof setTimeout> | undefined;

type Row = { version: number; state: Partial<Persisted> };

/** The shared row, or "same" when it is no newer than what this device has (checked cheaply first). */
async function readRow(): Promise<Row | "same" | null> {
  if (version) {
    const { data, error } = await db!.from(TABLE).select("version").eq("id", ROOM);
    if (error) throw error;
    if (data?.[0] && (data[0] as { version: number }).version <= version) return "same";
  }
  const { data, error } = await db!.from(TABLE).select("version,state").eq("id", ROOM);
  if (error) throw error;
  return (data?.[0] as Row | undefined) ?? null;
}

/** Take in a newer row: merge it with any changes this device has not sent yet. */
function takeIn(row: Row) {
  if (row.version <= version) return;
  const remote = hooks!.normalise(row.state);
  const local = hooks!.read();
  const merged = base ? mergeState(base, local, remote) : remote; // first contact: the shared room wins
  base = remote; version = row.version;
  if (!same(merged, local)) hooks!.apply(merged);
  if (!same(merged, remote)) changed();
}

async function pull() {
  const row = await readRow();
  if (row === "same") return;
  if (row) { takeIn(row); return; }
  // no room yet: this device creates it with its own state
  const state = hooks!.read();
  const { error } = await db!.from(TABLE).insert({ id: ROOM, version: 1, state });
  if (error && error.code !== "23505") throw error; // 23505: another device created it first
  if (!error) { base = state; version = 1; } else await pull();
}

async function push() {
  if (pushing) { again = true; return; }
  pushing = true;
  try {
    for (let tries = 0; tries < 8; tries++) {
      if (!version) await pull();
      const local = hooks!.read();
      if (base && same(local, base)) break;
      const { data, error } = await db!.from(TABLE)
        .update({ state: local, version: version + 1, updated_at: new Date().toISOString() })
        .eq("id", ROOM).eq("version", version).select("version");
      if (error) throw error;
      if (data && data.length) { base = local; version += 1; break; }
      await pull(); // someone wrote first: merge their row, then try again
    }
    setStatus("live");
  } catch (e) {
    setStatus("error", e instanceof Error ? e.message : String(e));
    clearTimeout(timer); timer = setTimeout(push, 5000);
  } finally {
    pushing = false;
    if (again) { again = false; void push(); }
  }
}

/** Call after every local change; writes are grouped over a short pause. */
export function changed() {
  if (!db) return;
  clearTimeout(timer);
  timer = setTimeout(push, 250);
}

async function refresh() {
  try { await pull(); setStatus("live"); }
  catch (e) { setStatus("error", e instanceof Error ? e.message : String(e)); }
}

export function startSync(h: Hooks) {
  if (!SYNC_ENABLED || db) return;
  hooks = h;
  db = createClient(URL_!, KEY!, { auth: { persistSession: false, autoRefreshToken: false } });
  void refresh();
  // realtime tells this device the row changed; the row itself is read over REST
  db.channel(`room:${ROOM}`)
    .on("postgres_changes", { event: "*", schema: "public", table: TABLE, filter: `id=eq.${ROOM}` }, () => void refresh())
    .subscribe();
  // safety net when the realtime connection drops
  setInterval(() => { if (!document.hidden) void refresh(); }, POLL_MS);
  document.addEventListener("visibilitychange", () => { if (!document.hidden) void refresh(); });
}
