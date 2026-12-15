// @vitest-environment happy-dom
import { afterEach, describe, expect, it } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import FeedsLamp from "./FeedsLamp";
import type { ProviderStatus } from "../lib/status";

// The TopBar's feeds lamp: one FEEDS ● for every market-data provider, with a popover of each
// one's last latency and last error.

const PROVIDERS: ProviderStatus[] = [
  { name: "nasdaq", ok: 4, failed: 0, lastLatencyMs: 789, lastSuccess: "2026-12-15T15:00:00Z", lastFailure: null },
  { name: "house-clerk", ok: 2, failed: 0, lastLatencyMs: 9644, lastSuccess: "2026-12-15T15:00:00Z", lastFailure: null },
  {
    name: "bargo",
    ok: 0,
    failed: 3,
    lastLatencyMs: null,
    lastError: "bargo 401: invalid API key",
    lastSuccess: null,
    lastFailure: "2026-12-15T15:01:00Z",
  },
];

const lamp = () => screen.getByRole("button", { name: /^Feeds:/ });

describe("FeedsLamp", () => {
  afterEach(cleanup);

  it("says how many feeds are healthy, amber when one is failing", () => {
    render(<FeedsLamp providers={PROVIDERS} />);
    expect(lamp().getAttribute("aria-label")).toBe("Feeds: 2 of 3 healthy");
    expect(lamp().querySelector(".amber")).toBeTruthy();
    expect(lamp().getAttribute("aria-haspopup")).toBe("dialog");
    expect(lamp().getAttribute("aria-expanded")).toBe("false");
  });

  it("is green when every feed is healthy, and dim while connecting", () => {
    render(<FeedsLamp providers={PROVIDERS.slice(0, 2)} />);
    expect(lamp().querySelector(".up")).toBeTruthy();
    cleanup();
    render(<FeedsLamp providers={undefined} />);
    expect(lamp().getAttribute("aria-label")).toBe("Feeds: connecting…");
    expect(lamp().querySelector(".dim")).toBeTruthy();
  });

  it("opens a popover with each feed's latency and last error, and Esc closes it and refocuses the lamp", () => {
    render(<FeedsLamp providers={PROVIDERS} />);
    fireEvent.click(lamp());
    expect(lamp().getAttribute("aria-expanded")).toBe("true");
    const popover = screen.getByRole("dialog", { name: "Feed status" });
    expect(popover.textContent).toContain("789ms");
    expect(popover.textContent).toContain("9644ms");
    expect(popover.textContent).toContain("bargo 401: invalid API key");
    expect(document.activeElement).toBe(popover);

    fireEvent.keyDown(popover, { key: "Escape" });
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(document.activeElement).toBe(lamp());
  });

  it("closes on a click outside", () => {
    render(
      <div>
        <FeedsLamp providers={PROVIDERS} />
        <p>elsewhere</p>
      </div>
    );
    fireEvent.click(lamp());
    expect(screen.getByRole("dialog")).toBeTruthy();
    fireEvent.mouseDown(screen.getByText("elsewhere"));
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("lists the healthy feeds' latencies inline, for a wide screen only", () => {
    render(<FeedsLamp providers={PROVIDERS} />);
    const inline = screen.getByText("nasdaq 789ms · house-clerk 9644ms");
    expect(inline.className).toContain("hidden");
    expect(inline.className).toContain("min-[1920px]:block");
  });
});
