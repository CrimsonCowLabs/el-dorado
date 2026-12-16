"use client";

import Link from "next/link";
import { useEffect, useRef, useState, type KeyboardEvent, type MouseEvent } from "react";
import {
  filterSettingsBoard,
  type SettingsBoardGroup,
  type SettingsBoardRow,
  type SettingsItemId,
  type SettingsLamp,
  type SettingsRowSource,
} from "../../lib/settingsBoard";

/** The filter field's id, for its label. */
export const FILTER_ID = "settings-filter";

/** What a screen reader hears for each lamp, which is otherwise only a colour. */
const LAMP_TEXT: Record<SettingsLamp, string> = {
  lit: "Set",
  unlit: "Not set",
  failing: "Failing",
  checking: "Checking",
  locked: "Set by environment",
};

const SOURCE_TEXT: Record<SettingsRowSource, string> = { own: "Own", env: "Env", server: "Server" };

/** Input types that don't take typed text, so `/` still focuses the filter from them. */
const NOT_TEXT = new Set(["checkbox", "radio", "button", "submit", "reset", "range", "color", "file", "image"]);

/** Whether focus is somewhere a typed `/` belongs to: a text field, a select or editable text. */
export function isTextField(el: Element | null): boolean {
  if (!el) return false;
  if (el instanceof HTMLInputElement) return !NOT_TEXT.has(el.type);
  if (el instanceof HTMLTextAreaElement || el instanceof HTMLSelectElement) return true;
  return el instanceof HTMLElement && el.isContentEditable;
}

const rowLinkId = (id: SettingsItemId) => `settings-row-${id.replace(/[^\w-]/g, "_")}`;

type Props = {
  groups: SettingsBoardGroup[];
  /** The item the panel shows, marked on its row. */
  currentId?: SettingsItemId;
  /** The item whose panel has unsaved edits (#85): its row is marked. */
  unsavedId?: SettingsItemId;
  /** Enter in the filter opens the highlighted row. */
  onOpen: (row: SettingsBoardRow) => void;
  /** A click on a row's link, which may prevent it (unsaved edits). */
  onRowClick?: (e: MouseEvent<HTMLAnchorElement>, row: SettingsBoardRow) => void;
  loading?: boolean;
  errors?: string[];
};

/**
 * The Settings board (#81, #84): a labelled filter over one table of every item, a Personal row
 * group and, for an Admin, a Server one (settingsBoard.ts decides which). Each row is lamp ·
 * name · value · source, its name a real link to the item's URL; the row the panel shows is
 * marked as the sign-in board marks the open session, in amber with aria-current.
 *
 * Keys: `/` focuses the filter from anywhere on the page but a text field. In the filter, ↑↓
 * move a highlight through the rows still shown, Enter opens the highlighted one and Esc clears
 * the filter. On a row's link, ↑↓ move to the next or previous row and Esc goes back to the
 * filter, cleared. A filter that matches nothing says so, with a Clear button.
 */
export default function SettingsBoard({
  groups,
  currentId,
  unsavedId,
  onOpen,
  onRowClick,
  loading = false,
  errors = [],
}: Props) {
  const [query, setQuery] = useState("");
  // The row ↑↓ moved to; null follows the default (see `active`).
  const [moved, setMoved] = useState<SettingsItemId | null>(null);
  // What ↑↓ in the filter highlighted, said to a screen reader, since focus stays in the filter.
  const [announced, setAnnounced] = useState("");
  const filterRef = useRef<HTMLInputElement>(null);
  const tableRef = useRef<HTMLTableElement>(null);

  const shown = filterSettingsBoard(groups, query);
  const rows = shown.flatMap((g) => g.rows);
  const filtering = query.trim() !== "";
  // The highlight: the row last moved to, else the first match while filtering, else the
  // current row, else the first.
  const active =
    rows.find((r) => r.id === moved) ??
    (filtering ? rows[0] : (rows.find((r) => r.id === currentId) ?? rows[0]));

  useEffect(() => {
    const onKey = (e: globalThis.KeyboardEvent) => {
      if (e.key !== "/" || e.defaultPrevented || e.ctrlKey || e.metaKey || e.altKey) return;
      if (isTextField(document.activeElement)) return;
      e.preventDefault();
      filterRef.current?.focus();
      filterRef.current?.select();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  const changeQuery = (q: string) => {
    setQuery(q);
    setMoved(null);
    setAnnounced("");
  };
  const clear = () => {
    changeQuery("");
    filterRef.current?.focus();
  };
  /** The row `step` away from `from`, kept within the rows shown. */
  const stepFrom = (from: SettingsBoardRow | undefined, step: number) => {
    if (rows.length === 0) return undefined;
    const at = from ? rows.indexOf(from) : -1;
    return rows[Math.min(rows.length - 1, Math.max(0, at + step))];
  };
  const linkOf = (row: SettingsBoardRow) => tableRef.current?.querySelector<HTMLAnchorElement>(`#${rowLinkId(row.id)}`);

  const onFilterKey = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      const next = stepFrom(active, e.key === "ArrowDown" ? 1 : -1);
      if (next) {
        setMoved(next.id);
        setAnnounced(`${next.label}${next.value ? `, ${next.value}` : ""}, ${rows.indexOf(next) + 1} of ${rows.length}`);
        linkOf(next)?.scrollIntoView?.({ block: "nearest" });
      }
    } else if (e.key === "Enter") {
      e.preventDefault();
      if (active) onOpen(active);
    } else if (e.key === "Escape" && query !== "") {
      e.preventDefault();
      changeQuery("");
    }
  };
  const onRowKey = (e: KeyboardEvent<HTMLAnchorElement>, row: SettingsBoardRow) => {
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      const next = stepFrom(row, e.key === "ArrowDown" ? 1 : -1);
      if (next) {
        setMoved(next.id);
        linkOf(next)?.focus();
      }
    } else if (e.key === "Escape") {
      e.preventDefault();
      clear();
    }
  };

  const count = rows.length;
  return (
    <div className="settings-board-list">
      <div className="settings-filter">
        <label className="so-field" htmlFor={FILTER_ID}>
          Filter settings
        </label>
        <input
          ref={filterRef}
          id={FILTER_ID}
          type="search"
          autoComplete="off"
          spellCheck={false}
          value={query}
          placeholder="LLM, passkeys, broker…"
          aria-describedby="settings-filter-keys"
          aria-controls="settings-board-table"
          onChange={(e) => changeQuery(e.target.value)}
          onKeyDown={onFilterKey}
        />
        <p id="settings-filter-keys" className="settings-keys">
          <kbd>/</kbd> filter · <kbd>↑</kbd>
          <kbd>↓</kbd> move · <kbd>Enter</kbd> open · <kbd>Esc</kbd> clear
        </p>
      </div>
      <p className="sr-only" role="status">
        {announced || (filtering ? `${count} ${count === 1 ? "setting matches" : "settings match"}` : "")}
      </p>

      {errors.map((error) => (
        <p key={error} className="so-error" role="alert">
          {error}
        </p>
      ))}
      {loading && (
        <p className="so-note">
          Loading settings…
        </p>
      )}

      {count === 0 && filtering ? (
        <p className="so-note settings-no-match">
          No setting matches &ldquo;{query.trim()}&rdquo;.{" "}
          <button type="button" className="so-link" onClick={clear}>
            Clear
          </button>
        </p>
      ) : (
        <div className="settings-table-frame">
          <div className="settings-table-face">
            <table ref={tableRef} id="settings-board-table" aria-busy={loading || undefined}>
              <caption>Settings</caption>
              {/* Column widths live on the cols, so the narrow board can drop Source to nothing */}
              <colgroup>
                <col className="settings-col-lamp" />
                <col className="settings-col-name" />
                <col />
                <col className="settings-col-source" />
              </colgroup>
              <thead>
                <tr>
                  <th scope="col" className="settings-col-lamp">
                    <span className="sr-only">State</span>
                  </th>
                  <th scope="col">Setting</th>
                  <th scope="col">Value</th>
                  <th scope="col" className="settings-col-source">
                    Source
                  </th>
                </tr>
              </thead>
              {shown.map((group) => (
                <tbody key={group.id} aria-labelledby={`settings-group-${group.id}`}>
                  <tr className="settings-group-row">
                    <th scope="colgroup" colSpan={4} id={`settings-group-${group.id}`}>
                      {group.label}
                    </th>
                  </tr>
                  {group.rows.map((row) => {
                    const current = row.id === currentId;
                    return (
                      <tr
                        key={row.id}
                        data-lamp={row.lamp}
                        data-current={current ? "" : undefined}
                        data-unsaved={row.id === unsavedId ? "" : undefined}
                        data-active={row.id === active?.id ? "" : undefined}
                      >
                        <td className="settings-col-lamp">
                          <span className="so-lamp" data-lamp={row.lamp} aria-hidden="true" />
                          <span className="sr-only">{LAMP_TEXT[row.lamp]}</span>
                        </td>
                        <th scope="row">
                          <Link
                            id={rowLinkId(row.id)}
                            href={row.href}
                            className="settings-row-link"
                            aria-current={current ? "page" : undefined}
                            onClick={(e) => onRowClick?.(e, row)}
                            onKeyDown={(e) => onRowKey(e, row)}
                          >
                            {row.label}
                          </Link>
                        </th>
                        <td className="settings-col-value">
                          {row.value}
                          {row.id === unsavedId && <span className="settings-unsaved">Unsaved edits</span>}
                        </td>
                        <td className="settings-col-source">{SOURCE_TEXT[row.source]}</td>
                      </tr>
                    );
                  })}
                </tbody>
              ))}
            </table>
          </div>
        </div>
      )}
    </div>
  );
}
