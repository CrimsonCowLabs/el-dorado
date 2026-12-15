"use client";

import { marketSession } from "@crimsoncowlabs/el-dorado-market-calendar";
import { useQuery } from "@tanstack/react-query";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect, useState } from "react";
import { apiGet } from "../lib/api";
import { APP_PAGES, appPageOf } from "../lib/appPages";
import { type BuildInfo, compareBuilds, webBuild } from "../lib/buildVersion";
import { marketStatusLabel } from "../lib/marketStatusLabel";
import { useDisabledPlugins } from "../lib/pluginAvailability";
import { activePluginTourSteps, useSeenTourSteps } from "../lib/pluginTourSteps";
import { hasNewTourSteps } from "../lib/tour";
import { statusQuery } from "../lib/status";
import { useTerminal } from "../store/terminal";
import { useLeaveGuard } from "./leaveGuard";
import UserMenu from "./UserMenu";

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

/** The signed-in username, for the user menu (#52). The page gate already made sure there is one. */
const webSessionQuery = {
  queryKey: ["web-session"],
  queryFn: async () => {
    const res = await fetch("/auth/session", { cache: "no-store" });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return (await res.json()) as { signedIn: boolean; username?: string };
  },
  staleTime: Infinity,
};

/**
 * The TopBar (ADR-0018, #52), the same on every page and sticky at the top while a page scrolls:
 * the logo and the Workspace · Accounts · Settings tabs at the left, the current page marked;
 * the Market Session, clocks, symbol search and feed status in the middle; the build and the
 * user menu at the right. Below about 720px wide the tabs fold into the user menu. Leaving a
 * page with unsaved edits by a tab asks first (see leaveGuard.ts).
 */
export default function TopBar() {
  const setCommandOpen = useTerminal((s) => s.setCommandOpen);
  const activeSymbol = useTerminal((s) => s.activeSymbol);
  const pathname = usePathname();
  const current = appPageOf(pathname);
  const confirmLeave = useLeaveGuard();
  const { data: status } = useQuery(statusQuery);
  const { data: session } = useQuery(webSessionQuery);
  // Same cadence as /api/status, so a rebuilt-and-restarted API shows up without a reload.
  const { data: apiBuild } = useQuery({
    queryKey: ["version"],
    queryFn: () => apiGet<BuildInfo>("/api/version"),
    refetchInterval: 30_000,
  });
  const build = compareBuilds(webBuild(), apiBuild);
  // The "new tour steps" dot (eodgooch/OpenTerminal#178): a switched-on Plugin has a step the user hasn't toured.
  // Enabling a Plugin never starts the Tour itself; this dot, on the user menu and its Tour item, is the only hint.
  const disabledPlugins = useDisabledPlugins((s) => s.disabled);
  const seenTourSteps = useSeenTourSteps((s) => s.seen);
  const newTourSteps = hasNewTourSteps(
    activePluginTourSteps(disabledPlugins).map((s) => s.id),
    seenTourSteps
  );

  const market = marketStatusLabel(marketSession(new Date()));
  const healthy = status?.providers.filter((p) => p.ok > 0) ?? [];

  return (
    <header
      data-tour="topbar"
      className="sticky top-0 z-40 flex items-center gap-4 px-3 h-8 bg-[var(--panel-2)] border-b border-[var(--border)] text-[11px] shrink-0"
    >
      <span className="amber font-bold tracking-widest">EL DORADO</span>
      <nav aria-label="Pages" className="hidden min-[720px]:flex items-center gap-3" data-tour="tabs">
        {APP_PAGES.map((page) => {
          const isCurrent = page.id === current;
          return (
            <Link
              key={page.id}
              href={page.href}
              aria-current={isCurrent ? "page" : undefined}
              className={
                isCurrent
                  ? "amber border-b border-[var(--amber)]"
                  : "dim hover:text-[var(--amber)] border-b border-transparent"
              }
              onClick={(e) => {
                // A section of the Settings page with unsaved edits asks before going (#51).
                if (page.href !== pathname.replace(/\/+$/, "") && !confirmLeave()) e.preventDefault();
              }}
            >
              {page.label}
            </Link>
          );
        })}
      </nav>
      <span className={market.className}>● {market.text}</span>
      <span className="hidden xl:contents">
        <Clock tz="America/New_York" label="NY" />
        <Clock tz="Europe/Rome" label="MIL" />
        <Clock tz="Europe/London" label="LDN" />
        <Clock tz="Asia/Tokyo" label="TYO" />
      </span>
      <button
        className="term-btn flex-1 max-w-md text-left dim min-w-0 truncate"
        data-tour="command-palette"
        onClick={() => setCommandOpen(true)}
      >
        {activeSymbol} — search symbol… <span className="float-right">⌘K</span>
      </button>
      <span className="dim ml-auto hidden lg:inline truncate">
        feeds:{" "}
        {healthy.length > 0
          ? healthy.map((p) => `${p.name} ${p.lastLatencyMs ?? "—"}ms`).join(" · ")
          : "connecting…"}
      </span>
      <span className={`ml-auto lg:ml-0 ${status?.ai ? "up" : "dim"}`}>AI {status?.ai ? "●" : "○"}</span>
      <span className={build.mismatch ? "down" : "dim hidden sm:inline"} title={build.title}>
        {build.mismatch ? "⚠ " : ""}
        {build.label}
      </span>
      <UserMenu username={session?.username} newTourSteps={newTourSteps} />
    </header>
  );
}
