"use client";

import { APP_LABELS } from "@crimsoncowlabs/el-dorado-settings-catalogue/help";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { usePanelActivity, usePanelBusy } from "./panelActivity";
import PanelBody from "./PanelBody";
import PanelFoot from "./PanelFoot";
import { useUnsavedEdits } from "./unsavedEdits";
import { PluginSettingField } from "../plugins/PluginPane";
import SetupGuide from "../plugins/SetupGuide";
import { apiGet, apiPost, apiPut } from "../../lib/api";
import type { BrokerSummary, Portfolio } from "../../lib/linkedPortfolio";
import { pluginSettingRequiredTag, pluginSetupGuide, tradeGrantUpdate } from "../../lib/pluginsPage";
import {
  brokerPanelLookup,
  buildPersonalPluginUpdate,
  describePluginConnection,
  personalPluginSettings,
  pluginCheckPath,
  pluginsNeedRefresh,
  PLUGIN_SETTINGS_QUERY_KEY,
  PLUGINS_PATH,
  type PluginSettingEdit,
  type PluginsResponse,
  type PluginsUpdate,
  type PluginView,
} from "../../lib/pluginSettings";
import { draftAfterSave, panelStatus } from "../../lib/settingsItemPanel";

/** The status line's hint under a Broker's Save. */
export const BROKER_HINT = "Your own, seen by no other User. Changes apply to the next request.";

type ViewProps = {
  plugin: PluginView;
  /** The User's own Linked Portfolios at this Plugin's Broker. */
  linked?: Portfolio[];
  /** Unsaved edits of its per-user Settings, by key. */
  settingsDraft: Record<string, PluginSettingEdit>;
  onSettingChange: (key: string, value: PluginSettingEdit) => void;
  /** Gives (after a confirmation) or revokes the User's Trade Grant at once. */
  onTradeGrant: (granted: boolean) => void;
  granting?: boolean;
  grantError?: Error | null;
  /** Runs its connection check with the User's own Settings. */
  onCheck: () => void;
  checking?: boolean;
  checkError?: Error | null;
  dirty: boolean;
  saving: boolean;
  /** Saved, with no edit since. */
  saved: boolean;
  saveError: Error | null;
  onSave: () => void;
  onDiscard: () => void;
};

/**
 * A Broker Plugin's panel as the signed-in User has it (ADR-0021, #65, #85): its setup steps,
 * their own connection, their own per-user Settings (a Broker's credentials), the accounts they
 * have linked at its Broker, and their own Trade Grant for a Plugin that trades. Its Settings
 * save with the panel's one amber Save; Check (its connection, with what's saved) and Discard
 * are steel buttons beside it. The Trade Grant applies at once. A Plugin with no per-user
 * Settings has no Save.
 */
export function BrokerPluginPanelView({
  plugin,
  linked = [],
  settingsDraft,
  onSettingChange,
  onTradeGrant,
  granting = false,
  grantError = null,
  onCheck,
  checking = false,
  checkError = null,
  dirty,
  saving,
  saved,
  saveError,
  onSave,
  onDiscard,
}: ViewProps) {
  const guide = pluginSetupGuide(plugin);
  const settings = personalPluginSettings(plugin);
  const body = (
    <PanelBody data-broker-plugin={plugin.id}>
      {guide && <SetupGuide key={plugin.id} pluginId={plugin.id} guide={guide} />}
      {plugin.connection && (
        <div className="settings-broker-connection">
          <p className="settings-field-note">
            Connection:{" "}
            <span data-connection={plugin.connection.state}>{describePluginConnection(plugin.connection)}</span>
          </p>
          {plugin.connection.state !== "not-checked" && (
            <p className="settings-field-note" title={`Checked ${new Date(plugin.connection.checkedAt).toLocaleString()}`}>
              {plugin.connection.message}
            </p>
          )}
        </div>
      )}
      {checkError && (
        <p className="so-error" role="alert">
          Couldn&apos;t check: {checkError.message}
        </p>
      )}
      {settings.map((setting) => (
        <PluginSettingField
          key={setting.key}
          look="board"
          pluginId={plugin.id}
          setting={setting}
          requiredTag={pluginSettingRequiredTag(plugin, setting)}
          edit={settingsDraft[setting.key]}
          onChange={(value) => onSettingChange(setting.key, value)}
        />
      ))}
      {linked.length > 0 && (
        <div className="settings-field" data-linked-accounts>
          <span className="so-field">Your linked accounts</span>
          <ul className="settings-list">
            {linked.map((p) => (
              <li key={p.id}>
                {p.name}
                {p.link && (
                  <span className="settings-field-note">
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
        <div className="settings-field">
          <label htmlFor={`plugin-${plugin.id}-trade-grant`} className="so-field settings-field-check">
            <input
              id={`plugin-${plugin.id}-trade-grant`}
              type="checkbox"
              checked={plugin.tradeGrant}
              disabled={granting}
              onChange={(e) => onTradeGrant(e.target.checked)}
            />
            {APP_LABELS.TRADE_GRANT}
          </label>
          <span className="settings-field-note">
            This plugin trades. With your Trade Grant it can place, replace and cancel orders in your Linked Portfolios,
            through the same checks as your own orders; each is in your Audit Log under its id. Your Trading Switch still
            stops every order. It applies at once.
          </span>
          {grantError && (
            <p className="so-error" role="alert">
              Couldn&apos;t change it: {grantError.message}
            </p>
          )}
        </div>
      )}
    </PanelBody>
  );
  if (settings.length === 0) return body;
  return (
    <form
      className="settings-panel-form"
      onSubmit={(e) => {
        e.preventDefault();
        if (dirty && !saving) onSave();
      }}
    >
      {body}
      <PanelFoot
        status={panelStatus({ saveError, saved: saved && !dirty, test: null, hint: BROKER_HINT })}
        dirty={dirty}
        saving={saving}
        onDiscard={onDiscard}
        actions={
          plugin.connection && (
            <button type="button" className="so-btn" disabled={checking} onClick={onCheck}>
              {checking ? "Checking…" : APP_LABELS.CHECK}
            </button>
          )
        }
      />
    </form>
  );
}

/**
 * The panel of the Broker Plugin `pluginId` (`/settings/brokers/<id>`, ADR-0021, #65, #85), as
 * BrokerPluginPanelView draws it. It reads and saves through GET/PUT /api/settings/plugins,
 * which sends each User only their own per-user Settings; its Save sends only this Plugin's
 * changes. It reports its unsaved edits to SettingsShell, which asks before they're left behind,
 * and what it is doing, which its row shows (#87).
 */
export default function BrokerPluginPanel({ pluginId }: { pluginId: string }) {
  const queryClient = useQueryClient();
  const activity = usePanelActivity();
  const [draft, setDraft] = useState<Record<string, PluginSettingEdit>>({});
  const plugins = useQuery({
    queryKey: PLUGIN_SETTINGS_QUERY_KEY,
    queryFn: () => apiGet<PluginsResponse>(PLUGINS_PATH),
    staleTime: 0,
    // A Broker may report its connection by itself (#33), so its panel keeps fresh.
    refetchInterval: (query) => (query.state.data && pluginsNeedRefresh(query.state.data.plugins) ? 5000 : false),
  });
  const put = (update: PluginsUpdate) =>
    apiPut<PluginsResponse>(PLUGINS_PATH, update).then((list) => queryClient.setQueryData(PLUGIN_SETTINGS_QUERY_KEY, list));
  const save = useMutation({ mutationFn: put, onSuccess: activity.saved, onError: activity.saveFailed });
  const grant = useMutation({ mutationFn: put, onSuccess: activity.saved, onError: activity.saveFailed });
  const check = useMutation({
    mutationFn: () => apiPost<PluginsResponse>(pluginCheckPath(pluginId), {}),
    onSuccess: (list) => queryClient.setQueryData(PLUGIN_SETTINGS_QUERY_KEY, list),
  });
  // The User's own Portfolios, for the accounts this Broker has linked; a link is made on the Accounts page.
  const { data: portfolios = [] } = useQuery({ queryKey: ["portfolios"], queryFn: () => apiGet<Portfolio[]>("/api/portfolios") });
  // Every registered Broker, switched on or off: whether this id names one at all (#93).
  const brokers = useQuery({ queryKey: ["brokers"], queryFn: () => apiGet<BrokerSummary[]>("/api/brokers") });

  const found = plugins.data && brokers.data ? brokerPanelLookup(plugins.data.plugins, brokers.data, pluginId) : undefined;
  const plugin = found?.state === "on" ? found.plugin : undefined;
  const update = plugin ? buildPersonalPluginUpdate(plugin, draft) : {};
  const dirty = Object.keys(update).length > 0;
  useUnsavedEdits(dirty);
  usePanelBusy(save.isPending || grant.isPending, check.isPending);

  const loadError = plugins.error ?? brokers.error;
  if (loadError) {
    return (
      <PanelBody>
        <p className="so-error" role="alert">
          Couldn&apos;t load your Brokers: {(loadError as Error).message}
        </p>
      </PanelBody>
    );
  }
  if (!found) return <PanelBody><p className="so-note">Loading…</p></PanelBody>;
  if (found.state === "off") {
    return (
      <PanelBody>
        <p className="so-note">This Broker isn&apos;t switched on. An Admin switches Brokers on in Plugins.</p>
      </PanelBody>
    );
  }
  if (!plugin) {
    return (
      <PanelBody>
        <p className="so-note">Nothing called &ldquo;{pluginId}&rdquo; has a panel here. Pick one from the board.</p>
      </PanelBody>
    );
  }
  return (
    <BrokerPluginPanelView
      plugin={plugin}
      linked={portfolios.filter((p) => p.link?.brokerId === plugin.id)}
      settingsDraft={draft}
      onSettingChange={(key, value) => {
        // The next edit ends the save's confirmation (and a failed save's error), but never a save under way.
        if (!save.isPending) save.reset();
        setDraft((d) => ({ ...d, [key]: value }));
      }}
      onTradeGrant={(granted) => {
        const grantUpdate = tradeGrantUpdate(plugin, granted, (q) => window.confirm(q));
        if (grantUpdate) grant.mutate(grantUpdate);
      }}
      granting={grant.isPending}
      grantError={grant.error}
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
