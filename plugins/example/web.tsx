"use client";

// The example plugin's web entry. Registers one widget that calls the plugin's own server
// route through the web app's normal /api proxy (which attaches the API key server-side),
// and one Tour step pointing into that widget (Plugin API 1.1.0).
// Shipped as TSX source: the web build compiles it (see web/next.config.ts).
//
// The route it calls is proxied through the core's hosted-API client (ADR-0008, eodgooch/OpenTerminal#146), so
// this widget's state carries not just loading/ok/error but the four classified "unavailable"
// reasons the client can report, plus a deprecation notice -- see HostedApiFailureReason /
// HostedApiResult in @crimsoncowlabs/el-dorado-plugin-api.

import { useCallback, useEffect, useState } from "react";
import type { HostedApiFailureReason, PluginWidgetInstance, WebPluginEntry } from "@crimsoncowlabs/el-dorado-plugin-api";

type Proverb = { topic: string; proverb: string; servedAt: string };

/** The /proverb route's wire shape (server.js's `toResponse`): a classified reason on
 * failure, hosted data plus its fields on success, `deprecated` on both. */
type ProverbResponse =
  | ({ status: "ok" } & Proverb & { deprecated: boolean })
  | { status: HostedApiFailureReason; deprecated: boolean };

export type State =
  | { status: "loading" }
  | { status: "ok"; data: Proverb; deprecated: boolean }
  | { status: "unavailable"; reason: HostedApiFailureReason; deprecated: boolean }
  // Anything that isn't one of the four classified reasons above: our own /api proxy
  // unreachable, a malformed response, etc. Same "down"-styled fallback the original
  // widget used for every failure, kept for failures the hosted-API client never produces.
  | { status: "error"; message: string };

const UNAVAILABLE_MESSAGE: Record<HostedApiFailureReason, string> = {
  "missing-key": "Unavailable: no license key configured.",
  "invalid-key": "Unavailable: license key rejected or expired.",
  "rate-limited": "Unavailable: rate-limited by the hosted service, try again shortly.",
  unreachable: "Unavailable: hosted service unreachable.",
};

/** The data-tour id of the widget's ANOTHER button, which its tour step points at. */
const RELOAD_TOUR_TARGET = "example-proverb-another";

/** The widget's presentation, given a `State` -- split out from the data-fetching shell
 * below so it can be rendered directly in a test with no fetch/useEffect lifecycle to
 * drive (see web.test.tsx). Pure and exported; owns no state of its own. */
export function ProverbPanel({ state, onReload }: { state: State; onReload: () => void }) {
  return (
    <div className="p-2">
      {state.status === "loading" && <div className="dim">Loading proverb…</div>}
      {state.status === "unavailable" && <div className="down">{UNAVAILABLE_MESSAGE[state.reason]}</div>}
      {state.status === "error" && <div className="down">Error: {state.message}</div>}
      {state.status === "ok" && (
        <>
          <div className="dim text-[10px] uppercase">{state.data.topic}</div>
          <div className="amber py-1">&ldquo;{state.data.proverb}&rdquo;</div>
          <div className="dim text-[10px]">served {new Date(state.data.servedAt).toLocaleTimeString()} by the example plugin</div>
        </>
      )}
      {"deprecated" in state && state.deprecated && (
        <div className="dim text-[10px] mt-1">Please update the plugin: this hosted API is deprecated.</div>
      )}
      <button className="term-btn mt-1" data-tour={RELOAD_TOUR_TARGET} onClick={onReload}>
        ANOTHER
      </button>
    </div>
  );
}

function makeProverbWidget(url: string) {
  return function ExampleProverbWidget(_props: { widget: PluginWidgetInstance }) {
    const [state, setState] = useState<State>({ status: "loading" });

    const load = useCallback(async () => {
      setState({ status: "loading" });
      try {
        const res = await fetch(url, { cache: "no-store" });
        const body = (await res.json().catch(() => ({ status: "error" }))) as Partial<ProverbResponse>;
        if (body.status === "ok") {
          setState({ status: "ok", data: { topic: body.topic as string, proverb: body.proverb as string, servedAt: body.servedAt as string }, deprecated: Boolean(body.deprecated) });
        } else if (body.status && body.status in UNAVAILABLE_MESSAGE) {
          setState({ status: "unavailable", reason: body.status as HostedApiFailureReason, deprecated: Boolean(body.deprecated) });
        } else {
          setState({ status: "error", message: `HTTP ${res.status}` });
        }
      } catch (err) {
        setState({ status: "error", message: err instanceof Error ? err.message : String(err) });
      }
    }, []);

    useEffect(() => {
      void load();
    }, [load]);

    return <ProverbPanel state={state} onReload={() => void load()} />;
  };
}

const registerExampleWidgets: WebPluginEntry = (api) => {
  api.registerWidget({
    type: "example-proverb",
    title: "Example: Market Proverb",
    menuLabel: "EXAMPLE PROVERB",
    component: makeProverbWidget(api.routePath("/proverb")),
    symbolAware: false,
    defaultSize: { w: 4, h: 5 },
  });
  // Plugin API 1.1.0 (eodgooch/OpenTerminal#178): a step in the Tour, after the AI chat step. With the widget off
  // screen, the Tour offers Add it now, which adds this plugin's one widget.
  api.registerTourStep({
    id: "another",
    target: RELOAD_TOUR_TARGET,
    title: "Example: Market Proverb",
    body: "This widget comes from the example plugin. Click ANOTHER for a new market proverb from its own server route.",
  });
};

export default registerExampleWidgets;
