"use client";

// The example plugin's web entry. Registers one widget that calls the plugin's own server
// route through the web app's normal /api proxy (which attaches the API key server-side),
// one Tour step pointing into that widget (Plugin API 1.1.0), and a page, Proverbs, at
// /p/example (Plugin API 2.12.0, ADR-0027), whose views link to each other. One of its views,
// /p/example/closes/<symbol>, reads the symbol's whole daily history through the Plugin API's
// dailyPriceBars (2.12.0, #147) and says what it closed at on a day years ago. Its root says how
// many times the plugin's server entry has started, a count kept in its Plugin data directory
// (2.12.0, #150) and read from its own /starts route.
// Shipped as TSX source: the web build compiles it (see web/next.config.ts).
//
// The route it calls is proxied through the core's hosted-API client (ADR-0008, eodgooch/OpenTerminal#146), so
// this widget's state carries not just loading/ok/error but the four classified "unavailable"
// reasons the client can report, plus a deprecation notice -- see HostedApiFailureReason /
// HostedApiResult in @crimsoncowlabs/el-dorado-plugin-api.

import { useCallback, useEffect, useState } from "react";
import type {
  DailyPriceBarsResult,
  HostedApiFailureReason,
  PluginPageProps,
  PluginWidgetInstance,
  WebPluginApi,
  WebPluginEntry,
} from "@crimsoncowlabs/el-dorado-plugin-api";
import { TOPICS } from "./proverbs.js";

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

/** Fetches a proverb from the plugin's own route, as a `State`. */
async function fetchProverb(url: string): Promise<State> {
  try {
    const res = await fetch(url, { cache: "no-store" });
    const body = (await res.json().catch(() => ({ status: "error" }))) as Partial<ProverbResponse>;
    if (body.status === "ok") {
      return { status: "ok", data: { topic: body.topic as string, proverb: body.proverb as string, servedAt: body.servedAt as string }, deprecated: Boolean(body.deprecated) };
    }
    if (body.status && body.status in UNAVAILABLE_MESSAGE) {
      return { status: "unavailable", reason: body.status as HostedApiFailureReason, deprecated: Boolean(body.deprecated) };
    }
    return { status: "error", message: `HTTP ${res.status}` };
  } catch (err) {
    return { status: "error", message: err instanceof Error ? err.message : String(err) };
  }
}

function makeProverbWidget(url: string) {
  return function ExampleProverbWidget(_props: { widget: PluginWidgetInstance }) {
    const [state, setState] = useState<State>({ status: "loading" });

    const load = useCallback(async () => {
      setState({ status: "loading" });
      setState(await fetchProverb(url));
    }, []);

    useEffect(() => {
      void load();
    }, [load]);

    return <ProverbPanel state={state} onReload={() => void load()} />;
  };
}

/** The /starts route's answer (server.js): how many times the server entry has started, kept in
 * its Plugin data directory (Plugin API 2.12.0, #150); null while loading or if it can't be read. */
export type Starts = { count: number; firstStartedAt: string | null } | null;

/** Reads the start-up count from the plugin's own /starts route. */
async function fetchStarts(url: string): Promise<Starts> {
  try {
    const res = await fetch(url, { cache: "no-store" });
    return res.ok ? ((await res.json()) as Starts) : null;
  } catch {
    return null;
  }
}

/**
 * The page's views (Plugin API 2.12.0, ADR-0027): the topics at /p/example, and a topic's proverb
 * at /p/example/topic/<topic>, where ANOTHER moves to `?n=<next>` so the back button returns to
 * the proverb before. `state` is the topic view's proverb, and `starts` the start-up count the
 * root shows. Pure and exported, like ProverbPanel.
 */
export function ProverbsPageView({ path, query, Link, navigate, state, starts = null }: PluginPageProps & { state: State; starts?: Starts }) {
  const topic = path[0] === "topic" ? path[1] : undefined;
  if (path.length === 0) {
    return (
      <main className="p-3 flex flex-col gap-2">
        <h1 className="amber">Market proverbs</h1>
        <p className="dim">A page from the example plugin. Pick a topic:</p>
        <ul>
          {TOPICS.map((t) => (
            <li key={t}>
              <Link to={`/topic/${t}`} className="amber">{t}</Link>
            </li>
          ))}
        </ul>
        <p className="dim">
          Or, as the proverb goes, history rhymes: <Link to={`/closes/${CLOSES_SYMBOL}`} className="amber">{CLOSES_SYMBOL}&rsquo;s daily closes</Link>
        </p>
        {starts && starts.count > 0 && starts.firstStartedAt && (
          <p className="dim text-[10px]">
            The example plugin has started {starts.count} {starts.count === 1 ? "time" : "times"} since {starts.firstStartedAt}, counted in its data directory.
          </p>
        )}
      </main>
    );
  }
  if (!topic || path.length !== 2 || !TOPICS.some((t) => t === topic)) {
    return (
      <main className="p-3 flex flex-col gap-2">
        <h1 className="amber">No such topic</h1>
        <Link to="/" className="amber">All topics</Link>
      </main>
    );
  }
  const n = Number(query.get("n") ?? "1") || 1;
  return (
    <main className="p-3 flex flex-col gap-2 items-start">
      <h1 className="amber">Proverbs about {topic}</h1>
      <ProverbPanel state={state} onReload={() => navigate(`/topic/${topic}?n=${n + 1}`)} />
      <Link to="/" className="dim">All topics</Link>
    </main>
  );
}

/** The symbol the page's root links to for its daily closes. */
const CLOSES_SYMBOL = "SPY";

/** The daily-closes view's data: dailyPriceBars's answer, or `unsupported` in a core older than 2.12.0. */
export type ClosesState = { status: "loading" } | { status: "unsupported" } | DailyPriceBarsResult;

const day = (time: number) => new Date(time * 1000).toISOString().slice(0, 10);

/**
 * The page's daily-closes view, /p/example/closes/<symbol> (Plugin API 2.12.0, #147): how far
 * back the symbol's daily history goes, its latest close, and what it closed at on the day
 * `?on=<YYYY-MM-DD>` names (or the trading day before it), with links to 1, 5 and 10 years
 * before its latest bar. Pure and exported, like ProverbPanel.
 */
export function DailyClosesView({ symbol, on, state, Link }: { symbol: string; on: string | null; state: ClosesState } & Pick<PluginPageProps, "Link">) {
  const back = <Link to="/" className="dim">All topics</Link>;
  if (state.status === "loading") return <main className="p-3"><div className="dim">Loading {symbol}&rsquo;s daily closes…</div>{back}</main>;
  if (state.status === "unsupported") return <main className="p-3"><div className="down">Daily closes need El Dorado with Plugin API 2.12.0 or later.</div>{back}</main>;
  if (state.status === "no_price_data") return <main className="p-3"><div className="down">There is no price data for {symbol}.</div>{back}</main>;
  if (state.status === "unavailable") return <main className="p-3"><div className="down">{symbol}&rsquo;s prices are unavailable right now: {state.message}</div>{back}</main>;
  const { bars } = state;
  if (bars.length === 0) return <main className="p-3"><div className="dim">No daily closes for {symbol}.</div>{back}</main>;
  const first = bars[0];
  const last = bars[bars.length - 1];
  const onTime = on && /^\d{4}-\d{2}-\d{2}$/.test(on) ? Date.parse(`${on}T00:00:00Z`) / 1000 : NaN;
  const onBar = Number.isFinite(onTime) ? [...bars].reverse().find((b) => b.time <= onTime) : undefined;
  const yearsBack = [1, 5, 10].map((n) => {
    const d = new Date(last.time * 1000);
    d.setUTCFullYear(d.getUTCFullYear() - n);
    return { n, date: d.toISOString().slice(0, 10) };
  });
  return (
    <main className="p-3 flex flex-col gap-2 items-start">
      <h1 className="amber">{symbol}&rsquo;s daily closes</h1>
      <p>
        {bars.length.toLocaleString("en-US")} trading days since {day(first.time)}. Latest close {last.close.toFixed(2)} on {day(last.time)}
        {state.stale ? " (stored, the providers are unavailable)" : ""}.
      </p>
      {on && (
        <p className="amber">
          {onBar
            ? `Closed at ${onBar.close.toFixed(2)} on ${day(onBar.time)}.`
            : `${symbol} has no close on or before ${on}.`}
        </p>
      )}
      <p className="dim">
        What did it close at{" "}
        {yearsBack.map(({ n, date }, i) => (
          <span key={n}>
            {i > 0 && ", "}
            <Link to={`/closes/${encodeURIComponent(symbol)}?on=${date}`} className="amber">{n} {n === 1 ? "year" : "years"} ago</Link>
          </span>
        ))}
        ?
      </p>
      {back}
    </main>
  );
}

/** A symbol's whole daily history, read through the Plugin API (2.12.0, #147), as the
 * daily-closes view's state. A core older than 2.12.0 has no dailyPriceBars. */
export async function loadCloses(api: Pick<WebPluginApi, "dailyPriceBars">, symbol: string): Promise<ClosesState> {
  if (typeof api.dailyPriceBars !== "function") return { status: "unsupported" };
  return api.dailyPriceBars(symbol);
}

function makeProverbsPage(url: string, startsUrl: string, api: WebPluginApi) {
  return function ExampleProverbsPage(props: PluginPageProps) {
    const [state, setState] = useState<State>({ status: "loading" });
    const [starts, setStarts] = useState<Starts>(null);
    const atRoot = props.path.length === 0;
    const [closes, setCloses] = useState<ClosesState>({ status: "loading" });
    const topic = props.path[0] === "topic" ? props.path[1] : undefined;
    const closesOf = props.path[0] === "closes" && props.path.length === 2 ? props.path[1].toUpperCase() : undefined;
    const n = props.query.get("n");

    useEffect(() => {
      if (!topic) return;
      let current = true;
      setState({ status: "loading" });
      void fetchProverb(`${url}?topic=${encodeURIComponent(topic)}`).then((next) => current && setState(next));
      return () => {
        current = false;
      };
    }, [topic, n]);

    useEffect(() => {
      if (!atRoot) return;
      let current = true;
      void fetchStarts(startsUrl).then((next) => current && setStarts(next));
      return () => {
        current = false;
      };
    }, [atRoot]);

    useEffect(() => {
      if (!closesOf) return;
      let current = true;
      setCloses({ status: "loading" });
      void loadCloses(api, closesOf).then((next) => current && setCloses(next));
      return () => {
        current = false;
      };
    }, [closesOf]);

    if (closesOf) return <DailyClosesView symbol={closesOf} on={props.query.get("on")} state={closes} Link={props.Link} />;
    return <ProverbsPageView {...props} state={state} starts={starts} />;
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
  // Plugin API 2.12.0 (ADR-0027): a page at /p/example, with a TopBar tab and a Command Palette
  // command. Optional, so the entry still loads in a core older than 2.12.0, which has none.
  api.registerPage?.({ label: "Proverbs", component: makeProverbsPage(api.routePath("/proverb"), api.routePath("/starts"), api) });
};

export default registerExampleWidgets;
