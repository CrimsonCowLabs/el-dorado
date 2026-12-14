// @vitest-environment happy-dom
import { afterEach, describe, expect, it } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import SetupGuide from "./SetupGuide";

// A complete setup guide (Plugin API 2.4.0, #42) expands on demand and collapses again,
// driven through the DOM.

afterEach(cleanup);

describe("SetupGuide, complete", () => {
  it("expands to its steps on show steps, and collapses again on hide steps", () => {
    render(
      <SetupGuide
        pluginId="a"
        guide={{
          steps: [
            { number: 1, text: "Make an account.", tick: "info" },
            { number: 2, text: "Paste your token.", tick: "done" },
          ],
          complete: true,
        }}
      />
    );
    expect(screen.queryByText(/Paste your token/)).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "show steps" }));
    expect(screen.getByText(/Paste your token/)).toBeTruthy();
    expect(screen.getAllByRole("listitem")).toHaveLength(2);
    fireEvent.click(screen.getByRole("button", { name: "hide steps" }));
    expect(screen.queryByText(/Paste your token/)).toBeNull();
    expect(screen.getByText("Setup complete ✓")).toBeTruthy();
  });
});
