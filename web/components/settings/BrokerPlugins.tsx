"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { CheckButton, PluginSettingField } from "../plugins/PluginPane";
import SetupGuide from "../plugins/SetupGuide";
import { apiGet, apiPost, apiPut } from "../../lib/api";
import type { Portfolio } from "../../lib/linkedPortfolio";
import { pluginSettingRequiredTag, pluginSetupGuide, tradeGrantUpdate } from "../../lib/pluginsPage";
import {
  brokersPagePlugins,
  buildPersonalPluginUpdate,
  describePluginConnection,
  personalPluginSettings,
  pluginCheckPath,
  pluginsNeedRefresh,
  PLUGIN_SETTINGS_QUERY_KEY,
  PLUGINS_PATH,
  type PluginSettingEdit,
  type PluginSettingsDraft,
  type PluginsResponse,
  type PluginsUpdate,
  type PluginView,
} from "../../lib/pluginSettings";

type CardProps = {
  plugin: PluginView;
  /** The User's own Linked Portfolios at this Plugin's Broker. */
  linked?: Portfolio[];
  /** Unsaved edits of its per-user Settings, by key. */
  settingsDraft: Record<string, PluginSettingEdit>;
  onSettingChange: (key: string, value: PluginSettingEdit) => void;
  /** Gives (after a confirmation) or revokes the User's Trade Grant at once. */
  onTradeGrant: (granted: boolean) => void;
  granting?: boolean;
  /** Runs its connection check with the User's own Settings. */
  onCheck: () => void;
  checking?: boolean;
  dirty: boolean;
  saving: boolean;
  saveSucceeded: boolean;
  saveError: Error | null;
  onSave: () => void;
};

/**
 * One Plugin in Settings › Brokers (ADR-0021, #65), as the signed-in User has it: its setup
 * steps, their own connection and Check, their own per-user Settings (a Broker's credentials) with
 * a Save, the accounts they have linked at its Broker, and their own Trade Grant for a Plugin
 * that trades. Its fields aren't a form of their own, since the section's Trading Switch is one;
 * Save is a button.
 */
export function BrokerPluginCard({
  plugin,
  linked = [],
  settingsDraft,
  onSettingChange,
  onTradeGrant,
  granting = false,
  onCheck,
  checking = false,
  dirty,
  saving,
  saveSucceeded,
  saveError,
  onSave,
}: CardProps) {
  const headingId = `broker-plugin-${plugin.id}-heading`;
  const guide = pluginSetupGuide(plugin);
  const settings = personalPluginSettings(plugin);
  return (
    <section data-broker-plugin={plugin.id} aria-labelledby={headingId} className="flex flex-col gap-3 pt-3 border-t border-[var(--border)]">
      <h4 id={headingId} className="amber text-[13px]">
        {plugin.name}
      </h4>
      {guide && <SetupGuide key={plugin.id} pluginId={plugin.id} guide={guide} />}
      {plugin.connection && (
        <div className="flex flex-col gap-1">
          <div className="flex items-center justify-between gap-2">
            <span>
              <span className="dim">Connection: </span>
              <span className={plugin.connection.state === "failed" ? "down" : undefined}>
                {describePluginConnection(plugin.connection)}
              </span>
            </span>
            {settings.length > 0 && <CheckButton checking={checking} onClick={onCheck} />}
          </div>
          {plugin.connection.state !== "not-checked" && (
            <span className="dim" title={`Checked ${new Date(plugin.connection.checkedAt).toLocaleString()}`}>
              {plugin.connection.message}
            </span>
          )}
        </div>
      )}
      {settings.length > 0 && (
        <div className="flex flex-col gap-3" role="group" aria-labelledby={headingId}>
          {settings.map((setting) => (
            <PluginSettingField
              key={setting.key}
              pluginId={plugin.id}
              setting={setting}
              requiredTag={pluginSettingRequiredTag(plugin, setting)}
              edit={settingsDraft[setting.key]}
              onChange={(value) => onSettingChange(setting.key, value)}
            />
          ))}
          <div className="flex items-center gap-2">
            <span className="flex-1 dim">
              {saveError ? (
                <span className="down">{saveError.message}</span>
              ) : saveSucceeded && !dirty ? (
                <span className="up" role="status">
                  ✓ Saved
                </span>
              ) : (
                "Your own, seen by no other User. Changes apply to the next request."
              )}
            </span>
            <button type="button" className="term-btn amber" disabled={!dirty || saving} onClick={onSave}>
              {saving ? "Saving…" : `Save ${plugin.name}`}
            </button>
          </div>
        </div>
      )}
      {linked.length > 0 && (
        <div className="flex flex-col gap-1" data-linked-accounts>
          <span className="dim">Your linked accounts:</span>
          <ul className="flex flex-col gap-1">
            {linked.map((p) => (
              <li key={p.id}>
                {p.name}
                {p.link && (
                  <span className="dim">
                    {" "}
                    · {p.link.accountName} ({p.link.environment})
                  </span>
                )}
              </li>
            ))}
          </ul>
        </div>
      )}
      {plugin.tradeGrant !== undefined && (
        <div className="flex flex-col gap-1">
          <label htmlFor={`plugin-${plugin.id}-trade-grant`} className="flex items-center gap-1">
            <input
              id={`plugin-${plugin.id}-trade-grant`}
              type="checkbox"
              checked={plugin.tradeGrant}
              disabled={granting}
              onChange={(e) => onTradeGrant(e.target.checked)}
            />
            Trade Grant
          </label>
          <span className="dim">
            This plugin trades. With your Trade Grant it can place, replace and cancel orders in your Linked Portfolios,
            through the same checks as your own orders; each is in your Audit Log under its id. Your Trading Switch still
            stops every order.
          </span>
        </div>
      )}
    </section>
  );
}

/**
 * Settings › Brokers' Plugins (ADR-0021, #65): each switched-on Plugin with per-user Settings or a
 * Trade Grant, as the signed-in User has it (see BrokerPluginCard). It reads and saves through
 * GET/PUT /api/settings/plugins, which sends each User only their own per-user Settings, and
 * reports whether any card has unsaved edits, for the section to ask before leaving.
 */
export default function BrokerPlugins({ onUnsavedChange }: { onUnsavedChange?: (unsaved: boolean) => void }) {
  const queryClient = useQueryClient();
  const [draft, setDraft] = useState<PluginSettingsDraft>({});
  const plugins = useQuery({
    queryKey: PLUGIN_SETTINGS_QUERY_KEY,
    queryFn: () => apiGet<PluginsResponse>(PLUGINS_PATH),
    staleTime: 0,
    // A Broker may report its connection by itself (#33), so its card keeps fresh.
    refetchInterval: (query) => (query.state.data && pluginsNeedRefresh(query.state.data.plugins) ? 5000 : false),
  });
  const put = (update: PluginsUpdate) =>
    apiPut<PluginsResponse>(PLUGINS_PATH, update).then((list) => queryClient.setQueryData(PLUGIN_SETTINGS_QUERY_KEY, list));
  const save = useMutation({ mutationFn: ({ update }: { id: string; update: PluginsUpdate }) => put(update) });
  const grant = useMutation({ mutationFn: ({ update }: { id: string; update: PluginsUpdate }) => put(update) });
  const check = useMutation({
    mutationFn: (id: string) => apiPost<PluginsResponse>(pluginCheckPath(id), {}),
    onSuccess: (list) => queryClient.setQueryData(PLUGIN_SETTINGS_QUERY_KEY, list),
  });
  // The User's own Portfolios, for the accounts each Broker has linked; a link is made on the Accounts page.
  const { data: portfolios = [] } = useQuery({ queryKey: ["portfolios"], queryFn: () => apiGet<Portfolio[]>("/api/portfolios") });

  const listed = plugins.data ? brokersPagePlugins(plugins.data.plugins) : [];
  const updateOf = (plugin: PluginView) => buildPersonalPluginUpdate(plugin, draft[plugin.id] ?? {});
  const dirty = (plugin: PluginView) => Object.keys(updateOf(plugin)).length > 0;
  const anyDirty = listed.some(dirty);
  useEffect(() => onUnsavedChange?.(anyDirty), [anyDirty, onUnsavedChange]);

  if (plugins.error) return <div className="down">Couldn&apos;t load your Brokers: {(plugins.error as Error).message}</div>;
  if (!plugins.data) return null;
  if (listed.length === 0) {
    return <p className="dim">No Broker is switched on. An Admin switches Brokers on in Plugins.</p>;
  }
  return (
    <div className="flex flex-col gap-3">
      {grant.error && <div className="down">Couldn&apos;t change it: {(grant.error as Error).message}</div>}
      {check.error && <div className="down">Couldn&apos;t check: {(check.error as Error).message}</div>}
      {listed.map((plugin) => (
        <BrokerPluginCard
          key={plugin.id}
          plugin={plugin}
          linked={portfolios.filter((p) => p.link?.brokerId === plugin.id)}
          settingsDraft={draft[plugin.id] ?? {}}

          onSettingChange={(key, value) => setDraft((d) => ({ ...d, [plugin.id]: { ...d[plugin.id], [key]: value } }))}
          onTradeGrant={(granted) => {
            const update = tradeGrantUpdate(plugin, granted, (q) => window.confirm(q));
            if (update) grant.mutate({ id: plugin.id, update });
          }}
          granting={grant.isPending && grant.variables?.id === plugin.id}
          onCheck={() => check.mutate(plugin.id)}
          checking={check.isPending && check.variables === plugin.id}
          dirty={dirty(plugin)}
          saving={save.isPending && save.variables?.id === plugin.id}
          saveSucceeded={save.isSuccess && save.variables?.id === plugin.id}
          saveError={save.variables?.id === plugin.id ? save.error : null}
          onSave={() =>
            save.mutate(
              { id: plugin.id, update: updateOf(plugin) },
              { onSuccess: () => setDraft((d) => ({ ...d, [plugin.id]: {} })) }
            )
          }
        />
      ))}
    </div>
  );
}
