"use client";

import { marketSession } from "@crimsoncowlabs/el-dorado-market-calendar";
import { useQuery } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { apiGet } from "../lib/api";
import { type BuildInfo, compareBuilds, webBuild } from "../lib/buildVersion";
import { marketStatusLabel } from "../lib/marketStatusLabel";
import { useDisabledPlugins } from "../lib/pluginAvailability";
import { activePluginTourSteps, useSeenTourSteps } from "../lib/pluginTourSteps";
import { hasNewTourSteps } from "../lib/tour";
import { statusQuery } from "../lib/status";
import { useTerminal } from "../store/terminal";

function Clock({ tz, label }: { tz: string; label: string }) {
  const [now, setNow] = useState<Date | null>(null);
  useEffect(() => {
    setNow(new Date());
    const t = setInterval(() => setNow(new Date()), 1000);
    return () => clearInterval(t);
  }, []);
  if (!now) return null;
  return (
    <span className="dim">
      {label}{" "}
      <span className="text-[var(--text)]">
        {now.toLocaleTimeString("en-GB", { timeZone: tz, hour12: false })}
      </span>
    </span>
  );
}

export default function TopBar() {
  const setCommandOpen = useTerminal((s) => s.setCommandOpen);
  const setSettingsOpen = useTerminal((s) => s.setSettingsOpen);
  const setTourOpen = useTerminal((s) => s.setTourOpen);
  const activeSymbol = useTerminal((s) => s.activeSymbol);
  const { data: status } = useQuery(statusQuery);
  // Same cadence as /api/status, so a rebuilt-and-restarted API shows up without a reload.
  const { data: apiBuild } = useQuery({
    queryKey: ["version"],
    queryFn: () => apiGet<BuildInfo>("/api/version"),
    refetchInterval: 30_000,
  });
  const build = compareBuilds(webBuild(), apiBuild);
  // The "new tour steps" dot (eodgooch/OpenTerminal#178): a switched-on Plugin has a step the user hasn't toured.
  // Enabling a Plugin never starts the Tour itself; this dot is the only hint.
  const disabledPlugins = useDisabledPlugins((s) => s.disabled);
  const seenTourSteps = useSeenTourSteps((s) => s.seen);
  const newTourSteps = hasNewTourSteps(
    activePluginTourSteps(disabledPlugins).map((s) => s.id),
    seenTourSteps
  );

  const market = marketStatusLabel(marketSession(new Date()));
  const healthy = status?.providers.filter((p) => p.ok > 0) ?? [];

  return (
    <header data-tour="topbar" className="flex items-center gap-4 px-3 h-8 bg-[var(--panel-2)] border-b border-[var(--border)] text-[11px] shrink-0">
      <span className="amber font-bold tracking-widest">EL DORADO</span>
      <span className={market.className}>● {market.text}</span>
      <Clock tz="America/New_York" label="NY" />
      <Clock tz="Europe/Rome" label="MIL" />
      <Clock tz="Europe/London" label="LDN" />
      <Clock tz="Asia/Tokyo" label="TYO" />
      <button
        className="term-btn flex-1 max-w-md text-left dim"
        data-tour="command-palette"
        onClick={() => setCommandOpen(true)}
      >
        {activeSymbol} — search symbol… <span className="float-right">⌘K</span>
      </button>
      <span className="dim ml-auto">
        feeds:{" "}
        {healthy.length > 0
          ? healthy.map((p) => `${p.name} ${p.lastLatencyMs ?? "—"}ms`).join(" · ")
          : "connecting…"}
      </span>
      <span className={status?.ai ? "up" : "dim"}>AI {status?.ai ? "●" : "○"}</span>
      <span className={build.mismatch ? "down" : "dim"} title={build.title}>
        {build.mismatch ? "⚠ " : ""}
        {build.label}
      </span>
      <button
        type="button"
        className="dim hover:text-[var(--amber)]"
        title="Settings"
        aria-label="Settings"
        data-tour="settings"
        onClick={() => setSettingsOpen(true)}
      >
        ⚙
      </button>
      <button
        type="button"
        className="dim hover:text-[var(--amber)] relative"
        title={newTourSteps ? "Take the tour: it has new steps" : "Take the tour"}
        aria-label={newTourSteps ? "Take the tour (new tour steps)" : "Take the tour"}
        data-tour="help"
        onClick={() => setTourOpen(true)}
      >
        ?
        {newTourSteps && (
          <span className="absolute -top-0.5 -right-1 w-1.5 h-1.5 rounded-full bg-[var(--amber)]" aria-hidden="true" />
        )}
      </button>
      {/* Signing out (#17) ends the Web Session on the server; see app/auth/sign-out/route.ts. */}
      <form method="post" action="/auth/sign-out" className="contents">
        <button type="submit" className="dim hover:text-[var(--amber)]" title="Sign out" aria-label="Sign out">
          ⏻
        </button>
      </form>
    </header>
  );
}
