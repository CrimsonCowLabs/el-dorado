"use client";

// The example plugin's web entry. Registers one widget that calls the plugin's own server
// route through the web app's normal /api proxy (which attaches the API key server-side).
// Shipped as TSX source: the web build compiles it (see web/next.config.ts).

import { useCallback, useEffect, useState } from "react";
import type { PluginWidgetInstance, WebPluginEntry } from "@openterminal/plugin-api";

type Proverb = { topic: string; proverb: string; servedAt: string };

type State = { status: "loading" } | { status: "error"; message: string } | { status: "ok"; data: Proverb };

function makeProverbWidget(url: string) {
  return function ExampleProverbWidget(_props: { widget: PluginWidgetInstance }) {
    const [state, setState] = useState<State>({ status: "loading" });

    const load = useCallback(async () => {
      setState({ status: "loading" });
      try {
        const res = await fetch(url, { cache: "no-store" });
        const body = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(body.error ?? `HTTP ${res.status}`);
        setState({ status: "ok", data: body as Proverb });
      } catch (err) {
        setState({ status: "error", message: err instanceof Error ? err.message : String(err) });
      }
    }, []);

    useEffect(() => {
      void load();
    }, [load]);

    return (
      <div className="p-2">
        {state.status === "loading" && <div className="dim">Loading proverb…</div>}
        {state.status === "error" && <div className="down">Error: {state.message}</div>}
        {state.status === "ok" && (
          <>
            <div className="dim text-[10px] uppercase">{state.data.topic}</div>
            <div className="amber py-1">&ldquo;{state.data.proverb}&rdquo;</div>
            <div className="dim text-[10px]">served {new Date(state.data.servedAt).toLocaleTimeString()} by the example plugin</div>
          </>
        )}
        <button className="term-btn mt-1" onClick={() => void load()}>
          ANOTHER
        </button>
      </div>
    );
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
};

export default registerExampleWidgets;
