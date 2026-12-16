"use client";

import { useQueries, useQuery, useQueryClient } from "@tanstack/react-query";
import { aiAvailabilityQuery } from "./aiAvailability";
import { apiGet, apiPost } from "./api";
import { apiTokensQueryKey, fetchApiTokens } from "./apiTokens";
import {
  MARKET_DATA_SOURCES_PATH,
  MARKET_DATA_SOURCES_QUERY_KEY,
  type MarketDataSourcesResponse,
} from "./marketDataSourceOrder";
import { fetchRegisteredPasskeys, PASSKEYS_QUERY_KEY } from "./passkeys";
import { LLM_CHECKS_PATH, LLM_CHECKS_QUERY_KEY, type LlmOnLoadChecks } from "./llmChecks";
import {
  brokerNeedsOnLoadCheck,
  brokersPagePlugins,
  PLUGIN_SETTINGS_QUERY_KEY,
  pluginCheckOnLoadPath,
  PLUGINS_PATH,
  pluginsNeedRefresh,
  type PluginsResponse,
} from "./pluginSettings";
import { PROVIDER_SIGN_IN_PATH, PROVIDER_SIGN_IN_QUERY_KEY, type ProviderSignInResponse } from "./providerSignIn";
import {
  BROKER_PREFIX,
  settingsBoard,
  type SettingsBoardGroup,
  type SettingsBoardInput,
  type SettingsBoardSource,
  type SettingsItemId,
} from "./settingsBoard";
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
 *
 * As it loads, the board checks what it can for free (#88): the LLM Provider and the Fallback
 * Provider (GET /api/settings/llm-checks, which answers from a check in the last 5 minutes), and
 * each Broker whose last answer is not checked yet or over 5 minutes old, with the User's own
 * credentials. Each row shows the `checking` lamp until its answer comes back.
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
  const llmChecks = useQuery({
    queryKey: LLM_CHECKS_QUERY_KEY,
    queryFn: () => apiGet<LlmOnLoadChecks>(LLM_CHECKS_PATH),
    // The server keeps each answer for 5 minutes; asking again sooner only repeats it.
    staleTime: 60_000,
    retry: false,
  });
  // Each Broker due a check, once per Broker while the page is open: its answer lands in the
  // Plugins list, which no longer shows it due.
  const queryClient = useQueryClient();
  const now = Date.now();
  const dueBrokers = brokersPagePlugins(plugins.data?.plugins ?? []).filter((p) => brokerNeedsOnLoadCheck(p, now));
  const brokerChecks = useQueries({
    queries: dueBrokers.map((p) => ({
      queryKey: ["broker-check-on-load", p.id],
      queryFn: async () => {
        const list = await apiPost<PluginsResponse>(pluginCheckOnLoadPath(p.id), {});
        queryClient.setQueryData(PLUGIN_SETTINGS_QUERY_KEY, list);
        return true;
      },
      // Kept while the page is open, so a Broker is checked once per visit, not again as it ages.
      staleTime: Infinity,
      gcTime: Infinity,
      retry: false,
    })),
  });
  const brokersChecking: SettingsItemId[] = dueBrokers.filter((_, i) => brokerChecks[i]?.isFetching).map((p) => `${BROKER_PREFIX}${p.id}`);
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

  // Each answer whose last load failed: the rows it feeds say "couldn't load" (#91).
  const sources: Array<[SettingsBoardSource, { error: unknown }]> = [
    ["settings", settings],
    ["plugins", plugins],
    ["ai", ai],
    ["providerSignIn", providerSignIn],
    ["apiTokens", apiTokens],
    ["users", users],
    ["marketData", marketData],
  ];
  const failed = sources.filter(([, q]) => q.error).map(([source]) => source);

  const groups = settingsBoard({
    admin,
    failed,
    settings: settings.data?.settings,
    plugins: plugins.data?.plugins,
    ai: ai.data,
    providerSignIn: providerSignIn.data?.signIn,
    passkeys: passkeys.data,
    apiTokens: apiTokens.data,
    users: users.data,
    marketData: marketData.data?.kinds,
    llmOnLoad: llmChecks.data,
    llmOnLoadChecking: llmChecks.isLoading,
    ...activity,
    checking: [...(activity.checking ?? []), ...brokersChecking],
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
