"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useReducer, useState } from "react";
import AdvancedSettings from "./AdvancedSettings";
import ChatGptSignIn from "./ChatGptSignIn";
import MarketDataSourceOrder from "./MarketDataSourceOrder";
import PluginSettings from "./PluginSettings";
import SettingsFooter from "./SettingsFooter";
import SettingsForm from "./SettingsForm";
import TestConnection from "./TestConnection";
import { apiGet, apiPost, apiPut } from "../../lib/api";
import { connectionSaveWarning } from "../../lib/connectionTest";
import {
  buildMarketDataOrderUpdate,
  MARKET_DATA_SOURCES_PATH,
  MARKET_DATA_SOURCES_QUERY_KEY,
  moveMarketDataSource,
  resetMarketDataOrder,
  type MarketDataOrderDraft,
  type MarketDataSourcesResponse,
} from "../../lib/marketDataSourceOrder";
import { useConnectionTest } from "../../lib/useConnectionTest";
import {
  buildPluginsUpdate,
  hasPluginStatus,
  pluginCheckPath,
  PLUGIN_SETTINGS_QUERY_KEY,
  PLUGINS_PATH,
  type PluginSettingsDraft,
  type PluginsDraft,
  type PluginsResponse,
  type PluginsUpdate,
  type TradeGrantsDraft,
} from "../../lib/pluginSettings";
import {
  buildSettingsUpdate,
  editDraft,
  LICENSE_KEY_SETTING,
  licenseKeySetting,
  SETTINGS_QUERY_KEY,
  type SettingsDraft,
  type SettingsResponse,
} from "../../lib/settingsForm";
import { saveConfirmation } from "../../lib/settingsSave";
import { useTerminal } from "../../store/terminal";

/**
 * The Settings modal (ADR-0010), opened from the TopBar's gear and the Command Palette's
 * "Settings" command. It loads GET /api/settings, keeps unsaved edits in a draft, and saves
 * only what changed with PUT /api/settings; the server applies it on the next request, so
 * there's nothing to restart. Its sections sit one after another in the body and share the
 * one draft, so Save covers them all: SettingsForm (the setup tier, which the Setup Wizard
 * reuses), then AdvancedSettings (the advanced tier), then PluginSettings (#176), which
 * switches Plugins on and off, and edits each Plugin's own Settings (#177), through GET/PUT
 * /api/settings/plugins with its own drafts, and gives or revokes a trading Plugin's Trade
 * Grant (#203) in the same request. The License Key shown in PluginSettings (#179) is a core
 * Setting, so it lives in the core draft and is saved with PUT /api/settings. Below the
 * Plugins is the order of Market Data Sources (#195), with its own draft, saved with PUT
 * /api/settings/plugins/market-data-sources. Save sends whichever of the updates has changes.
 * A successful save keeps the modal open, clears the drafts and confirms it in the footer
 * until the next edit (#244).
 */
export default function SettingsModal() {
  const open = useTerminal((s) => s.settingsOpen);
  const setOpen = useTerminal((s) => s.setSettingsOpen);
  const queryClient = useQueryClient();
  const [draft, setDraft] = useState<SettingsDraft>({});
  const [pluginsDraft, setPluginsDraft] = useState<PluginsDraft>({});
  const [pluginSettingsDraft, setPluginSettingsDraft] = useState<PluginSettingsDraft>({});
  const [tradeGrantsDraft, setTradeGrantsDraft] = useState<TradeGrantsDraft>({});
  const [marketDataDraft, setMarketDataDraft] = useState<MarketDataOrderDraft>({});
  const [saved, confirmSave] = useReducer(saveConfirmation, false);

  const { data, error, isLoading } = useQuery({
    queryKey: SETTINGS_QUERY_KEY,
    queryFn: () => apiGet<SettingsResponse>("/api/settings"),
    enabled: open,
    staleTime: 0,
  });

  const plugins = useQuery({
    queryKey: PLUGIN_SETTINGS_QUERY_KEY,
    queryFn: () => apiGet<PluginsResponse>(PLUGINS_PATH),
    enabled: open,
    staleTime: 0,
    // A paid Plugin's status changes as its widgets' proxied calls come back (#180), so while
    // one is listed and the modal is open, the list is refreshed every few seconds.
    refetchInterval: (query) => (query.state.data && hasPluginStatus(query.state.data.plugins) ? 5000 : false),
  });

  const marketData = useQuery({
    queryKey: MARKET_DATA_SOURCES_QUERY_KEY,
    queryFn: () => apiGet<MarketDataSourcesResponse>(MARKET_DATA_SOURCES_PATH),
    enabled: open,
    staleTime: 0,
  });

  // Check (#180): asks one Plugin's hosted API for its status again; the answer is the new list.
  const check = useMutation({
    mutationFn: (id: string) => apiPost<PluginsResponse>(pluginCheckPath(id), {}),
    onSuccess: (list) => queryClient.setQueryData(PLUGIN_SETTINGS_QUERY_KEY, list),
  });

  const save = useMutation({
    mutationFn: async (changes: {
      settings: Record<string, string | null>;
      plugins: PluginsUpdate;
      marketData: MarketDataOrderDraft;
    }) => {
      // Up to three requests, one after the other. Each one saves all or nothing, and each response
      // refreshes its own section, so after a failure Save retries only what is still unsaved.
      if (Object.keys(changes.plugins).length > 0) {
        queryClient.setQueryData(PLUGIN_SETTINGS_QUERY_KEY, await apiPut<PluginsResponse>(PLUGINS_PATH, changes.plugins));
      }
      if (Object.keys(changes.settings).length > 0) {
        queryClient.setQueryData(SETTINGS_QUERY_KEY, await apiPut<SettingsResponse>("/api/settings", changes.settings));
      }
      if (Object.keys(changes.marketData).length > 0) {
        queryClient.setQueryData(
          MARKET_DATA_SOURCES_QUERY_KEY,
          await apiPut<MarketDataSourcesResponse>(MARKET_DATA_SOURCES_PATH, changes.marketData)
        );
      }
    },
    onSuccess: () => {
      // The TopBar's AI indicator comes from /api/status.
      queryClient.invalidateQueries({ queryKey: ["status"] });
      // Everything is saved, so the form shows what's stored again; a secret just saved shows as set.
      setDraft({});
      setPluginsDraft({});
      setPluginSettingsDraft({});
      setTradeGrantsDraft({});
      setMarketDataDraft({});
      confirmSave("saved");
    },
    onError: () => confirmSave("failed"),
  });

  const connectionTest = useConnectionTest(data?.settings, draft);

  // Each opening starts from what's saved, with no leftover edits, save error or test result.
  const resetSave = save.reset;
  const resetConnectionTest = connectionTest.reset;
  const resetCheck = check.reset;
  useEffect(() => {
    if (!open) return;
    setDraft({});
    setPluginsDraft({});
    setPluginSettingsDraft({});
    setTradeGrantsDraft({});
    setMarketDataDraft({});
    resetSave();
    resetConnectionTest();
    resetCheck();
    confirmSave("opened");
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpen(false);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, setOpen, resetSave, resetConnectionTest, resetCheck]);

  if (!open) return null;

  const update = data ? buildSettingsUpdate(data.settings, draft) : {};
  // Any edit clears the "Settings saved" confirmation (#244).
  const edited = () => confirmSave("edited");
  const onChange = (name: string, value: string | null | undefined) => {
    edited();
    setDraft((d) => (data ? editDraft(data.settings, d, name, value) : d));
  };
  const pluginsUpdate = plugins.data
    ? buildPluginsUpdate(plugins.data.plugins, pluginsDraft, pluginSettingsDraft, tradeGrantsDraft)
    : {};
  const marketDataUpdate = marketData.data ? buildMarketDataOrderUpdate(marketData.data.kinds, marketDataDraft) : {};
  const dirty =
    Object.keys(update).length > 0 || Object.keys(pluginsUpdate).length > 0 || Object.keys(marketDataUpdate).length > 0;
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
            if (dirty) save.mutate({ settings: update, plugins: pluginsUpdate, marketData: marketDataUpdate });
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
            {/* Loaded on its own, so it shows even if the core Settings fail to load. */}
            {plugins.error && <div className="down mt-4">Couldn&apos;t load plugins: {(plugins.error as Error).message}</div>}
            {plugins.data && (
              <PluginSettings
                plugins={plugins.data.plugins}
                draft={pluginsDraft}
                onToggle={(id, on) => {
                  edited();
                  setPluginsDraft((d) => ({ ...d, [id]: on }));
                }}
                settingsDraft={pluginSettingsDraft}
                onSettingChange={(id, key, value) => {
                  edited();
                  setPluginSettingsDraft((d) => ({ ...d, [id]: { ...d[id], [key]: value } }));
                }}
                licenseKey={data ? licenseKeySetting(data.settings) : undefined}
                licenseKeyDraft={draft[LICENSE_KEY_SETTING]}
                onLicenseKeyChange={(value) => onChange(LICENSE_KEY_SETTING, value)}
                onCheck={(id) => check.mutate(id)}
                checking={check.isPending ? check.variables : null}
                tradeGrantsDraft={tradeGrantsDraft}
                onTradeGrantChange={(id, granted) => {
                  edited();
                  setTradeGrantsDraft((d) => ({ ...d, [id]: granted }));
                }}
              />
            )}
            {check.error && <div className="down mt-2">Couldn&apos;t check: {(check.error as Error).message}</div>}
            {marketData.error && (
              <div className="down mt-4">
                Couldn&apos;t load the Market Data Sources: {(marketData.error as Error).message}
              </div>
            )}
            {marketData.data && (
              <MarketDataSourceOrder
                kinds={marketData.data.kinds}
                draft={marketDataDraft}
                onMove={(kind, id, delta) => {
                  edited();
                  setMarketDataDraft((d) => moveMarketDataSource(kind, d, id, delta));
                }}
                onReset={(kind) => {
                  edited();
                  setMarketDataDraft((d) => resetMarketDataOrder(kind, d));
                }}
              />
            )}
          </div>
          <SettingsFooter
            saved={saved}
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
