import { describe, expect, it } from "vitest";
import { sessionBoard, type SessionBoard } from "./sessionBoard";

// The sign-in page's session board (#74): the four Market Sessions of a trading day with
// OPEN/NEXT/CLOSED, read from the market calendar at an instant. Instants are ET wall-clock
// times with their UTC offset, so each expectation reads straight off NYSE Arca's schedule.

/** Each row as "session STATUS hours", with a * on the lit row and a > on the focus row. */
function rows(board: SessionBoard) {
  return board.rows.map((r) => `${r.status === "OPEN" ? "*" : ""}${r.focus ? ">" : ""}${r.session} ${r.status} ${r.hours}`);
}

const at = (instant: string) => sessionBoard(new Date(instant));

describe("sessionBoard", () => {
  it("lights core on a weekday morning, with late next", () => {
    const board = at("2026-12-15T10:00:00-05:00");
    expect(board.tradingDay).toBe("2026-12-15");
    expect(rows(board)).toEqual([
      "overnight CLOSED 21:00–04:00",
      "early CLOSED 04:00–09:30",
      "*>core OPEN 09:30–16:00",
      "late NEXT 16:00–20:00",
    ]);
    expect(board.nextOpen).toBeNull();
  });

  it("lights early before the open, with core next", () => {
    expect(rows(at("2026-12-15T07:00:00-05:00"))).toEqual([
      "overnight CLOSED 21:00–04:00",
      "*>early OPEN 04:00–09:30",
      "core NEXT 09:30–16:00",
      "late CLOSED 16:00–20:00",
    ]);
  });

  it("lights late after the close, with tonight's overnight next", () => {
    expect(rows(at("2026-12-15T18:00:00-05:00"))).toEqual([
      "overnight NEXT 21:00–04:00",
      "early CLOSED 04:00–09:30",
      "core CLOSED 09:30–16:00",
      "*>late OPEN 16:00–20:00",
    ]);
  });

  it("lights nothing in the 20:00–21:00 pause, with overnight next", () => {
    const board = at("2026-12-15T20:30:00-05:00");
    expect(rows(board)).toEqual([
      ">overnight NEXT 21:00–04:00",
      "early CLOSED 04:00–09:30",
      "core CLOSED 09:30–16:00",
      "late CLOSED 16:00–20:00",
    ]);
    expect(board.nextOpen).toBeNull();
  });

  it("lights overnight from 21:00, as part of the next trading day, with early next", () => {
    const board = at("2026-12-15T22:00:00-05:00");
    expect(board.tradingDay).toBe("2026-12-16");
    expect(rows(board)).toEqual([
      "*>overnight OPEN 21:00–04:00",
      "early NEXT 04:00–09:30",
      "core CLOSED 09:30–16:00",
      "late CLOSED 16:00–20:00",
    ]);
  });

  it("names no next session on Friday's late session, since the market shuts for the weekend after it", () => {
    const board = at("2026-12-18T18:00:00-05:00");
    expect(board.rows.map((r) => r.status)).toEqual(["CLOSED", "CLOSED", "CLOSED", "OPEN"]);
    expect(board.nextOpen).toBeNull();
  });

  describe("weekends", () => {
    for (const [name, instant] of [
      ["Friday 20:30", "2026-12-18T20:30:00-05:00"],
      ["Saturday noon", "2026-12-19T12:00:00-05:00"],
      ["Sunday 20:30, half an hour before the week opens", "2026-12-20T20:30:00-05:00"],
    ]) {
      it(`reads CLOSED on every row on ${name} and names Sunday's overnight as the next open`, () => {
        const board = at(instant);
        expect(board.rows.map((r) => r.status)).toEqual(["CLOSED", "CLOSED", "CLOSED", "CLOSED"]);
        expect(board.rows.some((r) => r.status === "OPEN")).toBe(false);
        expect(board.nextOpen).toEqual({ session: "overnight", date: "2026-12-20", time: "21:00" });
        expect(board.rows.find((r) => r.focus)?.session).toBe("overnight");
        expect(board.tradingDay).toBe("2026-12-21");
      });
    }

    it("opens the week with Sunday's overnight at 21:00", () => {
      expect(rows(at("2026-12-20T21:00:00-05:00"))[0]).toBe("*>overnight OPEN 21:00–04:00");
    });
  });

  describe("holidays", () => {
    it("reads CLOSED on every row on MLK Day and names that evening's overnight as the next open", () => {
      const board = at("2027-01-18T12:00:00-05:00");
      expect(board.rows.map((r) => r.status)).toEqual(["CLOSED", "CLOSED", "CLOSED", "CLOSED"]);
      expect(board.nextOpen).toEqual({ session: "overnight", date: "2027-01-18", time: "21:00" });
      expect(board.tradingDay).toBe("2027-01-19");
    });

    it("reads CLOSED on every row on Christmas Day, a Friday, and names Sunday's overnight", () => {
      const board = at("2026-12-25T12:00:00-05:00");
      expect(board.rows.map((r) => r.status)).toEqual(["CLOSED", "CLOSED", "CLOSED", "CLOSED"]);
      expect(board.nextOpen).toEqual({ session: "overnight", date: "2026-12-27", time: "21:00" });
    });
  });

  describe("an early-close day (Christmas Eve)", () => {
    it("shows core to 13:00 and late to 17:00", () => {
      expect(rows(at("2026-12-24T11:00:00-05:00"))).toEqual([
        "overnight CLOSED 21:00–04:00",
        "early CLOSED 04:00–09:30",
        "*>core OPEN 09:30–13:00",
        "late NEXT 13:00–17:00",
      ]);
    });

    it("shuts at 17:00 with no overnight into the holiday, naming Sunday's overnight", () => {
      const board = at("2026-12-24T18:00:00-05:00");
      expect(board.rows.map((r) => r.status)).toEqual(["CLOSED", "CLOSED", "CLOSED", "CLOSED"]);
      expect(board.nextOpen).toEqual({ session: "overnight", date: "2026-12-27", time: "21:00" });
    });
  });

  it("always has exactly one focus row, the row a narrow screen shows", () => {
    for (let t = new Date("2026-12-18T00:00:00-05:00").getTime(); t < new Date("2026-12-29T00:00:00-05:00").getTime(); t += 15 * 60_000) {
      const board = sessionBoard(new Date(t));
      expect(board.rows.filter((r) => r.focus)).toHaveLength(1);
      expect(board.rows.filter((r) => r.status === "OPEN").length).toBeLessThanOrEqual(1);
      expect(board.rows.filter((r) => r.status === "NEXT").length).toBeLessThanOrEqual(1);
    }
  });
});
