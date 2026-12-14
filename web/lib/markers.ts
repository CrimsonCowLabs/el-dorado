// Markers (ADR-0010, eodgooch/OpenTerminal#174): one-time timestamps kept on the server, such as
// setup.completedAt, which says the Setup Wizard was finished or skipped. Mirrors the
// server's GET /api/markers and PUT /api/markers/:name (server/src/routes/markers.ts).
// The Tour (eodgooch/OpenTerminal#175) sets tour.completedAt through useMarker.

export const MARKERS_PATH = "/api/markers";

/** The react-query key the markers are cached under. */
export const MARKERS_QUERY_KEY = ["markers"];

/** Each marker's ISO 8601 time, or null while it has never been set. */
export type MarkersResponse = { markers: Record<string, string | null> };

/** Where a PUT sets one marker. */
export function markerPath(name: string): string {
  return `${MARKERS_PATH}/${encodeURIComponent(name)}`;
}

/** The markers after `name` is set at `at`, for showing the change before the server answers. */
export function withMarkerSet(markers: MarkersResponse | undefined, name: string, at: string): MarkersResponse {
  return { markers: { ...markers?.markers, [name]: markers?.markers[name] ?? at } };
}
