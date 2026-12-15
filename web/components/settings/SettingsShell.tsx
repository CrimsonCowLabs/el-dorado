"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { createContext, useCallback, useContext, useEffect, useState, type MouseEvent, type ReactNode } from "react";
import { confirmLeaving } from "../../lib/pluginsPage";
import { isServerSection, settingsHref, settingsNav, settingsSectionOf } from "../../lib/settingsPage";
import { useIsAdmin } from "../../lib/useWebSession";
import { LeaveGuardContext } from "../leaveGuard";
import PageFrame from "../PageFrame";

const UnsavedEditsContext = createContext<(unsaved: boolean) => void>(() => {});

/** A section of the Settings page says whether it has unsaved edits, so leaving it asks first. */
export function useUnsavedEdits(unsaved: boolean) {
  const report = useContext(UnsavedEditsContext);
  useEffect(() => {
    report(unsaved);
    return () => report(false);
  }, [report, unsaved]);
}

/** What a User who isn't an Admin sees at a Server section's URL (#64). */
function AdminOnly() {
  return (
    <div className="p-3 overflow-auto flex-1">
      <p className="dim max-w-[560px]">Only an Admin can see and change the server&apos;s settings.</p>
    </div>
  );
}

/**
 * The Settings page's frame (#51, ADR-0018), around every section: the TopBar (#52), and a left
 * nav with a link per section, the one shown marked, in two groups (ADR-0021, #64): Personal for
 * every User, and Server for an Admin only, which no one else is shown. Below about 720px wide the nav sits above
 * the section as a row. A section reports its unsaved edits with useUnsavedEdits; while it has
 * some, a link to another section or out of the page (the TopBar's tabs and user menu, and the
 * Command Palette, included) asks first, as the Plugins page does between its items, and so
 * does closing or reloading the tab. Going on drops the edits, since the section they belong
 * to unmounts.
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

  // A Server section is shown to an Admin alone: to anyone else it says so, and until it's known
  // whether the User is an Admin it shows nothing. The API refuses their changes either way.
  const admin = useIsAdmin();
  const serverSection = current !== undefined && isServerSection(current);
  const shown = !serverSection || admin === true ? children : admin === false ? <AdminOnly /> : null;

  const confirmLeave = useCallback(() => confirmLeaving(unsaved, (q) => window.confirm(q)), [unsaved]);
  const guardLeaving = (e: MouseEvent<HTMLAnchorElement>) => {
    if (!confirmLeave()) e.preventDefault();
  };

  return (
    <UnsavedEditsContext.Provider value={setUnsaved}>
      <LeaveGuardContext.Provider value={confirmLeave}>
        <PageFrame>
          <h1 className="sr-only">Settings</h1>
          <div className="flex flex-col min-[720px]:flex-row flex-1 min-h-0 overflow-hidden text-[12px]">
            <nav
              aria-label="Settings sections"
              className="shrink-0 flex min-[720px]:flex-col overflow-auto border-b min-[720px]:border-b-0 min-[720px]:border-r border-[var(--border)] min-[720px]:w-44"
            >
              {settingsNav(admin).map((group) => (
                <div
                  key={group.id}
                  role="group"
                  aria-labelledby={`settings-group-${group.id}`}
                  className="flex min-[720px]:flex-col items-center min-[720px]:items-stretch"
                >
                  <div
                    id={`settings-group-${group.id}`}
                    className="px-3 pt-1.5 min-[720px]:pt-3 pb-1.5 min-[720px]:pb-1 text-[10px] uppercase tracking-wider dim whitespace-nowrap"
                  >
                    {group.label}
                  </div>
                  {group.sections.map((section) => {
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
                </div>
              ))}
            </nav>
            <div className="flex flex-col flex-1 overflow-hidden">{shown}</div>
          </div>
        </PageFrame>
      </LeaveGuardContext.Provider>
    </UnsavedEditsContext.Provider>
  );
}
