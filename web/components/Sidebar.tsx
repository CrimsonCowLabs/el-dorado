"use client";

import { APP_LABELS } from "@crimsoncowlabs/el-dorado-settings-catalogue/help";
import { useTerminal } from "../store/terminal";
import { gridRowsFor, TILE_PRESETS } from "../lib/chartTiling";
import { listWidgets } from "../lib/widgetRegistry";
import { offeredWidgets, useDisabledPlugins } from "../lib/pluginAvailability";
import "./allWidgets";

export default function Sidebar() {
  const addWidget = useTerminal((s) => s.addWidget);
  const resetWorkspace = useTerminal((s) => s.resetWorkspace);
  const tileCharts = useTerminal((s) => s.tileCharts);
  const setMaximizedWidget = useTerminal((s) => s.setMaximizedWidget);
  // Tiles fill the Workspace's visible height (#167); the grid is drawn in its <main>.
  const tile = (preset: (typeof TILE_PRESETS)[number]) => {
    const height = document.querySelector("[data-workspace-area]")?.clientHeight ?? window.innerHeight;
    setMaximizedWidget(null);
    tileCharts(preset, gridRowsFor(height));
  };
  const disabledPlugins = useDisabledPlugins((s) => s.disabled);

  return (
    <nav data-tour="sidebar" className="w-32 bg-[var(--panel)] border-r border-[var(--border)] flex flex-col shrink-0">
      <div className="dim px-2 py-1 text-[10px] uppercase tracking-wider border-b border-[var(--border)]">
        {APP_LABELS.ADD_WIDGET}
      </div>
      {/* Registration order is the menu order (built-ins first, see builtinWidgets; then plugins).
          A switched-off Plugin's widgets aren't offered (ADR-0010, eodgooch/OpenTerminal#176). */}
      {offeredWidgets(listWidgets(), disabledPlugins).map((def) => (
        <button
          key={def.type}
          onClick={() => addWidget(def.type)}
          className="text-left px-2 py-1.5 text-[11px] hover:bg-[#1a1a1a] hover:text-[var(--amber)] flex justify-between"
        >
          <span>{def.menuLabel}</span>
          <span className="dim text-[9px]">{def.shortcut ? `⌥${def.shortcut}` : ""}</span>
        </button>
      ))}
      <div className="dim px-2 py-1 mt-2 text-[10px] uppercase tracking-wider border-y border-[var(--border)]">
        Tile charts
      </div>
      {/* Tiling presets (#167): 2, 4 or 6 chart widgets laid out over the Workspace at once. */}
      <div className="flex" role="group" aria-label="Tile charts">
        {TILE_PRESETS.map((n) => (
          <button
            key={n}
            onClick={() => tile(n)}
            title={`Lay out ${n} charts over the Workspace`}
            aria-label={`Tile ${n} charts`}
            className="flex-1 px-2 py-1.5 text-[11px] hover:bg-[#1a1a1a] hover:text-[var(--amber)]"
          >
            {n}
          </button>
        ))}
      </div>
      <div className="mt-auto border-t border-[var(--border)]">
        <button
          onClick={resetWorkspace}
          className="w-full text-left px-2 py-1.5 text-[11px] dim hover:text-[var(--down)]"
        >
          RESET LAYOUT
        </button>
      </div>
    </nav>
  );
}
