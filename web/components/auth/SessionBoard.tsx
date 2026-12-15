"use client";

import { useEffect, useState } from "react";
import { BOARD_SESSIONS, sessionBoard, type BoardSession, type BoardStatus, type SessionBoard as Board } from "../../lib/sessionBoard";
import FlapText from "./FlapText";

/** How often the board reads the market calendar again while the page stays open. */
const REFRESH_MS = 15_000;

/** The board's names for the Market Sessions, as the design brief (#73) titles its rows. */
const SESSION_NAMES: Record<BoardSession, string> = {
  overnight: "Overnight",
  early: "Pre-market",
  core: "Regular",
  late: "After-hours",
};

const LAMP: Record<BoardStatus, string> = { OPEN: "lit", NEXT: "next", CLOSED: "off" };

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
  return <SessionBoardView board={now && sessionBoard(now)} />;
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
 * status, the open row's lamp lit. Below about 800px only the focus row shows (signedOut.css).
 * Before the browser has read its clock (`board` null) the rows name the sessions and state nothing.
 */
export function SessionBoardView({ board }: { board: Board | null }) {
  if (!board) {
    return (
      <section className="so-board" aria-label="Market Sessions" aria-busy="true">
        <div className="so-board-face">
          <table>
            <caption>Market Sessions · ET</caption>
            <BoardHead />
            <tbody>
              {BOARD_SESSIONS.map((session) => (
                <tr key={session}>
                  <th scope="row">
                    <FlapText text={SESSION_NAMES[session]} />
                  </th>
                  <td className="so-board-hours" />
                  <td />
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>
    );
  }
  return (
    <section className="so-board" aria-label="Market Sessions">
      <div className="so-board-face">
        <table>
          <caption>Market Sessions · {dayLabel(board.tradingDay)} · ET</caption>
          <BoardHead />
          <tbody>
            {board.rows.map((row) => (
              <tr
                key={row.session}
                data-status={row.status}
                data-focus={row.focus ? "" : undefined}
                aria-current={row.lit ? "true" : undefined}
              >
                <th scope="row">
                  <FlapText text={SESSION_NAMES[row.session]} />
                </th>
                <td className="so-board-hours">{row.hours ? <FlapText text={row.hours} /> : <span className="so-intro">None</span>}</td>
                <td>
                  <span className="so-board-status">
                    <span className="so-lamp" data-lamp={LAMP[row.status]} aria-hidden="true" />
                    <FlapText text={row.status} />
                  </span>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        {board.nextOpen && (
          <p className="so-board-next">
            Next open: {SESSION_NAMES[board.nextOpen.session]}, {dayLabel(board.nextOpen.date)} at {board.nextOpen.time} ET
          </p>
        )}
      </div>
    </section>
  );
}

function BoardHead() {
  return (
    <thead>
      <tr>
        <th scope="col">Session</th>
        <th scope="col" className="so-board-hours">Hours (ET)</th>
        <th scope="col">Status</th>
      </tr>
    </thead>
  );
}
