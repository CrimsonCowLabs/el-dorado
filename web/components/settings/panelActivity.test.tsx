// @vitest-environment happy-dom
import { afterEach, describe, expect, it } from "vitest";
import { act, cleanup, render } from "@testing-library/react";
import {
  PanelActivityContext,
  usePanelActivity,
  usePanelActivityState,
  usePanelBusy,
  type PanelActivity,
  type PanelActivityState,
} from "./panelActivity";

// #87: a panel says what it is doing so its board row shows it. A save is the row's until it
// ends, even when the panel has gone first; a check stops with its panel.

let state: PanelActivityState;
let activity: PanelActivity;

function Panel({ saving, checking }: { saving: boolean; checking: boolean }) {
  usePanelBusy(saving, checking);
  activity = usePanelActivity();
  return null;
}

function Shell({ open, saving = false, checking = false }: { open: boolean; saving?: boolean; checking?: boolean }) {
  state = usePanelActivityState();
  return (
    <PanelActivityContext.Provider value={state.activityFor("finnhub")}>
      {open && <Panel saving={saving} checking={checking} />}
    </PanelActivityContext.Provider>
  );
}

describe("panel activity", () => {
  afterEach(cleanup);

  it("shows a row saving while its panel saves, and counts the save once it succeeds", () => {
    const { rerender } = render(<Shell open saving />);
    expect(state.saving).toEqual(["finnhub"]);
    act(() => activity.saved());
    rerender(<Shell open />);
    expect(state.saving).toEqual([]);
    expect(state.saves).toEqual({ finnhub: 1 });
  });

  it("keeps a save under way on its row after the panel has gone, until it ends", () => {
    const { rerender } = render(<Shell open saving checking />);
    expect(state.checking).toEqual(["finnhub"]);
    rerender(<Shell open={false} />);
    expect(state.saving).toEqual(["finnhub"]);
    expect(state.checking).toEqual([]);
    act(() => activity.saveFailed());
    expect(state.saving).toEqual([]);
    expect(state.saves).toEqual({ finnhub: 0 });
  });

  it("gives one item the same activity each time", () => {
    render(<Shell open />);
    expect(state.activityFor("finnhub")).toBe(state.activityFor("finnhub"));
    expect(state.activityFor("bargo")).not.toBe(state.activityFor("finnhub"));
  });
});
