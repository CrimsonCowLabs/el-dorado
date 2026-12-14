"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import ManagePluginsLink from "./ManagePluginsLink";
import { useEffect, useState } from "react";
import AdvancedSettings from "./AdvancedSettings";
import PasskeySettings from "./PasskeySettings";
import { PasswordSettings, SessionSettings } from "./SignInSettings";
import ChatGptSignIn from "./ChatGptSignIn";
import SettingsFooter from "./SettingsFooter";
import SettingsForm from "./SettingsForm";
import TestConnection from "./TestConnection";
import { apiGet, apiPut } from "../../lib/api";
import { connectionSaveWarning } from "../../lib/connectionTest";
import { confirmLeaving } from "../../lib/pluginsPage";
import { useConnectionTest } from "../../lib/useConnectionTest";
import {
  buildSettingsUpdate,
  editDraft,
  SETTINGS_QUERY_KEY,
  type SettingsDraft,
  type SettingsResponse,
} from "../../lib/settingsForm";
import { useTerminal } from "../../store/terminal";

/**
 * The Settings modal (ADR-0010), opened from the TopBar's gear and the Command Palette's
 * "Settings" command. It loads GET /api/settings, keeps unsaved edits in a draft, and saves
 * only what changed with PUT /api/settings; the server applies it on the next request, so
 * there's nothing to restart. Its sections sit one after another in the body and share the
 * one draft, so Save covers them all: SettingsForm (the setup tier, which the Setup Wizard
 * reuses), then AdvancedSettings (the advanced tier). PasskeySettings (#18, #19) registers, lists,
 * renames and removes passkeys, and PasswordSettings and SessionSettings (#19) change the
 * password and sign out other sessions; each acts straight away and isn't part of the draft.
 * The License Key, the Plugins and the order of Market Data Sources live on the Plugins page
 * (eodgooch/OpenTerminal#252), which **Manage plugins →** opens.
 * A successful save keeps the modal open, clears the draft and confirms it in SettingsFooter
 * until the next edit (eodgooch/OpenTerminal#244).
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
    mutationFn: async (settings: Record<string, string | null>) => {
      queryClient.setQueryData(SETTINGS_QUERY_KEY, await apiPut<SettingsResponse>("/api/settings", settings));
    },
    onSuccess: () => {
      // The TopBar's AI indicator comes from /api/status.
      queryClient.invalidateQueries({ queryKey: ["status"] });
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
            if (!dirty) return;
            // The modal stays open and the footer confirms the save (eodgooch/OpenTerminal#244). Everything is saved, so
            // the form shows what's stored again; a secret just saved shows as set. Passed here, not
            // to useMutation, so a save that finishes after Settings was closed and reopened (which
            // resets the mutation) doesn't clear the reopened form.
            save.mutate(update, { onSuccess: () => setDraft({}) });
          }}
        >
          <div className="p-3 overflow-auto flex-1">
            {isLoading && <div className="dim">Loading settings…</div>}
            {error && <div className="down">Couldn&apos;t load settings: {(error as Error).message}</div>}
            {data && (
              <>
                <SettingsForm
                  settings={data.settings}
                  draft={draft}
                  onChange={onChange}
                  connectionTest={<TestConnection test={connectionTest} />}
                  providerSignIn={<ChatGptSignIn />}
                />
                <AdvancedSettings settings={data.settings} draft={draft} onChange={onChange} />
              </>
            )}
            <PasskeySettings />
            <PasswordSettings />
            <SessionSettings />
            <ManagePluginsLink
              onOpen={(e) => {
                if (!confirmLeaving(dirty, (q) => window.confirm(q))) e.preventDefault();
                else setOpen(false);
              }}
            />
          </div>
          <SettingsFooter
            saveSucceeded={save.isSuccess}
            saveError={save.error}
            testWarning={testWarning}
            dirty={dirty}
            saving={save.isPending}
            onClose={() => setOpen(false)}
          />
        </form>
      </div>
    </div>
  );
}
