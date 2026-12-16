"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { usePanelActivity, usePanelBusy } from "./panelActivity";
import PanelBody from "./PanelBody";
import { useUnsavedEdits } from "./unsavedEdits";
import PluginPane from "../plugins/PluginPane";
import { apiGet, apiPost, apiPut } from "../../lib/api";
import { MARKET_DATA_SOURCES_QUERY_KEY } from "../../lib/marketDataSourceOrder";
import { pluginSwitchUpdate } from "../../lib/pluginsPage";
import {
  buildPluginsUpdate,
  pluginCheckPath,
  pluginsNeedRefresh,
  PLUGIN_SETTINGS_QUERY_KEY,
  PLUGINS_PATH,
  type PluginSettingEdit,
  type PluginsResponse,
  type PluginsUpdate,
} from "../../lib/pluginSettings";
import { draftAfterSave } from "../../lib/settingsItemPanel";

/**
 * The panel of the Plugin `pluginId` (`/settings/plugins/<id>`, an Admin's; the Plugins page,
 * eodgooch/OpenTerminal#252, until #86), as PluginPane draws it. It reads GET
 * /api/settings/plugins, refreshed every few seconds while a Plugin's connection or a paid
 * Plugin's status is still settling (eodgooch/OpenTerminal#180, #33), so its state and its row's
 * lamp follow. Its switch applies at once with PUT /api/settings/plugins, and so asks for the
 * Market Data Sources again, which it changes; its server Settings save with its one Save, which
 * sends only this Plugin's changes; Check asks again with POST its check path. It reports its
 * unsaved edits to SettingsShell, which asks before they're left behind, and what it is doing,
 * which its row shows (#87).
 */
export default function PluginPanel({ pluginId }: { pluginId: string }) {
  const queryClient = useQueryClient();
  const activity = usePanelActivity();
  const [draft, setDraft] = useState<Record<string, PluginSettingEdit>>({});
  const plugins = useQuery({
    queryKey: PLUGIN_SETTINGS_QUERY_KEY,
    queryFn: () => apiGet<PluginsResponse>(PLUGINS_PATH),
    staleTime: 0,
    refetchInterval: (query) => (query.state.data && pluginsNeedRefresh(query.state.data.plugins) ? 5000 : false),
  });

  const put = (update: PluginsUpdate) =>
    apiPut<PluginsResponse>(PLUGINS_PATH, update).then((list) => queryClient.setQueryData(PLUGIN_SETTINGS_QUERY_KEY, list));
  // The TopBar's AI indicator comes from /api/status.
  const refreshStatus = () => void queryClient.invalidateQueries({ queryKey: ["status"] });
  const switchPlugin = useMutation({
    mutationFn: put,
    onError: activity.saveFailed,
    onSuccess: () => {
      activity.saved();
      refreshStatus();
      void queryClient.invalidateQueries({ queryKey: MARKET_DATA_SOURCES_QUERY_KEY });
    },
  });
  const save = useMutation({
    mutationFn: put,
    onError: activity.saveFailed,
    onSuccess: () => {
      activity.saved();
      refreshStatus();
    },
  });
  const check = useMutation({
    mutationFn: () => apiPost<PluginsResponse>(pluginCheckPath(pluginId), {}),
    onSuccess: (list) => queryClient.setQueryData(PLUGIN_SETTINGS_QUERY_KEY, list),
  });

  const plugin = plugins.data?.plugins.find((p) => p.id === pluginId);
  const update = plugin ? buildPluginsUpdate([plugin], {}, { [plugin.id]: draft }) : {};
  const dirty = Object.keys(update).length > 0;
  useUnsavedEdits(dirty);
  usePanelBusy(save.isPending || switchPlugin.isPending, check.isPending);

  if (plugins.error) {
    return (
      <PanelBody>
        <p className="so-error" role="alert">
          Couldn&apos;t load plugins: {(plugins.error as Error).message}
        </p>
      </PanelBody>
    );
  }
  if (!plugins.data) return <PanelBody><p className="so-note">Loading plugins…</p></PanelBody>;
  if (!plugin) {
    return (
      <PanelBody>
        <p className="so-note" role="alert">
          Nothing called &ldquo;{pluginId}&rdquo; is installed. Plugins are listed in eldorado.config.json and built
          into the app. Pick one from the board.
        </p>
      </PanelBody>
    );
  }
  return (
    <PluginPane
      plugin={plugin}
      settingsDraft={draft}
      onSettingChange={(key, value) => {
        // The next edit ends the save's confirmation (and a failed save's error), but never a save under way.
        if (!save.isPending) save.reset();
        setDraft((d) => ({ ...d, [key]: value }));
      }}
      onSwitch={(on) => {
        const switchUpdate = pluginSwitchUpdate(plugin, on);
        if (switchUpdate) switchPlugin.mutate(switchUpdate);
      }}
      switching={switchPlugin.isPending}
      switchError={switchPlugin.error}
      onCheck={() => check.mutate()}
      checking={check.isPending}
      checkError={check.error}
      dirty={dirty}
      saving={save.isPending}
      saved={save.isSuccess}
      saveError={save.error}
      onSave={() => {
        const sent = draft;
        save.mutate(update, { onSuccess: () => setDraft((d) => draftAfterSave(d, sent)) });
      }}
      onDiscard={() => {
        setDraft({});
        save.reset();
      }}
    />
  );
}
