"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import AdvancedSettings from "./AdvancedSettings";
import SettingsForm from "./SettingsForm";
import TestConnection from "./TestConnection";
import { apiGet, apiPut } from "../../lib/api";
import { connectionSaveWarning } from "../../lib/connectionTest";
import { useConnectionTest } from "../../lib/useConnectionTest";
import { buildSettingsUpdate, editDraft, type SettingsDraft, type SettingsResponse } from "../../lib/settingsForm";
import { useTerminal } from "../../store/terminal";

const SETTINGS_QUERY_KEY = ["settings"];

/**
 * The Settings modal (ADR-0010), opened from the TopBar's gear and the Command Palette's
 * "Settings" command. It loads GET /api/settings, keeps unsaved edits in a draft, and saves
 * only what changed with PUT /api/settings; the server applies it on the next request, so
 * there's nothing to restart. Its sections sit one after another in the body and share the
 * one draft, so Save covers them all: SettingsForm (the setup tier, which the Setup Wizard
 * reuses), then AdvancedSettings (the advanced tier). Plugins (#176) is the next sibling;
 * buildSettingsUpdate must save its fields too.
 */
export default function SettingsModal() {
  const open = useTerminal((s) => s.settingsOpen);
  const setOpen = useTerminal((s) => s.setSettingsOpen);
  const queryClient = useQueryClient();
  const [draft, setDraft] = useState<SettingsDraft>({});

  const { data, error, isLoading } = useQuery({
    queryKey: SETTINGS_QUERY_KEY,
    queryFn: () => apiGet<SettingsResponse>("/api/settings"),
    enabled: open,
    staleTime: 0,
  });

  const save = useMutation({
    mutationFn: (update: Record<string, string | null>) => apiPut<SettingsResponse>("/api/settings", update),
    onSuccess: (saved) => {
      queryClient.setQueryData(SETTINGS_QUERY_KEY, saved);
      // The TopBar's AI indicator comes from /api/status.
      queryClient.invalidateQueries({ queryKey: ["status"] });
      setOpen(false);
    },
  });

  const connectionTest = useConnectionTest(data?.settings, draft);

  // Each opening starts from what's saved, with no leftover edits, save error or test result.
  const resetSave = save.reset;
  const resetConnectionTest = connectionTest.reset;
  useEffect(() => {
    if (!open) return;
    setDraft({});
    resetSave();
    resetConnectionTest();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpen(false);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, setOpen, resetSave, resetConnectionTest]);

  if (!open) return null;

  const update = data ? buildSettingsUpdate(data.settings, draft) : {};
  const onChange = (name: string, value: string | null | undefined) =>
    setDraft((d) => (data ? editDraft(data.settings, d, name, value) : d));
  const dirty = Object.keys(update).length > 0;
  // A failed test warns beside Save but never disables it: the provider may only be down for now.
  const testWarning = connectionSaveWarning(connectionTest.result);

  return (
    <div className="fixed inset-0 bg-black/70 z-50 flex items-start justify-center pt-16" onClick={() => setOpen(false)}>
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="settings-title"
        className="w-[560px] max-h-[80vh] flex flex-col bg-[var(--panel)] border border-[var(--amber-dim)] text-[12px]"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="panel-title flex justify-between items-center">
          <span id="settings-title">SETTINGS</span>
          <button type="button" className="dim" aria-label="Close settings" onClick={() => setOpen(false)}>
            ✕
          </button>
        </div>
        <form
          className="flex flex-col flex-1 overflow-hidden"
          onSubmit={(e) => {
            e.preventDefault();
            if (dirty) save.mutate(update);
          }}
        >
          <div className="p-3 overflow-auto flex-1">
            {isLoading && <div className="dim">Loading settings…</div>}
            {error && <div className="down">Couldn't load settings: {(error as Error).message}</div>}
            {data && (
              <>
                <SettingsForm
                  settings={data.settings}
                  draft={draft}
                  onChange={onChange}
                  connectionTest={<TestConnection test={connectionTest} />}
                />
                <AdvancedSettings settings={data.settings} draft={draft} onChange={onChange} />
              </>
            )}
          </div>
          <div className="flex items-center gap-2 px-3 py-2 border-t border-[var(--border)]">
            <span className="flex-1 dim">
              {save.error ? (
                <span className="down">{(save.error as Error).message}</span>
              ) : testWarning ? (
                <span className="amber" role="alert">
                  ⚠ {testWarning}
                </span>
              ) : (
                "Changes apply to the next request. Settings set by environment can only be changed there."
              )}
            </span>
            <button type="button" className="term-btn" onClick={() => setOpen(false)}>
              Cancel
            </button>
            <button type="submit" className="term-btn amber" disabled={!dirty || save.isPending}>
              {save.isPending ? "Saving…" : "Save"}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
