"use client";

import { create } from "zustand";
import { persist } from "zustand/middleware";

/** Where this device keeps whether the Accounts page's AI column is collapsed. */
export const ACCOUNTS_AI_KEY = "eldorado-accounts-ai";

/**
 * Whether the Accounts page's AI column is collapsed to its strip (#99), remembered on this device
 * in localStorage, as the Tour's seen steps are (lib/pluginTourSteps.ts): a layout preference for
 * one browser, not part of the Workspace the server keeps. It starts open, as the server renders
 * the page, and reads what was kept only once the panel has mounted (AccountsAiPanel calls
 * `persist.rehydrate()`), so the first render matches the server's.
 */
export const useAccountsAi = create<{ collapsed: boolean; setCollapsed: (collapsed: boolean) => void }>()(
  persist(
    (set) => ({
      collapsed: false,
      setCollapsed: (collapsed) => set({ collapsed }),
    }),
    { name: ACCOUNTS_AI_KEY, partialize: (s) => ({ collapsed: s.collapsed }), skipHydration: true }
  )
);
