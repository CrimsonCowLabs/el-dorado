// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { useState } from "react";
import { useLeaveGuard } from "../leaveGuard";
import { useUnsavedEdits } from "../settings/unsavedEdits";
import AccountsShell from "./AccountsShell";

// The Accounts page's leave guard (#98): while a panel has unsaved edits, the TopBar's tabs, its
// user menu and the Command Palette (which ask useLeaveGuard) ask first, and so does closing the tab.

vi.mock("../PageFrame", () => ({ default: ({ children }: { children: React.ReactNode }) => <>{children}</> }));

/** A panel with or without unsaved edits, and a TopBar link that asks the guard before it goes. */
function Page() {
  const [edits, setEdits] = useState(false);
  useUnsavedEdits(edits);
  const confirmLeave = useLeaveGuard();
  const [left, setLeft] = useState(false);
  return (
    <>
      <button onClick={() => setEdits((e) => !e)}>edit</button>
      <button onClick={() => setLeft(confirmLeave())}>leave</button>
      {left && <p>left</p>}
    </>
  );
}

const beforeUnload = () => {
  const e = new Event("beforeunload", { cancelable: true });
  window.dispatchEvent(e);
  return e.defaultPrevented;
};

describe("AccountsShell", () => {
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  it("lets the page go with nothing unsaved, without asking", () => {
    const confirm = vi.fn(() => false);
    vi.stubGlobal("confirm", confirm);
    render(<AccountsShell><Page /></AccountsShell>);
    fireEvent.click(screen.getByText("leave"));
    expect(screen.getByText("left")).toBeTruthy();
    expect(confirm).not.toHaveBeenCalled();
    expect(beforeUnload()).toBe(false);
  });

  it("asks before leaving unsaved edits, and closing the tab asks too", () => {
    const confirm = vi.fn(() => false);
    vi.stubGlobal("confirm", confirm);
    render(<AccountsShell><Page /></AccountsShell>);
    fireEvent.click(screen.getByText("edit"));
    fireEvent.click(screen.getByText("leave"));
    expect(confirm).toHaveBeenCalledWith("You have unsaved changes. Leave without saving them?");
    expect(screen.queryByText("left")).toBeNull();
    expect(beforeUnload()).toBe(true);

    confirm.mockReturnValue(true);
    fireEvent.click(screen.getByText("leave"));
    expect(screen.getByText("left")).toBeTruthy();
  });
});
