"use client";

import { useEffect, useRef, useState } from "react";
import GridLayout, { WidthProvider } from "react-grid-layout";
import "react-grid-layout/css/styles.css";
import "react-resizable/css/styles.css";
import { normalizeSymbol } from "../lib/symbol";
import { useTerminal, type WidgetInstance } from "../store/terminal";
import "./allWidgets";
import { getWidget } from "../lib/widgetRegistry";
import { useDisabledPlugins } from "../lib/pluginAvailability";
import { widgetTarget } from "../lib/tour";
import WidgetBody, { widgetTitle } from "./WidgetBody";
import WidgetErrorBoundary from "./WidgetErrorBoundary";

const Grid = WidthProvider(GridLayout);

function SymbolTag({ widget, activeSymbol }: { widget: WidgetInstance; activeSymbol: string }) {
  const setWidgetSymbol = useTerminal((s) => s.setWidgetSymbol);
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState("");
  const inputRef = useRef<HTMLInputElement>(null);
  const shown = widget.linked ? activeSymbol : widget.symbol ?? activeSymbol;

  useEffect(() => {
    if (!editing) return;
    setDraft(shown);
    requestAnimationFrame(() => inputRef.current?.select());
  }, [editing]); // eslint-disable-line react-hooks/exhaustive-deps

  if (editing) {
    return (
      <input
        ref={inputRef}
        value={draft}
        onChange={(e) => setDraft(e.target.value.toUpperCase())}
        onMouseDown={(e) => e.stopPropagation()}
        onKeyDown={(e) => {
          if (e.key === "Enter") {
            const v = normalizeSymbol(draft);
            if (v) setWidgetSymbol(widget.id, v);
            setEditing(false);
          }
          if (e.key === "Escape") setEditing(false);
        }}
        onBlur={() => setEditing(false)}
        className="ml-2 w-16 !border-0 !border-b !border-[var(--amber-dim)] bg-transparent text-[var(--text)] px-0 py-0 text-[13px] leading-none"
      />
    );
  }

  return (
    <span
      className="ml-2 text-[var(--text)] cursor-pointer hover:text-[var(--amber)]"
      title="Click to set this widget's ticker"
      onMouseDown={(e) => e.stopPropagation()}
      onClick={() => setEditing(true)}
    >
      {shown}
    </span>
  );
}

/** One widget's panel: its title bar (title, ticker, link and remove) over its body. */
function WidgetPanel({ widget: w, activeSymbol }: { widget: WidgetInstance; activeSymbol: string }) {
  const removeWidget = useTerminal((s) => s.removeWidget);
  const toggleLinked = useTerminal((s) => s.toggleLinked);
  const disabledPlugins = useDisabledPlugins((s) => s.disabled);
  // Unregistered types (see WidgetBody) are treated as not symbol-aware, so only
  // the remove button shows on their placeholder panel.
  const symbolAware = getWidget(w.type)?.symbolAware ?? false;
  return (
    // The Tour points at a widget by its type (lib/tour.ts, widgetTarget).
    <div className="terminal-panel" data-tour={widgetTarget(w.type)}>
      <div className="panel-title">
        <span>
          {widgetTitle(w.type)}
          {symbolAware && <SymbolTag widget={w} activeSymbol={activeSymbol} />}
        </span>
        <span className="flex gap-2 items-center">
          {symbolAware && (
            <button
              title={w.linked ? "Linked to active symbol (click to unlink)" : "Unlinked (click to link)"}
              onMouseDown={(e) => e.stopPropagation()}
              onClick={() => toggleLinked(w.id)}
              className={w.linked ? "text-[var(--amber)]" : "dim"}
            >
              ⛓
            </button>
          )}
          <button
            onMouseDown={(e) => e.stopPropagation()}
            onClick={() => removeWidget(w.id)}
            className="dim hover:text-[var(--down)]"
          >
            ✕
          </button>
        </span>
      </div>
      <div className="flex-1 overflow-auto min-h-0">
        <WidgetErrorBoundary name={widgetTitle(w.type)}>
          <WidgetBody widget={w} disabledPlugins={disabledPlugins} />
        </WidgetErrorBoundary>
      </div>
    </div>
  );
}

export default function Workspace() {
  const widgets = useTerminal((s) => s.widgets);
  const layout = useTerminal((s) => s.layout);
  const setLayout = useTerminal((s) => s.setLayout);
  const activeSymbol = useTerminal((s) => s.activeSymbol);
  const maximizedId = useTerminal((s) => s.maximizedWidget);
  const setMaximizedWidget = useTerminal((s) => s.setMaximizedWidget);
  const maximized = maximizedId ? widgets.find((w) => w.id === maximizedId) : undefined;

  // A maximized widget fills the Workspace (#158); Escape restores the grid, unless something
  // open inside it (a menu, the symbol search) took the key first, or the Command Palette is open.
  useEffect(() => {
    if (!maximized) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || e.defaultPrevented || useTerminal.getState().commandOpen) return;
      setMaximizedWidget(null);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [maximized, setMaximizedWidget]);

  if (maximized) {
    // The grid isn't drawn meanwhile, so its layout can't change: restoring shows it as it was.
    return (
      <div className="h-full p-1" data-maximized={maximized.id}>
        <WidgetPanel widget={maximized} activeSymbol={activeSymbol} />
      </div>
    );
  }

  return (
    <Grid
      className="layout"
      layout={layout}
      cols={12}
      rowHeight={30}
      margin={[4, 4]}
      draggableHandle=".panel-title"
      onLayoutChange={(l) => setLayout(l.map(({ i, x, y, w, h }) => ({ i, x, y, w, h })))}
    >
      {widgets.map((w) => (
        <div key={w.id}>
          <WidgetPanel widget={w} activeSymbol={activeSymbol} />
        </div>
      ))}
    </Grid>
  );
}
