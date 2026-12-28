"use client";

import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { useEffect, useRef, useState, type KeyboardEvent, type MouseEvent as ReactMouseEvent } from "react";
import { appPageOf, appTabOf, appTabs, isHere, WORKSPACE_PATH } from "../lib/appPages";
import { nextMenuIndex } from "../lib/menuKeys";
import { pluginsPageHref } from "../lib/pluginsPage";
import { settingsHref } from "../lib/settingsPage";
import { useTerminal } from "../store/terminal";
import { useLeaveGuard } from "./leaveGuard";
import { useShownPluginPages } from "./useShownPluginPages";

/** Below this width the TopBar's tabs fold into the user menu (ADR-0018). Tailwind's
 * `min-[720px]:` hides the tabs row at the same width. */
export const NARROW_QUERY = "(max-width: 719px)";

function useNarrow(): boolean {
  const [narrow, setNarrow] = useState(false);
  useEffect(() => {
    const query = window.matchMedia?.(NARROW_QUERY);
    if (!query) return;
    setNarrow(query.matches);
    const onChange = () => setNarrow(query.matches);
    query.addEventListener("change", onChange);
    return () => query.removeEventListener("change", onChange);
  }, []);
  return narrow;
}

const ITEM =
  "block w-full text-left px-3 py-1.5 whitespace-nowrap hover:bg-[#1f1a10] hover:text-[var(--amber)] focus:bg-[#1f1a10] focus:text-[var(--amber)] focus:outline-none";

/**
 * The TopBar's user menu (#52, ADR-0018): a dropdown under the signed-in username holding
 * Plugins and Users (for an Admin, #64, #67), Tour, Command Palette (⌘K) and Sign out, which replaced the ⏻ button. Below about
 * 720px wide it also holds the page tabs, Plugin pages' included (#146). It opens on click, or with the arrow keys from its
 * button, which moves focus to the first (or last) item; the arrows, Home and End move between
 * items, and Esc, Tab or a click outside close it.
 */
export default function UserMenu({
  username,
  admin = false,
  newTourSteps = false,
}: {
  username?: string;
  /** Whether the User is an Admin, who alone sees Plugins and Users (ADR-0021, #64, #67). */
  admin?: boolean;
  newTourSteps?: boolean;
}) {
  const [open, setOpen] = useState(false);
  // The item to focus once the menu has rendered open.
  const [focusOnOpen, setFocusOnOpen] = useState<"first" | "last">("first");
  const containerRef = useRef<HTMLDivElement>(null);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const pathname = usePathname();
  const router = useRouter();
  const confirmLeave = useLeaveGuard();
  const narrow = useNarrow();
  const setCommandOpen = useTerminal((s) => s.setCommandOpen);
  const setTourOpen = useTerminal((s) => s.setTourOpen);
  const current = appPageOf(pathname);
  // Where the tabs fold, the Plugin pages' tabs (ADR-0027, #146) fold with them.
  const tabs = appTabs(useShownPluginPages());
  const currentTab = appTabOf(pathname);

  const items = () => Array.from(menuRef.current?.querySelectorAll<HTMLElement>('[role="menuitem"]') ?? []);

  useEffect(() => {
    if (!open) return;
    const all = items();
    (focusOnOpen === "last" ? all[all.length - 1] : all[0])?.focus();
    const onPointerDown = (e: MouseEvent) => {
      if (!containerRef.current?.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener("mousedown", onPointerDown);
    return () => document.removeEventListener("mousedown", onPointerDown);
  }, [open, focusOnOpen]);

  const close = (refocus = false) => {
    setOpen(false);
    if (refocus) buttonRef.current?.focus();
  };

  const onButtonKeyDown = (e: KeyboardEvent<HTMLButtonElement>) => {
    if (e.key !== "ArrowDown" && e.key !== "ArrowUp") return;
    e.preventDefault();
    setFocusOnOpen(e.key === "ArrowUp" ? "last" : "first");
    setOpen(true);
  };

  const onMenuKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.key === "Escape") {
      // Esc closes only the menu, never something behind it.
      e.preventDefault();
      e.stopPropagation();
      close(true);
      return;
    }
    if (e.key === "Tab") {
      close();
      return;
    }
    const all = items();
    const next = nextMenuIndex(e.key, all.indexOf(document.activeElement as HTMLElement), all.length);
    if (next === null) return;
    e.preventDefault();
    all[next]?.focus();
  };

  /** A link in the menu: closes it, and asks first when it leaves a page with unsaved edits. */
  const onLinkClick = (href: string) => (e: ReactMouseEvent<HTMLAnchorElement>) => {
    if (!isHere(href, pathname) && !confirmLeave()) {
      e.preventDefault();
      return;
    }
    close();
  };

  // The Tour belongs to the Workspace (ADR-0018): from another page it goes there and starts.
  const takeTour = () => {
    if (current !== "workspace" && !confirmLeave()) return;
    close();
    setTourOpen(true);
    if (current !== "workspace") router.push(WORKSPACE_PATH);
  };

  const openPalette = () => {
    close();
    setCommandOpen(true);
  };

  const label = username || "Account";

  return (
    <div ref={containerRef} className="relative">
      <button
        ref={buttonRef}
        type="button"
        className="dim hover:text-[var(--amber)] relative flex items-center gap-1"
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={open ? "user-menu" : undefined}
        data-tour="user-menu"
        title={newTourSteps ? `${label}: the Tour has new steps` : label}
        onClick={() => {
          setFocusOnOpen("first");
          setOpen((o) => !o);
        }}
        onKeyDown={onButtonKeyDown}
      >
        <span className="max-w-32 truncate">{label}</span> ▾
        {newTourSteps && (
          <span className="absolute -top-0.5 -right-1 w-1.5 h-1.5 rounded-full bg-[var(--amber)]" aria-hidden="true" />
        )}
      </button>
      {open && (
        <div
          ref={menuRef}
          id="user-menu"
          role="menu"
          aria-label={`${label}'s menu`}
          className="absolute right-0 top-full mt-1 z-50 min-w-48 py-1 bg-[var(--panel)] border border-[var(--amber-dim)] text-[12px]"
          onKeyDown={onMenuKeyDown}
        >
          {narrow && (
            <>
              {tabs.map((page) => (
                <Link
                  key={page.id}
                  href={page.href}
                  role="menuitem"
                  tabIndex={-1}
                  aria-current={page.id === currentTab ? "page" : undefined}
                  className={`${ITEM} ${page.id === currentTab ? "amber" : ""}`}
                  onClick={onLinkClick(page.href)}
                >
                  {page.label}
                </Link>
              ))}
              <div role="separator" className="my-1 border-t border-[var(--border)]" />
            </>
          )}
          {admin && (
            <Link
              href={pluginsPageHref()}
              role="menuitem"
              tabIndex={-1}
              className={ITEM}
              onClick={onLinkClick(pluginsPageHref())}
            >
              Plugins
            </Link>
          )}
          {admin && (
            <Link
              href={settingsHref("users")}
              role="menuitem"
              tabIndex={-1}
              className={ITEM}
              onClick={onLinkClick(settingsHref("users"))}
            >
              Users
            </Link>
          )}
          <button type="button" role="menuitem" tabIndex={-1} className={`${ITEM} relative`} onClick={takeTour}>
            Tour
            {newTourSteps && <span className="amber"> · new steps</span>}
          </button>
          <button type="button" role="menuitem" tabIndex={-1} className={`${ITEM} flex justify-between gap-4`} onClick={openPalette}>
            Command Palette <span className="dim">⌘K</span>
          </button>
          <div role="separator" className="my-1 border-t border-[var(--border)]" />
          {/* Signing out (#17) ends the Web Session on the server; see app/auth/sign-out/route.ts. */}
          <form method="post" action="/auth/sign-out">
            <button type="submit" role="menuitem" tabIndex={-1} className={ITEM}>
              Sign out
            </button>
          </form>
        </div>
      )}
    </div>
  );
}
