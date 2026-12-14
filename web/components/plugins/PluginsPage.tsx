"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import Link from "next/link";
import { useEffect, useState, type MouseEvent } from "react";
import LicenseKeyPane from "./LicenseKeyPane";
import PluginPane from "./PluginPane";
import PluginsList from "./PluginsList";
import SaveForm from "./SaveForm";
import MarketDataSourceOrder from "../settings/MarketDataSourceOrder";
import { apiGet, apiPost, apiPut } from "../../lib/api";
import {
  buildMarketDataOrderUpdate,
  MARKET_DATA_SOURCES_PATH,
  MARKET_DATA_SOURCES_QUERY_KEY,
  moveMarketDataSource,
  resetMarketDataOrder,
  type MarketDataOrderDraft,
  type MarketDataSourcesResponse,
} from "../../lib/marketDataSourceOrder";
import {
  buildPluginsUpdate,
  pluginsNeedRefresh,
  pluginCheckPath,
  PLUGIN_SETTINGS_QUERY_KEY,
  PLUGINS_PATH,
  type PluginSettingsDraft,
  type PluginsResponse,
  type PluginsUpdate,
  type PluginView,
} from "../../lib/pluginSettings";
import {
  confirmLeaving,
  LICENSE_KEY_ITEM,
  pluginsPageHref,
  pluginsPageList,
  pluginSwitchUpdate,
  pluginsPageItemIdOf,
  resolvePluginsPageItem,
  tradeGrantUpdate,
} from "../../lib/pluginsPage";
import {
  buildSettingsUpdate,
  LICENSE_KEY_SETTING,
  licenseKeySetting,
  SETTINGS_QUERY_KEY,
  type SettingsResponse,
} from "../../lib/settingsForm";

/** The narrow screen's list, at /settings/plugins, as somewhere a link goes. */
const LIST_ITEM = "";

/**
 * The Plugins page (eodgooch/OpenTerminal#252), at /settings/plugins/[id]: a list of the License Key, the Market Data
 * Sources and each Plugin, and a detail pane for the one the URL names (the first Plugin when it
 * names none). A Plugin's switch, and its Trade Grant after a confirmation, apply at once with
 * PUT /api/settings/plugins. Its Plugin Settings, the License Key (PUT /api/settings) and the
 * order of Market Data Sources (PUT MARKET_DATA_SOURCES_PATH) each have their own Save; leaving
 * an item or the page with unsaved edits asks first. Below about 720px wide it is two screens at
 * the same URLs: the list at /settings/plugins, the detail with a ← Plugins link at an item's.
 */
export default function PluginsPage({ itemId }: { itemId?: string }) {
  const queryClient = useQueryClient();
  const [licenseKeyDraft, setLicenseKeyDraft] = useState<string | null | undefined>(undefined);
  const [pluginSettingsDraft, setPluginSettingsDraft] = useState<PluginSettingsDraft>({});
  const [marketDataDraft, setMarketDataDraft] = useState<MarketDataOrderDraft>({});

  const settings = useQuery({
    queryKey: SETTINGS_QUERY_KEY,
    queryFn: () => apiGet<SettingsResponse>("/api/settings"),
    staleTime: 0,
  });
  const plugins = useQuery({
    queryKey: PLUGIN_SETTINGS_QUERY_KEY,
    queryFn: () => apiGet<PluginsResponse>(PLUGINS_PATH),
    staleTime: 0,
    // A paid Plugin's status changes as its widgets' proxied calls come back (eodgooch/OpenTerminal#180), and a
    // Plugin may report its connection by itself (#33), so while either is listed, the list is
    // refreshed every few seconds.
    refetchInterval: (query) => (query.state.data && pluginsNeedRefresh(query.state.data.plugins) ? 5000 : false),
  });
  const marketData = useQuery({
    queryKey: MARKET_DATA_SOURCES_QUERY_KEY,
    queryFn: () => apiGet<MarketDataSourcesResponse>(MARKET_DATA_SOURCES_PATH),
    staleTime: 0,
  });

  const putPlugins = (update: PluginsUpdate) =>
    apiPut<PluginsResponse>(PLUGINS_PATH, update).then((list) => queryClient.setQueryData(PLUGIN_SETTINGS_QUERY_KEY, list));
  // The TopBar's AI indicator comes from /api/status.
  const refreshStatus = () => queryClient.invalidateQueries({ queryKey: ["status"] });

  // A Plugin's switch or Trade Grant, applied at once. A switch changes which Market Data
  // Sources are on, so their list is asked for again.
  const switchPlugin = useMutation({
    mutationFn: ({ update }: { id: string; update: PluginsUpdate }) => putPlugins(update),
    onSuccess: () => {
      void refreshStatus();
      void queryClient.invalidateQueries({ queryKey: MARKET_DATA_SOURCES_QUERY_KEY });
    },
  });
  const savePluginSettings = useMutation({
    mutationFn: ({ update }: { id: string; update: PluginsUpdate }) => putPlugins(update),
    onSuccess: refreshStatus,
  });
  const saveLicenseKey = useMutation({
    mutationFn: async (update: Record<string, string | null>) =>
      queryClient.setQueryData(SETTINGS_QUERY_KEY, await apiPut<SettingsResponse>("/api/settings", update)),
    onSuccess: refreshStatus,
  });
  const saveMarketData = useMutation({
    mutationFn: async (update: MarketDataOrderDraft) =>
      queryClient.setQueryData(
        MARKET_DATA_SOURCES_QUERY_KEY,
        await apiPut<MarketDataSourcesResponse>(MARKET_DATA_SOURCES_PATH, update)
      ),
  });
  // Check (eodgooch/OpenTerminal#180, eodgooch/OpenTerminal#204): asks again; the answer is the new list.
  const check = useMutation({
    mutationFn: (id: string) => apiPost<PluginsResponse>(pluginCheckPath(id), {}),
    onSuccess: (list) => queryClient.setQueryData(PLUGIN_SETTINGS_QUERY_KEY, list),
  });

  const licenseKey = settings.data ? licenseKeySetting(settings.data.settings) : undefined;
  const list = plugins.data ? pluginsPageList(plugins.data.plugins, licenseKey) : undefined;
  // The License Key's row waits for /api/settings, so its URL does too.
  const resolving = !plugins.data || (itemId === LICENSE_KEY_ITEM && settings.isLoading);
  const item = resolving ? undefined : resolvePluginsPageItem(itemId, plugins.data!.plugins, licenseKey);

  const pluginUpdate = (plugin: PluginView) =>
    buildPluginsUpdate([plugin], {}, { [plugin.id]: pluginSettingsDraft[plugin.id] ?? {} });
  const licenseKeyUpdate =
    settings.data && licenseKeyDraft !== undefined
      ? buildSettingsUpdate(settings.data.settings, { [LICENSE_KEY_SETTING]: licenseKeyDraft })
      : {};
  const marketDataUpdate = marketData.data ? buildMarketDataOrderUpdate(marketData.data.kinds, marketDataDraft) : {};
  const changed = (update: object) => Object.keys(update).length > 0;
  const licenseKeyDirty = changed(licenseKeyUpdate);
  const marketDataDirty = changed(marketDataUpdate);
  const pluginDirty = (plugin: PluginView) => changed(pluginUpdate(plugin));
  const itemDirty =
    item?.kind === "plugin"
      ? pluginDirty(item.plugin)
      : item?.kind === "license-key"
        ? licenseKeyDirty
        : item?.kind === "market-data" && marketDataDirty;
  const anyDirty = licenseKeyDirty || marketDataDirty || (plugins.data?.plugins.some(pluginDirty) ?? false);

  // Each item opens with no leftover save confirmation, error or Check error.
  const currentId = pluginsPageItemIdOf(item);
  const resets = [switchPlugin.reset, savePluginSettings.reset, saveLicenseKey.reset, saveMarketData.reset, check.reset];
  useEffect(() => {
    for (const reset of resets) reset();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- the resets are stable; only the item matters.
  }, [currentId]);

  // Closing the tab or reloading with unsaved edits asks first.
  useEffect(() => {
    if (!anyDirty) return;
    const onBeforeUnload = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      e.returnValue = "";
    };
    window.addEventListener("beforeunload", onBeforeUnload);
    return () => window.removeEventListener("beforeunload", onBeforeUnload);
  }, [anyDirty]);

  /** Drops the unsaved edits of the item shown, or with `all`, of every item. */
  const discardDrafts = (all: boolean) => {
    if (all || item?.kind === "license-key") setLicenseKeyDraft(undefined);
    if (all || item?.kind === "market-data") setMarketDataDraft({});
    if (all) setPluginSettingsDraft({});
    else if (item?.kind === "plugin") setPluginSettingsDraft((d) => ({ ...d, [item.plugin.id]: {} }));
  };
  /** A link to another item (or LIST_ITEM) asks first with unsaved edits in the item shown, and a
   * link out of the page (`toItemId` undefined) with unsaved edits in any item; going on drops them. */
  const guardLeaving = (e: MouseEvent<HTMLAnchorElement>, toItemId?: string) => {
    if (toItemId !== undefined && toItemId === currentId) return;
    const leavingPage = toItemId === undefined;
    if (!confirmLeaving(leavingPage ? anyDirty : !!itemDirty, (q) => window.confirm(q))) {
      e.preventDefault();
      return;
    }
    discardDrafts(leavingPage);
  };

  const onSwitch = (plugin: PluginView, on: boolean) => {
    const update = pluginSwitchUpdate(plugin, on);
    if (update) switchPlugin.mutate({ id: plugin.id, update });
  };
  const onTradeGrant = (plugin: PluginView, granted: boolean) => {
    const update = tradeGrantUpdate(plugin, granted, (q) => window.confirm(q));
    if (update) switchPlugin.mutate({ id: plugin.id, update });
  };
  const switching = switchPlugin.isPending ? switchPlugin.variables.id : null;

  const detail = (() => {
    if (plugins.error) return <div className="down">Couldn&apos;t load plugins: {(plugins.error as Error).message}</div>;
    if (!item) return <div className="dim">Loading plugins…</div>;
    switch (item.kind) {
      case "none":
        return (
          <p className="dim">
            No plugins are installed. Plugins are listed in eldorado.config.json and built into the app.
          </p>
        );
      case "unknown":
        return (
          <div role="alert">
            <h2 className="amber pb-2">No such plugin</h2>
            <p className="dim">
              Nothing called &ldquo;{item.id}&rdquo; is installed. Pick one from the list.
            </p>
          </div>
        );
      case "plugin": {
        const plugin = item.plugin;
        return (
          <PluginPane
            plugin={plugin}
            settingsDraft={pluginSettingsDraft[plugin.id] ?? {}}
            onSettingChange={(key, value) =>
              setPluginSettingsDraft((d) => ({ ...d, [plugin.id]: { ...d[plugin.id], [key]: value } }))
            }
            onSwitch={(on) => onSwitch(plugin, on)}
            onTradeGrant={(granted) => onTradeGrant(plugin, granted)}
            switching={switching === plugin.id}
            onCheck={() => check.mutate(plugin.id)}
            checking={check.isPending && check.variables === plugin.id}
            dirty={pluginDirty(plugin)}
            saving={savePluginSettings.isPending && savePluginSettings.variables?.id === plugin.id}
            saveSucceeded={savePluginSettings.isSuccess && savePluginSettings.variables?.id === plugin.id}
            saveError={savePluginSettings.variables?.id === plugin.id ? savePluginSettings.error : null}
            onSave={() =>
              savePluginSettings.mutate(
                { id: plugin.id, update: pluginUpdate(plugin) },
                { onSuccess: () => setPluginSettingsDraft((d) => ({ ...d, [plugin.id]: {} })) }
              )
            }
          />
        );
      }
      case "license-key":
        if (!licenseKey) return null;
        return (
          <LicenseKeyPane
            licenseKey={licenseKey}
            draft={licenseKeyDraft}
            onChange={setLicenseKeyDraft}
            dirty={licenseKeyDirty}
            saving={saveLicenseKey.isPending}
            saveSucceeded={saveLicenseKey.isSuccess}
            saveError={saveLicenseKey.error}
            onSave={() => saveLicenseKey.mutate(licenseKeyUpdate, { onSuccess: () => setLicenseKeyDraft(undefined) })}
          />
        );
      case "market-data":
        if (marketData.error) {
          return (
            <div className="down">Couldn&apos;t load the Market Data Sources: {(marketData.error as Error).message}</div>
          );
        }
        if (!marketData.data) return <div className="dim">Loading the Market Data Sources…</div>;
        if (marketData.data.kinds.length === 0) {
          return (
            <div>
              <h2 className="amber pb-2">Market Data Sources</h2>
              <p className="dim">No plugin serves market data, so the built-in sources answer every request.</p>
            </div>
          );
        }
        return (
          <SaveForm
            label="Market Data Sources"
            hint="The order applies from the next request."
            dirty={marketDataDirty}
            saving={saveMarketData.isPending}
            saveSucceeded={saveMarketData.isSuccess}
            saveError={saveMarketData.error}
            onSave={() => saveMarketData.mutate(marketDataUpdate, { onSuccess: () => setMarketDataDraft({}) })}
          >
            <MarketDataSourceOrder
              kinds={marketData.data.kinds}
              draft={marketDataDraft}
              onMove={(kind, id, delta) => setMarketDataDraft((d) => moveMarketDataSource(kind, d, id, delta))}
              onReset={(kind) => setMarketDataDraft((d) => resetMarketDataOrder(kind, d))}
            />
          </SaveForm>
        );
    }
  })();

  // Narrow screens show the list at /settings/plugins and the detail at an item's URL.
  const narrowShowsDetail = itemId !== undefined;
  return (
    <div className="flex flex-col h-screen text-[12px]">
      <header className="panel-title !cursor-default">
        <h1>PLUGINS</h1>
        <Link href="/" className="dim hover:text-[var(--amber)] normal-case tracking-normal font-normal" onClick={(e) => guardLeaving(e)}>
          ← Workspace
        </Link>
      </header>
      <div className="flex flex-1 overflow-hidden">
        <aside
          className={`${narrowShowsDetail ? "hidden" : "block"} w-full min-[720px]:block min-[720px]:w-64 shrink-0 overflow-auto border-r border-[var(--border)]`}
        >
          {plugins.error && !list && (
            <div className="down p-2">Couldn&apos;t load plugins: {(plugins.error as Error).message}</div>
          )}
          {!list && !plugins.error && <div className="dim p-2">Loading plugins…</div>}
          {list && (
            <PluginsList
              list={list}
              currentId={currentId}
              onSwitch={onSwitch}
              switching={switching}
              onNavigate={(e, id) => guardLeaving(e, id)}
            />
          )}
        </aside>
        <main
          className={`${narrowShowsDetail ? "block" : "hidden"} min-[720px]:block flex-1 overflow-auto p-3 max-w-[720px]`}
        >
          <Link
            href={pluginsPageHref()}
            className="min-[720px]:hidden block pb-3 dim hover:text-[var(--amber)]"
            onClick={(e) => guardLeaving(e, LIST_ITEM)}
          >
            ← Plugins
          </Link>
          {switchPlugin.error && (
            <div className="down pb-2">Couldn&apos;t change it: {(switchPlugin.error as Error).message}</div>
          )}
          {check.error && <div className="down pb-2">Couldn&apos;t check: {(check.error as Error).message}</div>}
          {detail}
        </main>
      </div>
    </div>
  );
}
