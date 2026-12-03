// Placeholder for the real backend adapter.
//
// To fill in once Haidar shares the repo / API docs:
//   - base URL from VITE_API_BASE_URL (never commit keys; put them in .env.local)
//   - reports:      submit (with client_request_id for idempotency), list, review, confirm/reject
//   - runs:         request a run for (contextId, incidentId, scenarioId), poll status, read frames
//   - assessment:   facilities/roads classification for a time window, route requests
// Each response should be mapped onto the types in contracts.ts so the screens do not change.
// Geometry from the API must come as GeoJSON (ST_AsGeoJSON), not raw EWKB text.

export const API_BASE_URL = (import.meta.env.VITE_API_BASE_URL as string | undefined) ?? "";

export async function apiGet<T>(path: string, signal?: AbortSignal): Promise<T> {
  const res = await fetch(`${API_BASE_URL}${path}`, { signal, credentials: "include" });
  if (!res.ok) throw new Error(`الخادم رد بالحالة ${res.status} على ${path}`);
  return res.json() as Promise<T>;
}

export async function apiPost<T>(path: string, body: unknown, signal?: AbortSignal): Promise<T> {
  const res = await fetch(`${API_BASE_URL}${path}`, {
    method: "POST", signal, credentials: "include",
    headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
  });
  if (!res.ok) throw new Error(`الخادم رد بالحالة ${res.status} على ${path}`);
  return res.json() as Promise<T>;
}
