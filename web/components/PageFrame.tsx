"use client";

import { useEffect, type ReactNode } from "react";
import { useTerminal } from "../store/terminal";
import CommandPalette from "./CommandPalette";
import TopBar from "./TopBar";

/**
 * A page other than the Workspace (the Accounts and Settings pages, ADR-0018, #52): the TopBar
 * above it and the Command Palette, opened by ⌘K or the user menu, over it. The Workspace
 * (Terminal.tsx) has its own frame, since its shortcuts also add widgets and wait for the Setup
 * Wizard and the Tour; the Sidebar and the Tour belong to it alone.
 */
export default function PageFrame({ children }: { children: ReactNode }) {
  const setCommandOpen = useTerminal((s) => s.setCommandOpen);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        setCommandOpen(true);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [setCommandOpen]);

  return (
    <div className="flex flex-col h-screen">
      <TopBar />
      <div className="flex flex-col flex-1 min-h-0 overflow-auto">{children}</div>
      <CommandPalette />
    </div>
  );
}
