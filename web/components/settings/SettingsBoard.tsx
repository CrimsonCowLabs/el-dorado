"use client";

import Link from "next/link";
import { useEffect, useRef, useState, type KeyboardEvent, type MouseEvent } from "react";
import FlapText from "../auth/FlapText";
import {
  filterSettingsBoard,
  type SettingsBoardGroup,
  type SettingsBoardRow,
  type SettingsItemId,
  type SettingsLamp,
  type SettingsRowSource,
} from "../../lib/settingsBoard";
import { settingsRowFace, type SettingsRowFace } from "../../lib/settingsRowFace";

/** The filter field's id, for its label. */
export const FILTER_ID = "settings-filter";

/** What a screen reader hears for each lamp, which is otherwise only a colour. */
const LAMP_TEXT: Record<SettingsLamp, string> = {
  lit: "Set",
  unlit: "Not set",
  failing: "Failing",
  checking: "Checking",
  saving: "Saving",
  locked: "Set by environment",
  unknown: "Unknown",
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
  /** Each item's successful saves so far (#87): one more flips its row. */
  saves?: Record<SettingsItemId, number>;
  /** Enter in the filter opens the highlighted row. */
  onOpen: (row: SettingsBoardRow) => void;
  /** A click on a row's link, which may prevent it (unsaved edits). */
  onRowClick?: (e: MouseEvent<HTMLAnchorElement>, row: SettingsBoardRow) => void;
  loading?: boolean;
  /** The board's queries are still answering for the first time: rows take their values without flipping. */
  settling?: boolean;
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
 *
 * The signature move (#87): after a save, or when a check's result changes, a row's value flips
 * character by character to its new value and its lamp relights (settingsRowFace, FlapText).
 * While the row saves its lamp dims to breathing glass and its value holds. With reduced motion
 * the value swaps in one step and the lamp simply changes.
 */
export default function SettingsBoard({
  groups,
  currentId,
  unsavedId,
  saves = {},
  onOpen,
  onRowClick,
  loading = false,
  settling = false,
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

  // The row the panel shows is brought into view once it is on the board, so a URL deep in a long
  // Plugin list opens with its row in sight beside its panel; a row clicked is already in sight.
  const currentOnBoard = rows.some((r) => r.id === currentId);
  const scrolledTo = useRef<SettingsItemId | undefined>(undefined);
  useEffect(() => {
    if (!currentId || !currentOnBoard || scrolledTo.current === currentId) return;
    scrolledTo.current = currentId;
    tableRef.current?.querySelector(`#${rowLinkId(currentId)}`)?.closest("tr")?.scrollIntoView?.({ block: "nearest" });
  }, [currentId, currentOnBoard]);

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
  const failing = groups.flatMap((g) => g.rows).filter((r) => r.lamp === "failing").length;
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
              {/* As the sign-in board's caption carries the day, this one says what is failing, filtered or not */}
              <caption>{failing > 0 ? `Settings · ${failing} failing` : "Settings"}</caption>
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
                  {group.rows.map((row) => (
                    <BoardRow
                      key={row.id}
                      row={row}
                      saves={saves[row.id] ?? 0}
                      settling={settling}
                      current={row.id === currentId}
                      unsaved={row.id === unsavedId}
                      active={row.id === active?.id}
                      onClick={(e) => onRowClick?.(e, row)}
                      onKeyDown={(e) => onRowKey(e, row)}
                    />
                  ))}
                </tbody>
              ))}
            </table>
          </div>
        </div>
      )}
    </div>
  );
}

/** One row of the board: lamp · name · value · source, its value and lamp as settingsRowFace has them. */
function BoardRow({
  row,
  saves,
  settling,
  current,
  unsaved,
  active,
  onClick,
  onKeyDown,
}: {
  row: SettingsBoardRow;
  saves: number;
  settling: boolean;
  current: boolean;
  unsaved: boolean;
  active: boolean;
  onClick: (e: MouseEvent<HTMLAnchorElement>) => void;
  onKeyDown: (e: KeyboardEvent<HTMLAnchorElement>) => void;
}) {
  const [drawn, setFace] = useState<SettingsRowFace>(() => settingsRowFace(undefined, row, saves, settling));
  // Derived during render, as FlapText's face is, so a flip starts with the frame that shows it.
  const face = settingsRowFace(drawn, row, saves, settling);
  if (face !== drawn) setFace(face);
  return (
    <tr
      data-lamp={face.lamp}
      data-current={current ? "" : undefined}
      data-unsaved={unsaved ? "" : undefined}
      data-active={active ? "" : undefined}
    >
      <td className="settings-col-lamp">
        {/* Keyed by the turn, so each relight starts over */}
        <span
          key={face.turn}
          className="so-lamp"
          data-lamp={face.lamp}
          data-relight={face.turn > 0 ? "" : undefined}
          aria-hidden="true"
        />
        <span className="sr-only">{LAMP_TEXT[face.lamp]}</span>
      </td>
      <th scope="row">
        <Link
          id={rowLinkId(row.id)}
          href={row.href}
          className="settings-row-link"
          aria-current={current ? "page" : undefined}
          onClick={onClick}
          onKeyDown={onKeyDown}
        >
          {row.label}
        </Link>
      </th>
      {/* A long value (a model name, a base URL) is cut short with an ellipsis; its title has it whole */}
      <td className="settings-col-value" title={face.value || undefined}>
        {/* Mounted once there is a value, so the first one shows still */}
        {face.value && <FlapText text={face.value} plain flipTurn={face.turn} />}
        {unsaved && <span className="settings-unsaved">Unsaved edits</span>}
      </td>
      <td className="settings-col-source">{SOURCE_TEXT[row.source]}</td>
    </tr>
  );
}
