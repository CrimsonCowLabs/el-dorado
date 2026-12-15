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
    expect(current(container)).toBe("Regular");
    act(() => {
      vi.advanceTimersByTime(15_000);
    });
    expect(current(container)).toBe("After-hours");
  });

  it("stops its timer once the page leaves", () => {
    const { unmount } = render(<SessionBoard />);
    unmount();
    expect(vi.getTimerCount()).toBe(0);
  });
});
