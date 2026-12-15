"use client";

import { useEffect, useRef, useState, type KeyboardEvent } from "react";
import { feedHealth, inlineFeedList, providerFailing, providerHealthy } from "../lib/feedHealth";
import type { ProviderStatus } from "../lib/status";

function providerClass(p: ProviderStatus): string {
  if (providerFailing(p)) return "amber";
  return providerHealthy(p) ? "up" : "dim";
}

/**
 * The TopBar's feeds lamp: one `FEEDS ●` for GET /api/status's market-data providers, green when
 * none is failing, amber when any is, dim while connecting. A click, or Enter/Space on it, opens
 * a popover with each provider's last latency and last error; Esc closes it and puts focus back
 * on the lamp, as do Tab and a click outside (the same as the user menu). On a wide screen
 * (1920px and up) the healthy providers' latencies also show inline beside it, cut short with an
 * ellipsis when the bar runs out of room.
 */
export default function FeedsLamp({ providers }: { providers: ProviderStatus[] | undefined }) {
  const [open, setOpen] = useState(false);
  const containerRef = useRef<HTMLDivElement>(null);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const popoverRef = useRef<HTMLDivElement>(null);
  const health = feedHealth(providers);
  const inline = inlineFeedList(providers);

  useEffect(() => {
    if (!open) return;
    popoverRef.current?.focus();
    const onPointerDown = (e: MouseEvent) => {
      if (!containerRef.current?.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener("mousedown", onPointerDown);
    return () => document.removeEventListener("mousedown", onPointerDown);
  }, [open]);

  const close = (refocus = false) => {
    setOpen(false);
    if (refocus) buttonRef.current?.focus();
  };

  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    if (!open) return;
    if (e.key === "Escape") {
      // Esc closes only the popover, never something behind it.
      e.preventDefault();
      e.stopPropagation();
      close(true);
    } else if (e.key === "Tab" && e.target === popoverRef.current) {
      close();
    }
  };

  // Only the wide-screen list shrinks: below 1920px the lamp keeps its width.
  return (
    <div className="ml-auto flex shrink-0 items-center gap-2 min-[1920px]:shrink min-[1920px]:min-w-0">
      <div ref={containerRef} className="relative shrink-0" onKeyDown={onKeyDown}>
        <button
          ref={buttonRef}
          type="button"
          className="dim hover:text-[var(--amber)] flex items-center gap-1 focus-visible:outline focus-visible:outline-1 focus-visible:outline-[var(--amber)]"
          aria-haspopup="dialog"
          aria-expanded={open}
          aria-controls={open ? "feeds-status" : undefined}
          aria-label={health.label}
          title={health.label}
          onClick={() => setOpen((o) => !o)}
        >
          FEEDS{" "}
          <span className={health.className} aria-hidden="true">
            {health.state === "connecting" ? "○" : "●"}
          </span>
        </button>
        {open && (
          <div
            ref={popoverRef}
            id="feeds-status"
            role="dialog"
            aria-label="Feed status"
            tabIndex={-1}
            className="absolute right-0 top-full mt-1 z-50 w-max min-w-56 max-w-[min(28rem,calc(100vw-1.5rem))] py-1 bg-[var(--panel)] border border-[var(--amber-dim)] text-[12px] whitespace-normal focus:outline-none"
          >
            <div className="px-3 py-1 dim">
              {health.state === "connecting" ? "Connecting…" : `${health.healthy} of ${health.total} healthy`}
            </div>
            {(providers ?? []).length > 0 && (
              <ul className="border-t border-[var(--border)] pt-1">
                {(providers ?? []).map((p) => (
                  <li key={p.name} className="px-3 py-1">
                    <div className="flex items-baseline gap-4 whitespace-nowrap">
                      <span>
                        <span className={providerClass(p)} aria-hidden="true">
                          ●
                        </span>{" "}
                        {p.name}
                        {providerFailing(p) && <span className="sr-only"> (failing)</span>}
                      </span>
                      <span className="ml-auto dim tabular-nums">
                        {p.lastLatencyMs === null ? "—" : `${p.lastLatencyMs}ms`}
                      </span>
                    </div>
                    {p.lastError && (
                      <div className={`text-[11px] break-words ${providerFailing(p) ? "amber" : "dim"}`}>
                        {providerFailing(p) ? "" : "earlier: "}
                        {p.lastError}
                      </div>
                    )}
                  </li>
                ))}
              </ul>
            )}
          </div>
        )}
      </div>
      {inline && <span className="dim hidden min-[1920px]:block min-w-0 truncate">{inline}</span>}
    </div>
  );
}
