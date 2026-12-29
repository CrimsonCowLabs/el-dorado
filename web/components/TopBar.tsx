"use client";

import { marketSession } from "@crimsoncowlabs/el-dorado-market-calendar";
import { useQuery } from "@tanstack/react-query";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect, useState } from "react";
import { apiGet } from "../lib/api";
import { appTabOf, appTabs, isHere } from "../lib/appPages";
import { type BuildInfo, compareBuilds, webBuild } from "../lib/buildVersion";
import { compactMarketStatusLabel, marketStatusLabel } from "../lib/marketStatusLabel";
import { useDisabledPlugins } from "../lib/pluginAvailability";
import { activePluginTourSteps, useSeenTourSteps } from "../lib/pluginTourSteps";
import { hasNewTourSteps } from "../lib/tour";
import { aiAvailabilityQuery } from "../lib/aiAvailability";
import { statusQuery } from "../lib/status";
import { isAdminSession, webSessionQuery } from "../lib/useWebSession";
import { useTerminal } from "../store/terminal";
import AlertsLamp from "./AlertsLamp";
import FeedsLamp from "./FeedsLamp";
import { useLeaveGuard } from "./leaveGuard";
import UserMenu from "./UserMenu";
import { useShownPluginPages } from "./useShownPluginPages";

function Clock({ tz, label, className }: { tz: string; label: string; className: string }) {
  const [now, setNow] = useState<Date | null>(null);
  useEffect(() => {
    setNow(new Date());
    const t = setInterval(() => setNow(new Date()), 1000);
    return () => clearInterval(t);
  }, []);
  if (!now) return null;
  return (
    <span className={`dim tabular-nums ${className}`}>
      {label}{" "}
      <span className="text-[var(--text)]">
        {now.toLocaleTimeString("en-GB", { timeZone: tz, hour12: false })}
      </span>
    </span>
  );
}

/**
 * The TopBar (ADR-0018, #52), the same on every page and sticky at the top while a page scrolls:
 * the logo and the Workspace · Accounts · Settings tabs at the left, then one per switched-on
 * Plugin's page (ADR-0027, #146), the current page marked;
 * the Market Session, clocks and symbol search in the middle; the feeds lamp, the alerts lamp
 * (#165), AI lamp, build and user menu at the right. Leaving a page with unsaved edits by a tab asks first (see leaveGuard.ts).
 *
 * It is always one line (h-8): nothing in it wraps, and only the symbol search (never under
 * 220px from 1280px wide, 160px below, 96px on a phone) and the wide-screen feed list shrink.
 * Lower-priority items drop out at set widths instead of squeezing:
 * - below about 720px the tabs fold into the user menu;
 * - from 1024px the NY clock shows, from 1280px the Market Session too, abbreviated
 *   ("● OVERNIGHT · OPT CLOSED", the full name as its tooltip);
 * - from 1920px the full Market Session, the MIL, LDN and TYO clocks, and each healthy feed's
 *   latency beside the feeds lamp.
 * The feeds lamp (FeedsLamp.tsx) opens a popover with every feed's latency and last error. A
 * build mismatch always shows, as the ⚠ alone below 1024px with the builds in its tooltip.
 */
export default function TopBar() {
  const setCommandOpen = useTerminal((s) => s.setCommandOpen);
  const activeSymbol = useTerminal((s) => s.activeSymbol);
  const pathname = usePathname();
  const current = appTabOf(pathname);
  // The built-in pages' tabs, then a tab per switched-on Plugin's page (ADR-0027, #146).
  const tabs = appTabs(useShownPluginPages());
  const confirmLeave = useLeaveGuard();
  const { data: status } = useQuery(statusQuery);
  // Whether the signed-in User's AI assistant can answer, on their own LLM Provider or a shared one (#69).
  const { data: ai } = useQuery(aiAvailabilityQuery);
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

  const marketNow = marketSession(new Date());
  const market = marketStatusLabel(marketNow);
  const compactMarket = compactMarketStatusLabel(marketNow);

  return (
    <header
      data-tour="topbar"
      className="sticky top-0 z-40 flex items-center gap-2 sm:gap-3 xl:gap-4 px-3 h-8 bg-[var(--panel-2)] border-b border-[var(--border)] text-[11px] whitespace-nowrap shrink-0"
    >
      <span className="amber font-bold tracking-widest">EL DORADO</span>
      <nav aria-label="Pages" className="hidden min-[720px]:flex items-center gap-3" data-tour="tabs">
        {tabs.map((page) => {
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
                if (!isHere(page.href, pathname) && !confirmLeave()) e.preventDefault();
              }}
            >
              {page.label}
            </Link>
          );
        })}
      </nav>
      {/* The Market Session: abbreviated from 1280px, in full from 1920px and in its tooltip. */}
      <span className={`hidden xl:inline ${market.className}`} title={market.text}>
        <span className="min-[1920px]:hidden" aria-hidden="true">
          ● {compactMarket.text}
        </span>
        <span className="hidden min-[1920px]:inline" aria-hidden="true">
          ● {market.text}
        </span>
        <span className="sr-only">{market.text}</span>
      </span>
      <Clock tz="America/New_York" label="NY" className="hidden lg:inline" />
      <Clock tz="Europe/Rome" label="MIL" className="hidden min-[1920px]:inline" />
      <Clock tz="Europe/London" label="LDN" className="hidden min-[1920px]:inline" />
      <Clock tz="Asia/Tokyo" label="TYO" className="hidden min-[1920px]:inline" />
      <button
        className="term-btn flex grow-0 shrink basis-md items-center gap-2 min-w-[96px] sm:min-w-[160px] xl:min-w-[220px] max-w-md text-left dim"
        data-tour="command-palette"
        onClick={() => setCommandOpen(true)}
      >
        <span className="min-w-0 truncate">{activeSymbol} — search symbol…</span>
        <span className="ml-auto shrink-0">⌘K</span>
      </button>
      <FeedsLamp providers={status?.providers} />
      <AlertsLamp />
      <span className={ai?.available ? "up" : "dim"}>AI {ai?.available ? "●" : "○"}</span>
      {build.mismatch ? (
        // A mismatch always shows: the ⚠ alone below 1024px, which keeps the label for its tooltip and screen readers.
        <span className="down" title={build.title}>
          ⚠<span className="hidden lg:inline"> {build.label}</span>
          <span className="sr-only lg:hidden">{build.label}</span>
        </span>
      ) : (
        <span className="dim hidden sm:inline" title={build.title}>
          {build.label}
        </span>
      )}
      <UserMenu username={session?.username} admin={isAdminSession(session) === true} newTourSteps={newTourSteps} />
    </header>
  );
}
