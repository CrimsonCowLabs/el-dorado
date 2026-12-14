// The Markers HTTP API (ADR-0010, eodgooch/OpenTerminal#174): the server-side, one-time timestamps the web app
// uses to decide whether to show onboarding (see MARKERS in config.ts).
//
//   GET /api/markers        -> { markers: { "setup.completedAt": "2026-…Z" | null, ... } }
//   PUT /api/markers/:name  -> the same body, after setting that Marker
//
// A PUT sets the Marker to now, or leaves it at the time it was first set; it takes no body.
// There is no way to unset one from the UI. A name that isn't a Marker answers 404, so the
// Settings this table also holds can't be written through here.
import { Router, type Express } from "express";
import { requireApiKey } from "../auth.js";
import { getMarker, isMarkerName, MARKERS, setMarker, type MarkerName } from "../config.js";

function markersBody(): { markers: Record<MarkerName, string | null> } {
  const markers = Object.fromEntries(MARKERS.map((name) => [name, getMarker(name) ?? null]));
  return { markers: markers as Record<MarkerName, string | null> };
}

const markersRouter = Router();

markersRouter.get("/", (_req, res) => {
  res.json(markersBody());
});

markersRouter.put("/:name", (req, res) => {
  const { name } = req.params;
  if (!isMarkerName(name)) return res.status(404).json({ error: `${name} isn't a marker.` });
  if (!getMarker(name)) setMarker(name);
  res.json(markersBody());
});

/** Mounts the Markers API at /api/markers behind the X-Api-Key check, like the Settings API. */
export function mountMarkerRoutes(app: Express): void {
  app.use("/api/markers", requireApiKey, markersRouter);
}
