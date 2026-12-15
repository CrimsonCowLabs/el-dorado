"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { createContext, useContext, useEffect, useState, type MouseEvent, type ReactNode } from "react";
import { confirmLeaving } from "../../lib/pluginsPage";
import { settingsHref, settingsSectionOf, SETTINGS_SECTIONS } from "../../lib/settingsPage";

const UnsavedEditsContext = createContext<(unsaved: boolean) => void>(() => {});

/** A section of the Settings page says whether it has unsaved edits, so leaving it asks first. */
export function useUnsavedEdits(unsaved: boolean) {
  const report = useContext(UnsavedEditsContext);
  useEffect(() => {
    report(unsaved);
    return () => report(false);
  }, [report, unsaved]);
}

/**
 * The Settings page's frame (#51, ADR-0018), around every section: a header with a link back
 * to the Workspace, and a left nav with a link per section, the one shown marked. Below about
 * 720px wide the nav sits above the section as a row. A section reports its unsaved edits with
 * useUnsavedEdits; while it has some, a link to another section or out of the page asks first
 * (as the Plugins page does between its items), and so does closing or reloading the tab.
 * Going on drops the edits, since the section they belong to unmounts.
 */
export default function SettingsShell({ children }: { children: ReactNode }) {
  const pathname = usePathname();
  const current = settingsSectionOf(pathname);
  const [unsaved, setUnsaved] = useState(false);

  useEffect(() => {
    if (!unsaved) return;
    const onBeforeUnload = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      e.returnValue = "";
    };
    window.addEventListener("beforeunload", onBeforeUnload);
    return () => window.removeEventListener("beforeunload", onBeforeUnload);
  }, [unsaved]);

  const guardLeaving = (e: MouseEvent<HTMLAnchorElement>) => {
    if (!confirmLeaving(unsaved, (q) => window.confirm(q))) e.preventDefault();
  };

  return (
    <UnsavedEditsContext.Provider value={setUnsaved}>
      <div className="flex flex-col h-screen text-[12px]">
        <header className="panel-title !cursor-default">
          <h1>SETTINGS</h1>
          <Link
            href="/"
            className="dim hover:text-[var(--amber)] normal-case tracking-normal font-normal"
            onClick={guardLeaving}
          >
            ← Workspace
          </Link>
        </header>
        <div className="flex flex-col min-[720px]:flex-row flex-1 overflow-hidden">
          <nav
            aria-label="Settings sections"
            className="shrink-0 flex min-[720px]:flex-col overflow-auto border-b min-[720px]:border-b-0 min-[720px]:border-r border-[var(--border)] min-[720px]:w-44"
          >
            {SETTINGS_SECTIONS.map((section) => {
              const isCurrent = section.id === current;
              const href = settingsHref(section.id);
              return (
                <Link
                  key={section.id}
                  href={href}
                  aria-current={isCurrent ? "page" : undefined}
                  className={`px-3 py-1.5 whitespace-nowrap ${
                    isCurrent ? "bg-[#1f1a10] text-[var(--amber)]" : "dim hover:text-[var(--amber)]"
                  }`}
                  onClick={(e) => {
                    // Only a link to this very URL keeps the section mounted: /settings and
                    // /settings/ai are separate routes, so going between them drops the draft too.
                    if (href !== pathname.replace(/\/+$/, "")) guardLeaving(e);
                  }}
                >
                  {section.label}
                </Link>
              );
            })}
          </nav>
          <div className="flex flex-col flex-1 overflow-hidden">{children}</div>
        </div>
      </div>
    </UnsavedEditsContext.Provider>
  );
}
