"use client";

import { useQuery } from "@tanstack/react-query";
import { aiAvailabilityQuery } from "./aiAvailability";
import { apiGet } from "./api";
import { apiTokensQueryKey, fetchApiTokens } from "./apiTokens";
import {
  MARKET_DATA_SOURCES_PATH,
  MARKET_DATA_SOURCES_QUERY_KEY,
  type MarketDataSourcesResponse,
} from "./marketDataSourceOrder";
import { fetchRegisteredPasskeys, PASSKEYS_QUERY_KEY } from "./passkeys";
import { PLUGIN_SETTINGS_QUERY_KEY, PLUGINS_PATH, pluginsNeedRefresh, type PluginsResponse } from "./pluginSettings";
import { PROVIDER_SIGN_IN_PATH, PROVIDER_SIGN_IN_QUERY_KEY, type ProviderSignInResponse } from "./providerSignIn";
import { settingsBoard, type SettingsBoardGroup, type SettingsBoardInput } from "./settingsBoard";
import { SETTINGS_QUERY_KEY, signsIn, type SettingsResponse } from "./settingsForm";
import { fetchUsers, usersQueryKey } from "./users";
import { useIsAdmin } from "./useWebSession";

export type SettingsBoardData = {
  admin: boolean | undefined;
  groups: SettingsBoardGroup[];
  /** Whether GET /api/settings, which most rows' values come from, is still loading. */
  loading: boolean;
  /** Whether any of the board's queries is still loading its first answer: until none is, a
   * row's value may change as each answers, which is no reason to flip it (#87). */
  settling: boolean;
  /** Whether the Plugins list has answered (or failed), which /settings/plugins waits for. */
  pluginsSettled: boolean;
  /** What couldn't be loaded, each as one line to show in place. */
  errors: string[];
};

const messageOf = (err: unknown) => (err instanceof Error ? err.message : String(err));

/**
 * The Settings board's rows (settingsBoard.ts), from the same queries the panels read, so a save
 * in a panel updates its row. The Plugins list refreshes every few seconds while a Plugin's
 * connection or status is still settling, as the Plugins page always has, so a lamp changes
 * when a connection check does. Server rows' sources (Users, Market Data Sources) are only asked
 * for when the User is an Admin. `activity` is what the panels say they are doing (#87): which
 * items save or check, and the LLM Provider's last Test connection.
 */
export function useSettingsBoard(
  activity: Pick<SettingsBoardInput, "saving" | "checking" | "llmCheck"> = {}
): SettingsBoardData {
  const admin = useIsAdmin();
  const settings = useQuery({
    queryKey: SETTINGS_QUERY_KEY,
    queryFn: () => apiGet<SettingsResponse>("/api/settings"),
    staleTime: 0,
  });
  const plugins = useQuery({
    queryKey: PLUGIN_SETTINGS_QUERY_KEY,
    queryFn: () => apiGet<PluginsResponse>(PLUGINS_PATH),
    staleTime: 0,
    refetchInterval: (query) => (query.state.data && pluginsNeedRefresh(query.state.data.plugins) ? 5000 : false),
  });
  const ai = useQuery(aiAvailabilityQuery);
  const provider = settings.data?.settings.find((s) => s.name === "LLM_PROVIDER");
  const providerSignIn = useQuery({
    queryKey: PROVIDER_SIGN_IN_QUERY_KEY,
    queryFn: () => apiGet<ProviderSignInResponse>(PROVIDER_SIGN_IN_PATH),
    staleTime: 0,
    enabled: !!provider && !provider.secret && !!provider.value && signsIn(provider.value),
  });
  const passkeys = useQuery({ queryKey: PASSKEYS_QUERY_KEY, queryFn: fetchRegisteredPasskeys });
  const apiTokens = useQuery({ queryKey: apiTokensQueryKey, queryFn: fetchApiTokens });
  const users = useQuery({ queryKey: usersQueryKey, queryFn: fetchUsers, enabled: admin === true });
  const marketData = useQuery({
    queryKey: MARKET_DATA_SOURCES_QUERY_KEY,
    queryFn: () => apiGet<MarketDataSourcesResponse>(MARKET_DATA_SOURCES_PATH),
    staleTime: 0,
    enabled: admin === true,
  });

  const groups = settingsBoard({
    admin,
    settings: settings.data?.settings,
    plugins: plugins.data?.plugins,
    ai: ai.data,
    providerSignIn: providerSignIn.data?.signIn,
    passkeys: passkeys.data,
    apiTokens: apiTokens.data,
    users: users.data,
    marketData: marketData.data?.kinds,
    ...activity,
  });

  const errors: string[] = [];
  if (settings.error) errors.push(`Couldn't load settings: ${messageOf(settings.error)}`);
  if (plugins.error) errors.push(`Couldn't load plugins: ${messageOf(plugins.error)}`);
  if (passkeys.data === null) errors.push("Couldn't load your passkeys.");
  if (apiTokens.error) errors.push(`Couldn't load your API Tokens: ${messageOf(apiTokens.error)}`);
  if (users.error) errors.push(`Couldn't load the Users: ${messageOf(users.error)}`);
  if (marketData.error) errors.push(`Couldn't load the Market Data Sources: ${messageOf(marketData.error)}`);

  return {
    admin,
    groups,
    loading: settings.isLoading,
    settling: [settings, plugins, ai, providerSignIn, passkeys, apiTokens, users, marketData].some((q) => q.isLoading),
    pluginsSettled: !plugins.isLoading,
    errors,
  };
}
