// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, render } from "@testing-library/react";
import SessionBoard from "./SessionBoard";

// #74: the session board updates on its own while the sign-in page stays open.

describe("SessionBoard", () => {
  // Tuesday 2026-12-15, ten seconds before core closes at 16:00 ET.
  beforeEach(() => vi.useFakeTimers({ now: new Date("2026-12-15T15:59:50-05:00") }));
  afterEach(() => {
    cleanup();
    vi.useRealTimers();
  });

  const current = (container: HTMLElement) => container.querySelector('tr[aria-current="true"] th .sr-only')?.textContent;

  it("reads the market calendar again on a timer, moving the lamp when the session changes", () => {
    const { container } = render(<SessionBoard />);
    expect(current(container)).toBe("Core");
    act(() => {
      vi.advanceTimersByTime(15_000);
    });
    expect(current(container)).toBe("Late");
  });

  // #75: a session change flips the board's text and is announced once, as whole text.
  it("flips the status cells that change when the session changes", () => {
    const { container } = render(<SessionBoard />);
    const flips = (session: string) =>
      [...container.querySelectorAll<HTMLElement>("tbody tr")]
        .find((row) => row.querySelector("th .sr-only")?.textContent === session)
        ?.querySelectorAll("td:last-child .so-flap-cell[data-flip]").length;
    expect(flips("Late")).toBe(0);
    act(() => {
      vi.advanceTimersByTime(15_000);
    });
    expect(flips("Late")).toBe(4); // NEXT -> OPEN
    expect(flips("Core")).toBe(6); // OPEN -> CLOSED
    // Every status sits on six cells, CLOSED's length, so a change moves no column.
    const statusCells = [...container.querySelectorAll("tbody td:last-child .so-flap")].map((s) => s.querySelectorAll(".so-flap-cell").length);
    expect(statusCells).toEqual([6, 6, 6, 6]);
  });

  // Below about 800px the board is one row, the current session's: the row that takes over flips
  // its name and hours in, so the change never shows as a hard cut.
  it("flips the new current row's name and hours in when the session changes, and not on load", () => {
    const { container } = render(<SessionBoard />);
    const row = (session: string) =>
      [...container.querySelectorAll<HTMLElement>("tbody tr")].find((tr) => tr.querySelector("th .sr-only")?.textContent === session);
    const flips = (session: string, cell: string) => row(session)?.querySelectorAll(`${cell} .so-flap-cell[data-flip]`).length;
    expect(flips("Core", "th")).toBe(0);
    act(() => {
      vi.advanceTimersByTime(15_000);
    });
    expect(flips("Late", "th")).toBe(4);
    expect(flips("Late", "td.so-board-hours")).toBe(11); // 16:00–20:00
    expect(flips("Core", "th")).toBe(0);
  });

  it("announces a session change once, as whole text, and says nothing on load", () => {
    const { container } = render(<SessionBoard />);
    const live = () => [...container.querySelectorAll('[role="status"]')].map((el) => el.textContent);
    expect(live()).toEqual([""]);
    act(() => {
      vi.advanceTimersByTime(15_000);
    });
    expect(live()).toEqual(["Late session now open"]);
    act(() => {
      vi.advanceTimersByTime(15_000);
    });
    expect(live()).toEqual(["Late session now open"]);
  });

  it("stops its timer once the page leaves", () => {
    const { unmount } = render(<SessionBoard />);
    unmount();
    expect(vi.getTimerCount()).toBe(0);
  });
});
