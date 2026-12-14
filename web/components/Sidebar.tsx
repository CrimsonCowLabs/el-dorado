"use client";

import { useTerminal } from "../store/terminal";
import { listWidgets } from "../lib/widgetRegistry";
import { offeredWidgets, useDisabledPlugins } from "../lib/pluginAvailability";
import "./allWidgets";

export default function Sidebar() {
  const addWidget = useTerminal((s) => s.addWidget);
  const resetWorkspace = useTerminal((s) => s.resetWorkspace);
  const disabledPlugins = useDisabledPlugins((s) => s.disabled);

  return (
    <nav data-tour="sidebar" className="w-32 bg-[var(--panel)] border-r border-[var(--border)] flex flex-col shrink-0">
      <div className="dim px-2 py-1 text-[10px] uppercase tracking-wider border-b border-[var(--border)]">
        Add widget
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
