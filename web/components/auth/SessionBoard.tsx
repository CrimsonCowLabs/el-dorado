"use client";

import { useEffect, useState } from "react";
import { BOARD_SESSIONS, sessionBoard, type BoardSession, type BoardStatus, type SessionBoard as Board } from "../../lib/sessionBoard";
import FlapText from "./FlapText";

/** How often the board reads the market calendar again while the page stays open. */
const REFRESH_MS = 15_000;

/** The board's names for the Market Sessions: the calendar's own, as CONTEXT.md asks (not "pre-market"/"after-hours"). */
const SESSION_NAMES: Record<BoardSession, string> = {
  overnight: "Overnight",
  early: "Early",
  core: "Core",
  late: "Late",
};

const LAMP: Record<BoardStatus, string> = { OPEN: "lit", NEXT: "next", CLOSED: "off" };

/** Cells every status sits on: the longest status's, so a status that changes moves no column (#75). */
const STATUS_CELLS = Math.max(...Object.keys(LAMP).map((status) => status.length));

/** What a screen reader hears when the board's open session changes. */
function changeNotice(board: Board): string {
  const open = board.rows.find((row) => row.status === "OPEN");
  return open ? `${SESSION_NAMES[open.session]} session now open` : "Market Session now closed";
}

/**
 * The sign-in page's session board (#74): where the trading day stands now, from the market
 * calendar in the browser, with no API call and no Web Session. It reads the browser's clock only
 * once mounted, so the server's render never states a session the browser then contradicts, and
 * reads the calendar again every 15 seconds while the page is open.
 */
export default function SessionBoard() {
  const [now, setNow] = useState<Date | null>(null);
  useEffect(() => {
    setNow(new Date());
    const timer = setInterval(() => setNow(new Date()), REFRESH_MS);
    return () => clearInterval(timer);
  }, []);
  const board = now && sessionBoard(now);

  // #75: the board's text flips on a session change (FlapText); a screen reader hears the change
  // once, as whole text, through the live region. The first reading of the clock isn't a change.
  const [notice, setNotice] = useState({ seen: null as string | null, text: "" });
  const current = board && changeNotice(board);
  if (current && current !== notice.seen) {
    setNotice({ seen: current, text: notice.seen === null ? "" : current });
  }
  return <SessionBoardView board={board} notice={notice.text} />;
}

/** A YYYY-MM-DD date as "Tue Dec 15". */
function dayLabel(date: string) {
  return new Date(`${date}T12:00:00Z`).toLocaleDateString("en-US", {
    timeZone: "UTC",
    weekday: "short",
    month: "short",
    day: "numeric",
  }).replace(",", "");
}

/**
 * The board as a table: one row per Market Session in time order, with its hours in ET and its
 * status, the open row's lamp lit. Below about 800px only the focus row shows (signedOut.css); a
 * row that becomes the focus flips its name and hours in, so that one row never cuts (#75).
 * Before the browser has read its clock (`board` null) the rows name the sessions and state nothing.
 * `notice` goes in the board's live region: a session change, said once as whole text.
 */
export function SessionBoardView({ board, notice = "" }: { board: Board | null; notice?: string }) {
  return (
    <section className="so-board" aria-label="Market Sessions" aria-busy={board ? undefined : true}>
      <div className="so-board-face">
        <table>
          <caption>Market Sessions · {board ? `${dayLabel(board.tradingDay)} · ` : ""}ET</caption>
          <thead>
            <tr>
              <th scope="col">Session</th>
              <th scope="col" className="so-board-hours">Hours (ET)</th>
              <th scope="col">Status</th>
            </tr>
          </thead>
          <tbody>
            {board
              ? board.rows.map((row) => (
                  <tr
                    key={row.session}
                    data-status={row.status}
                    data-focus={row.focus ? "" : undefined}
                    aria-current={row.status === "OPEN" ? "true" : undefined}
                  >
                    <th scope="row">
                      <FlapText text={SESSION_NAMES[row.session]} flipOn={row.focus} />
                    </th>
                    <td className="so-board-hours">
                      {row.hours ? <FlapText text={row.hours} flipOn={row.focus} /> : <span className="so-intro">None</span>}
                    </td>
                    <td>
                      <span className="so-board-status">
                        <span className="so-lamp" data-lamp={LAMP[row.status]} aria-hidden="true" />
                        <FlapText text={row.status} cells={STATUS_CELLS} />
                      </span>
                    </td>
                  </tr>
                ))
              : BOARD_SESSIONS.map((session) => (
                  // Keyed apart from the rows above, so the first reading of the clock flips nothing.
                  <tr key={`pending:${session}`}>
                    <th scope="row">
                      <FlapText text={SESSION_NAMES[session]} />
                    </th>
                    <td className="so-board-hours" />
                    <td />
                  </tr>
                ))}
          </tbody>
        </table>
        {board?.nextOpen && (
          <p className="so-board-next">
            Next open: {SESSION_NAMES[board.nextOpen.session]}, {dayLabel(board.nextOpen.date)} at {board.nextOpen.time} ET
          </p>
        )}
        <p className="sr-only" role="status">
          {notice}
        </p>
      </div>
    </section>
  );
}
