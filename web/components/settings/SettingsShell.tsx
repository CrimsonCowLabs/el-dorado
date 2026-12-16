"use client";

import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { useCallback, useEffect, useRef, useState, type MouseEvent } from "react";
import "../board/board.css";
import "./settingsBoard.css";
import { PanelActivityContext, usePanelActivityState } from "./panelActivity";
import PanelBody from "./PanelBody";
import SettingsBoard from "./SettingsBoard";
import SettingsPanel from "./SettingsPanel";
import { UnsavedEditsContext } from "./unsavedEdits";
import { confirmLeaving, PLUGINS_PAGE_PATH } from "../../lib/pluginsPage";
import {
  FIRST_SETTINGS_ITEM,
  settingsItemGroup,
  settingsItemOf,
  type SettingsBoardRow,
  type SettingsItemId,
} from "../../lib/settingsBoard";
import { SETTINGS_PATH } from "../../lib/settingsPage";
import { useSettingsBoard } from "../../lib/useSettingsBoard";
import { LeaveGuardContext } from "../leaveGuard";
import PageFrame from "../PageFrame";

/** Below this width the board and the panel are two screens (settingsBoard.css). */
const NARROW_QUERY = "(max-width: 799.98px)";

/**
 * The Settings page (#51, ADR-0018), in the board world since #84 (#81): under the TopBar (#52),
 * a filter over one board of every item (SettingsBoard), and beside it a steel panel for the
 * item the URL names (`/settings/<item>`; `/settings` itself names the first). Below about 800px
 * the board fills the width, and an item's URL shows its panel alone with a link back to the
 * board.
 *
 * Today's section URLs (`/settings/ai`, …) and the Plugins page's (`/settings/plugins`,
 * `/settings/plugins/market-data`) are replaced by their first item's (settingsItemOf). A Server
 * item is shown to an Admin alone: anyone else is told it is an Admin's, and until it is known
 * whether the User is an Admin it shows nothing. The API refuses their changes either way.
 *
 * Each item's panel saves on its own (#85) and reports its unsaved edits with useUnsavedEdits,
 * which the shell keeps by item: that item's row is marked on the board, and while it has some,
 * opening another row or leaving the page (the TopBar's tabs and user menu, and the Command
 * Palette, included) asks first, and so does closing or reloading the tab. Going on drops the
 * edits, since the panel they belong to unmounts.
 *
 * Each panel also says what it is doing (panelActivity.ts, #87): while it saves or checks, its
 * row's lamp says so, and once a save is done, or a check's result changes, the row's value flips
 * and its lamp relights.
 */
export default function SettingsShell() {
  const pathname = usePathname();
  const router = useRouter();
  // What the panels say they are doing (#87): the board's saving and checking lamps, and its flips.
  const panels = usePanelActivityState();
  const board = useSettingsBoard({ saving: panels.saving, checking: panels.checking, llmCheck: panels.llmCheck });
  const path = pathname.replace(/\/+$/, "");

  // /settings/plugins goes to the first Plugin, so for an Admin it waits for the list.
  const waitsForPlugins = path === PLUGINS_PAGE_PATH && (board.admin === undefined || (board.admin && !board.pluginsSettled));
  const itemIds = board.groups.flatMap((g) => g.rows.map((r) => r.id));
  const resolved = waitsForPlugins ? undefined : settingsItemOf(path, itemIds);
  const id = resolved?.id;
  const redirect = resolved?.redirect;
  useEffect(() => {
    if (redirect) router.replace(redirect);
  }, [redirect, router]);

  // The item whose panel has unsaved edits. Only the item shown has a panel, so there's one at most.
  const [unsavedId, setUnsavedId] = useState<SettingsItemId | null>(null);
  const reportUnsaved = useCallback(
    (unsaved: boolean) => {
      if (id === undefined) return;
      setUnsavedId((current) => (unsaved ? id : current === id ? null : current));
    },
    [id]
  );
  const unsaved = unsavedId !== null;
  useEffect(() => {
    if (!unsaved) return;
    const onBeforeUnload = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      e.returnValue = "";
    };
    window.addEventListener("beforeunload", onBeforeUnload);
    return () => window.removeEventListener("beforeunload", onBeforeUnload);
  }, [unsaved]);

  const confirmLeave = useCallback(() => confirmLeaving(unsaved, (q) => window.confirm(q)), [unsaved]);
  /** Whether going to `to` may go ahead: always for the item shown, whose panel stays. */
  const mayOpen = (to: string) => to === id || confirmLeave();
  const onRowClick = (e: MouseEvent<HTMLAnchorElement>, row: SettingsBoardRow) => {
    if (!mayOpen(row.id)) e.preventDefault();
  };
  const onOpen = (row: SettingsBoardRow) => {
    if (mayOpen(row.id)) router.push(row.href);
  };

  // Below 800px, opening a row is going to another screen: start it at the top, with focus on
  // its title. Not on the first render, where the browser decides.
  const titleRef = useRef<HTMLHeadingElement>(null);
  const rootRef = useRef<HTMLDivElement>(null);
  const shownId = useRef(id);
  useEffect(() => {
    if (id === undefined || id === shownId.current) return;
    shownId.current = id;
    if (path === SETTINGS_PATH || !window.matchMedia?.(NARROW_QUERY).matches) return;
    rootRef.current?.scrollIntoView?.({ block: "start" });
    titleRef.current?.focus({ preventScroll: true });
  }, [id, path]);

  const row = board.groups.flatMap((g) => g.rows).find((r) => r.id === id);
  const serverItem = id !== undefined && settingsItemGroup(id) === "server";
  const title = row?.label ?? (serverItem ? "Server setting" : id === undefined ? "Settings" : "No such setting");

  let body = null;
  if (id !== undefined && !redirect) {
    if (!serverItem || board.admin === true) body = <SettingsPanel key={id} id={id} />;
    else if (board.admin === false) {
      body = (
        <PanelBody>
          <p className="so-note">Only an Admin can see and change the server&apos;s settings.</p>
        </PanelBody>
      );
    }
  }

  return (
    <UnsavedEditsContext.Provider value={reportUnsaved}>
      <PanelActivityContext.Provider value={panels.activityFor(id)}>
        <LeaveGuardContext.Provider value={confirmLeave}>
          <PageFrame>
            <div ref={rootRef} className="board-world settings-board" data-view={path === SETTINGS_PATH ? "board" : "item"}>
              <h1 className="sr-only">Settings</h1>
              <SettingsBoard
                groups={board.groups}
                currentId={id}
                unsavedId={unsavedId ?? undefined}
                saves={panels.saves}
                onOpen={onOpen}
                onRowClick={onRowClick}
                loading={board.loading}
                settling={board.settling}
                errors={board.errors}
              />
              <div className="settings-board-panel">
                <Link
                  href={SETTINGS_PATH}
                  className="so-link settings-back"
                  onClick={(e) => {
                    if (!mayOpen(FIRST_SETTINGS_ITEM)) e.preventDefault();
                  }}
                >
                  ← All settings
                </Link>
                <section className="so-panel">
                  <div className="so-panel-face">
                    <h2 ref={titleRef} tabIndex={-1} className="so-panel-title">
                      {title}
                    </h2>
                    {body}
                  </div>
                </section>
              </div>
            </div>
          </PageFrame>
        </LeaveGuardContext.Provider>
      </PanelActivityContext.Provider>
    </UnsavedEditsContext.Provider>
  );
}
