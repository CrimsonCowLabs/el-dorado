"use client";

import SettingField from "./SettingField";
import {
  describePluginConnection,
  describePluginSource,
  describePluginStatus,
  isPluginOnInForm,
  isTradeGrantedInForm,
  pluginSettingAsSettingView,
  pluginSettingFieldMeta,
  type PluginSettingEdit,
  type PluginSettingsDraft,
  type PluginSettingView,
  type PluginsDraft,
  type PluginView,
  type TradeGrantsDraft,
} from "../../lib/pluginSettings";
import type { SettingView } from "../../lib/settingsForm";

type Props = {
  plugins: PluginView[];
  draft: PluginsDraft;
  onToggle: (id: string, on: boolean) => void;
  /** Unsaved edits of the Plugins' own Settings (#177). */
  settingsDraft: PluginSettingsDraft;
  onSettingChange: (id: string, key: string, value: PluginSettingEdit) => void;
  /** The License Key (#179), from GET /api/settings; undefined while that hasn't loaded. */
  licenseKey?: SettingView;
  /** Its unsaved edit, kept in the core Settings draft and saved with PUT /api/settings. */
  licenseKeyDraft?: string | null;
  onLicenseKeyChange: (value: string | null | undefined) => void;
  /** Asks a paid Plugin's hosted API for its status again (#180), and runs a Plugin's connection check (#204). */
  onCheck?: (id: string) => void;
  /** The id of the Plugin whose Check is under way, if any. */
  checking?: string | null;
  /** Unsaved Trade Grant choices (#203), by Plugin id. */
  tradeGrantsDraft?: TradeGrantsDraft;
  onTradeGrantChange?: (id: string, granted: boolean) => void;
};

/**
 * Settings › Plugins (ADR-0010, "Plugins: compiled in, switched on or off at runtime", #176):
 * every installed Plugin, each under its own heading with an on/off switch, and below it the
 * Settings the Plugin declared (Plugin API 1.1.0, #177). This screen draws those fields itself
 * from their declared type; a Plugin can't supply its own settings UI. It shares the modal's
 * one Save. The server applies a change to its next request; the workspace (the add-widget
 * menu and widget placeholders) picks up switching on or off on the next page load.
 *
 * Above the list is the License Key (ADR-0010, #179): one write-only key for the whole
 * account, never one per Plugin; the hosted API decides what it unlocks. With no Plugins
 * installed it has nothing to unlock, so it's left out, unless one is already set and might
 * want clearing.
 *
 * A paid Plugin that declared a `statusPath` (Plugin API 1.1.0, #180) shows its status as its
 * hosted API last answered, and a Check button that asks again. The core decides nothing here.
 *
 * A Plugin that registered a connection check (Plugin API 1.2.0, #204) shows its last answer,
 * in the check's own words, and a Check button that runs it again, switched on or not.
 *
 * A Plugin that declared it trades (Plugin API 1.2.0, ADR-0011, #203) shows a Trade Grant switch,
 * off until the user turns it on and separate from the Plugin's own switch. With it, the Plugin
 * can place, replace and cancel orders through the core; the Trading Switch still overrides it.
 */
export default function PluginSettings({
  plugins,
  draft,
  onToggle,
  settingsDraft,
  onSettingChange,
  licenseKey,
  licenseKeyDraft,
  onLicenseKeyChange,
  onCheck,
  checking = null,
  tradeGrantsDraft = {},
  onTradeGrantChange,
}: Props) {
  // `.secret` is always true for the License Key; checking it narrows the view to one with `set`.
  const showLicenseKey = licenseKey && licenseKey.secret && (plugins.length > 0 || licenseKey.set);
  return (
    <section className="mt-4" aria-labelledby="settings-plugins-title">
      <div id="settings-plugins-title" className="panel-title">
        Plugins
      </div>
      {showLicenseKey && (
        <div className="pt-3">
          <SettingField setting={licenseKey} draft={licenseKeyDraft} onChange={onLicenseKeyChange} />
        </div>
      )}
      {plugins.length === 0 ? (
        <p className="dim pt-3">
          No plugins are installed. Plugins are listed in openterminal.config.json and built into the app.
        </p>
      ) : (
        <div className="flex flex-col gap-3 pt-3">
          {plugins.map((plugin) => {
            const id = `plugin-${plugin.id}-enabled`;
            return (
              <div key={plugin.id} data-plugin={plugin.id} className="flex flex-col gap-1">
                <div className="flex items-center justify-between gap-2">
                  <h3 id={`plugin-${plugin.id}-heading`} className="amber">
                    {plugin.name}
                  </h3>
                  <label htmlFor={id} className="flex items-center gap-1">
                    <input
                      id={id}
                      type="checkbox"
                      checked={isPluginOnInForm(plugin, draft)}
                      disabled={!plugin.editable}
                      onChange={(e) => onToggle(plugin.id, e.target.checked)}
                    />
                    On
                  </label>
                </div>
                <div className="dim text-[10px]">{describePluginSource(plugin)}</div>
                {plugin.tradeGrant !== undefined && (
                  <div className="flex flex-col gap-1">
                    <label htmlFor={`plugin-${plugin.id}-trade-grant`} className="flex items-center gap-1">
                      <input
                        id={`plugin-${plugin.id}-trade-grant`}
                        type="checkbox"
                        checked={isTradeGrantedInForm(plugin, tradeGrantsDraft)}
                        onChange={(e) => onTradeGrantChange?.(plugin.id, e.target.checked)}
                      />
                      Trade Grant
                    </label>
                    <span className="dim">
                      This plugin trades. With a Trade Grant it can place, replace and cancel orders in your Linked
                      Portfolios, through the same checks as your own orders; each is in the Audit Log under its id.
                      The Trading Switch still stops every order.
                    </span>
                  </div>
                )}
                {plugin.status && (
                  <div className="flex items-center justify-between gap-2">
                    <span>
                      <span className="dim">Status: </span>
                      {describePluginStatus(plugin.status)}
                    </span>
                    <button
                      type="button"
                      className="term-btn"
                      disabled={checking === plugin.id}
                      onClick={() => onCheck?.(plugin.id)}
                    >
                      {checking === plugin.id ? "Checking…" : "Check"}
                    </button>
                  </div>
                )}
                {plugin.connection && (
                  <div className="flex flex-col gap-1">
                    <div className="flex items-center justify-between gap-2">
                      <span>
                        <span className="dim">Connection: </span>
                        <span className={plugin.connection.state === "failed" ? "down" : undefined}>
                          {describePluginConnection(plugin.connection)}
                        </span>
                      </span>
                      {!plugin.status && (
                        <button
                          type="button"
                          className="term-btn"
                          disabled={checking === plugin.id}
                          onClick={() => onCheck?.(plugin.id)}
                        >
                          {checking === plugin.id ? "Checking…" : "Check"}
                        </button>
                      )}
                    </div>
                    {plugin.connection.state !== "not-checked" && (
                      <span className="dim" title={`Checked ${new Date(plugin.connection.checkedAt).toLocaleString()}`}>
                        {plugin.connection.message}
                      </span>
                    )}
                  </div>
                )}
                {plugin.settings.length > 0 && (
                  <div className="flex flex-col gap-3 pl-3 pt-1" aria-labelledby={`plugin-${plugin.id}-heading`} role="group">
                    {plugin.settings.map((setting) => (
                      <PluginSettingField
                        key={setting.key}
                        pluginId={plugin.id}
                        setting={setting}
                        edit={settingsDraft[plugin.id]?.[setting.key]}
                        onChange={(value) => onSettingChange(plugin.id, setting.key, value)}
                      />
                    ))}
                  </div>
                )}
              </div>
            );
          })}
          <p className="dim">
            Switching a plugin applies to its routes and AI tools at once, and to its widgets the next time the page
            loads. A plugin&apos;s settings apply from its next request.
          </p>
        </div>
      )}
    </section>
  );
}

type FieldProps = {
  pluginId: string;
  setting: PluginSettingView;
  edit: PluginSettingEdit;
  onChange: (value: PluginSettingEdit) => void;
};

/** One declared Plugin Setting: a checkbox for a boolean, else the same field as a core Setting. */
function PluginSettingField({ pluginId, setting, edit, onChange }: FieldProps) {
  const view = pluginSettingAsSettingView(pluginId, setting);
  const meta = pluginSettingFieldMeta(setting);
  if (setting.type !== "boolean") {
    return (
      <SettingField
        setting={view}
        meta={meta}
        draft={typeof edit === "boolean" ? undefined : edit}
        onChange={onChange}
      />
    );
  }
  const id = `setting-${view.name}`;
  return (
    <div className="flex flex-col gap-1">
      <div className="flex justify-between">
        <label htmlFor={id} className="amber flex items-center gap-1">
          <input
            id={id}
            type="checkbox"
            checked={typeof edit === "boolean" ? edit : setting.value}
            disabled={!setting.editable}
            onChange={(e) => onChange(e.target.checked)}
          />
          {meta.label}
        </label>
        <span className="dim">{describePluginSource(setting)}</span>
      </div>
      {meta.hint && <span className="dim">{meta.hint}</span>}
    </div>
  );
}
