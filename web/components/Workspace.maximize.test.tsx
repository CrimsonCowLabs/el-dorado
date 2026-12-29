// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { useTerminal, type LayoutItem, type WidgetInstance } from "../store/terminal";
import Workspace from "./Workspace";

// #158: a widget maximized fills the Workspace, and Escape restores the grid as it was.

vi.mock("./WidgetBody", () => ({
  default: ({ widget }: { widget: WidgetInstance }) => <div data-testid={`body-${widget.id}`}>{widget.id}</div>,
  widgetTitle: (type: string) => type,
}));

const widgets: WidgetInstance[] = [
  { id: "w-chart", type: "chart", linked: true },
  { id: "w-news", type: "news", linked: true },
];
const layout: LayoutItem[] = [
  { i: "w-chart", x: 0, y: 0, w: 7, h: 12 },
  { i: "w-news", x: 7, y: 0, w: 5, h: 7 },
];

function show() {
  useTerminal.setState({ widgets, layout, maximizedWidget: null, commandOpen: false });
  return render(<Workspace />);
}

afterEach(() => cleanup());

describe("Workspace maximize", () => {
  it("fills the Workspace with the maximized widget alone", () => {
    show();
    expect(screen.getByTestId("body-w-news")).toBeTruthy();

    act(() => useTerminal.getState().setMaximizedWidget("w-chart"));

    expect(screen.getByTestId("body-w-chart")).toBeTruthy();
    expect(screen.queryByTestId("body-w-news")).toBeNull();
  });

  it("restores the grid on Escape with its layout unchanged", () => {
    show();
    const before = useTerminal.getState().layout;
    act(() => useTerminal.getState().setMaximizedWidget("w-chart"));

    fireEvent.keyDown(window, { key: "Escape" });

    expect(useTerminal.getState().maximizedWidget).toBeNull();
    expect(screen.getByTestId("body-w-news")).toBeTruthy();
    expect(useTerminal.getState().layout).toEqual(before);
  });

  it("leaves it maximized for an Escape something inside took, or while the Command Palette is open", () => {
    show();
    act(() => useTerminal.getState().setMaximizedWidget("w-chart"));

    const taken = new KeyboardEvent("keydown", { key: "Escape", cancelable: true });
    taken.preventDefault();
    act(() => {
      window.dispatchEvent(taken);
    });
    act(() => useTerminal.setState({ commandOpen: true }));
    fireEvent.keyDown(window, { key: "Escape" });

    expect(useTerminal.getState().maximizedWidget).toBe("w-chart");
  });

  it("is never saved with the Workspace, and removing the widget restores the grid", () => {
    show();
    act(() => useTerminal.getState().setMaximizedWidget("w-chart"));

    expect(JSON.stringify(localStorage.getItem("eldorado-workspace"))).not.toContain("maximized");
    act(() => useTerminal.getState().removeWidget("w-chart"));
    expect(useTerminal.getState().maximizedWidget).toBeNull();
  });
});
