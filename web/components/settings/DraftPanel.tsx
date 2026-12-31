"use client";

import { APP_LABELS } from "@crimsoncowlabs/el-dorado-settings-catalogue/help";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import ChatGptSignIn from "./ChatGptSignIn";
import { useLlmCheckResult, usePanelActivity, usePanelBusy } from "./panelActivity";
import PanelBody from "./PanelBody";
import PanelFoot from "./PanelFoot";
import SettingField from "./SettingField";
import { useUnsavedEdits } from "./unsavedEdits";
import { aiAvailabilityQuery, aiSourceNote } from "../../lib/aiAvailability";
import { apiGet, apiPut } from "../../lib/api";
import { LLM_CHECKS_QUERY_KEY } from "../../lib/llmChecks";
import { PLUGIN_SETTINGS_QUERY_KEY } from "../../lib/pluginSettings";
import type { SettingsItemId } from "../../lib/settingsBoard";
import {
  editDraft,
  signsIn,
  chosenProvider,
  SETTINGS_QUERY_KEY,
  type SettingsDraft,
  type SettingsResponse,
  type SettingsUpdate,
} from "../../lib/settingsForm";
import { testAlertChannel, type ChannelTestResult } from "../../lib/priceAlerts";
import {
  channelTestValues,
  draftAfterSave,
  PANEL_HINT,
  panelStatus,
  settingsItemSettings,
  settingsItemUpdate,
} from "../../lib/settingsItemPanel";
import { useConnectionTest } from "../../lib/useConnectionTest";

/**
 * The panel of a Settings item whose Settings save with PUT /api/settings (#85): the LLM
 * Provider, its advanced Settings, the Trading Switch, and the server's Finnhub key, License
 * Key (ADR-0010: one for the whole account), Shared AI and Bargo key. It loads GET
 * /api/settings, keeps this item's unsaved edits in its own draft, and its one Save sends only
 * this item's changes (settingsItemUpdate); the server applies them
 * on the next request. A Setting set by environment is shown disabled, "set by environment".
 * The LLM Provider's panel also has Test connection, whose failure warns under Save but never
 * disables it, and says whose LLM Provider the AI assistant uses (#69). It reports its unsaved
 * edits to SettingsShell, which asks before they're left behind, and what it is doing, which
 * its row shows (#87). Alert delivery's panel (#165) has a Test button for ntfy and one for
 * Telegram, each sending a test message with the values shown, saved or not.
 */
export default function DraftPanel({ id }: { id: SettingsItemId }) {
  const queryClient = useQueryClient();
  const activity = usePanelActivity();
  const [draft, setDraft] = useState<SettingsDraft>({});
  const { data, error, isLoading } = useQuery({
    queryKey: SETTINGS_QUERY_KEY,
    queryFn: () => apiGet<SettingsResponse>("/api/settings"),
    staleTime: 0,
  });
  const llmProvider = id === "llm-provider";
  const { data: ai } = useQuery({ ...aiAvailabilityQuery, enabled: llmProvider });

  const save = useMutation({
    mutationFn: async (update: SettingsUpdate) => {
      queryClient.setQueryData(SETTINGS_QUERY_KEY, await apiPut<SettingsResponse>("/api/settings", update));
    },
    onError: activity.saveFailed,
    onSuccess: () => {
      activity.saved();
      // The TopBar's AI indicator, and whose LLM Provider answers (#69), are under ["status"].
      void queryClient.invalidateQueries({ queryKey: ["status"] });
      // A new License Key changes what the paid Plugins' hosted APIs answer, so their rows' lamps.
      if (id === "license-key") void queryClient.invalidateQueries({ queryKey: PLUGIN_SETTINGS_QUERY_KEY });
      // The save forgot the LLM Provider rows' on-load answer on the server: check again now, with
      // the row's lamp `checking` until it answers (#88).
      if (id === "llm-provider" || id === "llm-advanced") void queryClient.resetQueries({ queryKey: LLM_CHECKS_QUERY_KEY });
    },
  });
  // Alert delivery's channels (#165), each tested with a message sent with this draft.
  const alertDelivery = id === "alert-delivery";
  const channelTest = useMutation<ChannelTestResult, Error, "ntfy" | "telegram">({
    mutationFn: (channel) => testAlertChannel(channel, channelTestValues(channel, data?.settings ?? [], draft)),
  });
  // Only the LLM Provider's panel tests a connection: with this draft, so with the saved advanced Settings.
  const connectionTest = useConnectionTest(llmProvider ? data?.settings : undefined, draft);

  const settings = data?.settings ?? [];
  const fields = settingsItemSettings(id, settings, draft);
  const update = settingsItemUpdate(id, settings, draft);
  const dirty = Object.keys(update).length > 0;
  useUnsavedEdits(dirty);
  // The row's lamp: out while saving, breathing while Test connection runs, red when it failed (#87).
  usePanelBusy(save.isPending, connectionTest.pending || channelTest.isPending);
  useLlmCheckResult(connectionTest.result);

  const onChange = (name: string, value: string | null | undefined) => {
    // The next edit ends the save's confirmation (and a failed save's error), but never a save under way.
    if (!save.isPending) save.reset();
    channelTest.reset();
    setDraft((d) => editDraft(settings, d, name, value));
  };
  const discard = () => {
    setDraft({});
    save.reset();
    connectionTest.reset();
    channelTest.reset();
  };

  if (isLoading) return <PanelBody><p className="so-note">Loading settings…</p></PanelBody>;
  if (error || !data) {
    return (
      <PanelBody>
        <p className="so-error" role="alert">
          Couldn&apos;t load settings: {error ? (error as Error).message : "no answer"}
        </p>
      </PanelBody>
    );
  }

  const note = llmProvider ? aiSourceNote(ai) : null;
  const providerSignsIn = llmProvider && signsIn(chosenProvider(settings, draft));
  const renderField = (name: string) => {
    const s = fields.find((f) => f.name === name);
    return s ? <SettingField key={s.name} look="board" setting={s} draft={draft[s.name]} onChange={(v) => onChange(s.name, v)} /> : null;
  };
  const [first, ...rest] = fields.map((s) => s.name);

  return (
    <form
      className="settings-panel-form"
      onSubmit={(e) => {
        e.preventDefault();
        if (!dirty || save.isPending) return;
        // Everything is saved, so the panel shows what's stored again; a secret just saved shows as set.
        const sent = draft;
        save.mutate(update, { onSuccess: () => setDraft((d) => draftAfterSave(d, sent)) });
      }}
    >
      <PanelBody>
        {note && <p className="so-intro">{note}</p>}
        {fields.length === 0 && <p className="so-note">The server reports nothing to set here.</p>}
        {first !== undefined && renderField(first)}
        {providerSignsIn && <ChatGptSignIn />}
        {rest.map(renderField)}
      </PanelBody>
      {fields.length > 0 && (
        <PanelFoot
          status={panelStatus({
            saveError: save.error,
            saved: save.isSuccess && !dirty,
            test: connectionTest.result,
            channelTest: channelTest.error ? { ok: false, message: channelTest.error.message } : (channelTest.data ?? null),
            hint: connectionTest.available
              ? `${PANEL_HINT} Test connection checks the values above, with the saved advanced Settings, without saving them.`
              : alertDelivery
                ? "Your Price Alerts always show in the app, and also go to each channel set up here. Test sends a test message with the values above, without saving them."
                : PANEL_HINT,
          })}
          dirty={dirty}
          saving={save.isPending}
          onDiscard={discard}
          actions={
            alertDelivery ? (
              <>
                {(["ntfy", "telegram"] as const).map((channel) => (
                  <button
                    key={channel}
                    type="button"
                    className="so-btn"
                    onClick={() => {
                      // The test's answer, not an earlier save's, is the status line's.
                      if (!save.isPending) save.reset();
                      channelTest.mutate(channel);
                    }}
                    disabled={channelTest.isPending}
                  >
                    {channelTest.isPending && channelTest.variables === channel
                      ? "Sending…"
                      : `Test ${channel === "ntfy" ? "ntfy" : "Telegram"}`}
                  </button>
                ))}
              </>
            ) : (
              connectionTest.available && (
                <button type="button" className="so-btn" onClick={connectionTest.run} disabled={connectionTest.pending}>
                  {connectionTest.pending ? "Testing…" : APP_LABELS.TEST_CONNECTION}
                </button>
              )
            )
          }
        />
      )}
    </form>
  );
}
