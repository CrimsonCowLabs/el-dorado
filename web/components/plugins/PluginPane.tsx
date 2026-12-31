"use client";

import { APP_LABELS } from "@crimsoncowlabs/el-dorado-settings-catalogue/help";
import Link from "next/link";
import SetupGuide from "./SetupGuide";
import FieldHelp from "../settings/FieldHelp";
import PanelBody from "../settings/PanelBody";
import PanelFoot from "../settings/PanelFoot";
import SettingField, { FIELD_LOOKS, type FieldLook } from "../settings/SettingField";
import { hasFieldHelp, helpPopoverId } from "../../lib/helpPopover";
import {
  describePluginStatusDot,
  pluginSettingRequiredTag,
  pluginSetupGuide,
  pluginStatusDot,
  type PluginSettingRequiredTag,
  type PluginStatusDot,
} from "../../lib/pluginsPage";
import {
  describePluginConnection,
  describePluginSource,
  describePluginStatus,
  personalPluginSettings,
  pluginSettingAsSettingView,
  pluginSettingFieldMeta,
  serverPluginSettings,
  type PluginSettingEdit,
  type PluginSettingView,
  type PluginView,
} from "../../lib/pluginSettings";
import { pluginBoardName, settingsItemHref, type SettingsLamp } from "../../lib/settingsBoard";
import { PANEL_HINT, panelStatus } from "../../lib/settingsItemPanel";

type Props = {
  plugin: PluginView;
  /** Unsaved edits of this Plugin's own Settings (eodgooch/OpenTerminal#177), by key. */
  settingsDraft: Record<string, PluginSettingEdit>;
  onSettingChange: (key: string, value: PluginSettingEdit) => void;
  /** The unsaved choice of its On switch (#90), or undefined for what's saved. */
  switchDraft?: boolean;
  /** Drafts the Plugin switched on or off, saved with the panel's Save (#90). */
  onSwitch: (on: boolean) => void;
  /** Asks a paid Plugin's hosted API for its status again (eodgooch/OpenTerminal#180), and runs its connection check (eodgooch/OpenTerminal#204). */
  onCheck: () => void;
  checking?: boolean;
  checkError?: Error | null;
  /** Its Save, of its switch and its server Settings together (#90). */
  dirty: boolean;
  saving: boolean;
  /** Saved, with no edit since. */
  saved: boolean;
  saveError: Error | null;
  onSave: () => void;
  onDiscard: () => void;
};

/** A Plugin's state as a lamp (DESIGN.md's Two Lamps rule), as its board row shows it. */
const STATE_LAMPS: Record<PluginStatusDot, SettingsLamp> = {
  off: "unlit",
  "needs-setup": "unlit",
  "not-checked": "lit",
  connected: "lit",
  failed: "failing",
  "nothing-to-check": "lit",
};

/** A paid Plugin's hosted-API answers that are a refusal or a failure: shown in red. */
const failedStatus = (status: NonNullable<PluginView["status"]>) => status !== "active" && status !== "not-checked";

/**
 * One Plugin's panel, an Admin's (`/settings/plugins/<id>`; formerly the Plugins page,
 * eodgooch/OpenTerminal#252, ADR-0010), in the board look since #86. At its top, the Plugin's
 * on/off switch, a drafted field saved with the panel's Save (#90), its state as its row's lamp
 * shows it (what's saved), and its package
 * `homepage`, when an `https:` URL, as a **Docs ↗** link (#41).
 *
 * A Plugin that declared setup steps (Plugin API 2.4.0, #42) has its setup guide right under
 * that, switched on or off; then its package `description`, when it has one (eodgooch/OpenTerminal#253).
 *
 * A Trade Grant is each User's own, so it is given in the Plugin's Broker row, not here (#65); so
 * are a Plugin's per-user Settings, such as a Broker's credentials, which each User saves for
 * themselves there. This panel says so for a Plugin that has some, and draws only its server
 * Settings, which only an Admin changes.
 *
 * A paid Plugin that declared a `statusPath` (Plugin API 1.1.0, eodgooch/OpenTerminal#180) shows its status as its
 * hosted API last answered, and a Plugin that registered a connection check (Plugin API 1.2.0,
 * eodgooch/OpenTerminal#204) shows its last answer in the check's own words; Check, a steel
 * button, asks again, switched on or not. For a Plugin with per-user Settings, that is the
 * Admin's own connection, with their own.
 *
 * Below are the Settings the Plugin declared (Plugin API 1.1.0, eodgooch/OpenTerminal#177), drawn from their declared
 * type (a Plugin can't supply its own settings UI), each one's `description` behind an ⓘ beside
 * it (eodgooch/OpenTerminal#253). The panel's one amber Save (#85) saves them and the switch
 * together, all or nothing (#90); a panel with neither a switch to change nor a Setting has none.
 */
export default function PluginPane({
  plugin,
  settingsDraft,
  onSettingChange,
  switchDraft,
  onSwitch,
  onCheck,
  checking = false,
  checkError = null,
  dirty,
  saving,
  saved,
  saveError,
  onSave,
  onDiscard,
}: Props) {
  const guide = pluginSetupGuide(plugin);
  const serverSettings = serverPluginSettings(plugin);
  const personal = personalPluginSettings(plugin).length > 0;
  const dot = pluginStatusDot(plugin);
  const checkable = plugin.status !== undefined || plugin.connection !== undefined;
  const check = checkable && <CheckButton checking={checking} onClick={onCheck} />;
  const hasSave = plugin.editable || serverSettings.length > 0;

  const body = (
    <PanelBody data-plugin={plugin.id}>
      <div className="settings-plugin-head" data-plugin-head>
        <label htmlFor={`plugin-${plugin.id}-enabled`} className="so-field settings-field-check">
          <input
            id={`plugin-${plugin.id}-enabled`}
            type="checkbox"
            checked={switchDraft ?? plugin.enabled}
            disabled={!plugin.editable}
            onChange={(e) => onSwitch(e.target.checked)}
          />
          {APP_LABELS.PLUGIN_ON}
        </label>
        {/* Where the switch's setting comes from, as each field shows its own */}
        <span className="settings-field-note">{describePluginSource(plugin)}</span>
        <span className="settings-plugin-state" data-dot={dot}>
          <span className="so-lamp" data-lamp={STATE_LAMPS[dot]} aria-hidden="true" />
          {describePluginStatusDot(dot)}
        </span>
        {plugin.homepage && (
          <a href={plugin.homepage} target="_blank" rel="noopener noreferrer" className="so-link">
            Docs ↗
          </a>
        )}
      </div>
      {guide && <SetupGuide key={plugin.id} pluginId={plugin.id} guide={guide} enabled={plugin.enabled} />}
      {plugin.description.trim() && <p className="so-intro">{plugin.description}</p>}
      <p className="settings-field-note">
        Switching it on or off applies to its routes and AI tools once saved, and to its
        widgets when you go back to the workspace.
      </p>
      {(personal || plugin.tradeGrant !== undefined) && (
        <p className="settings-field-note" data-personal-note>
          {personal ? "Each User signs in with their own credentials" : "Each User gives it their own Trade Grant"} in{" "}
          <Link href={settingsItemHref(`brokers/${plugin.id}`)} className="so-link">
            Settings › {pluginBoardName(plugin.name)}
          </Link>
          {personal ? ", yours included." : "."}
        </p>
      )}
      {(plugin.status || plugin.connection) && (
        <div className="settings-broker-connection">
          {plugin.status && (
            <p className="settings-field-note">
              Status:{" "}
              <span data-plugin-status={failedStatus(plugin.status) ? "failed" : plugin.status}>
                {describePluginStatus(plugin.status)}
              </span>
            </p>
          )}
          {plugin.connection && (
            <p className="settings-field-note">
              Connection:{" "}
              <span data-connection={plugin.connection.state}>{describePluginConnection(plugin.connection)}</span>
            </p>
          )}
          {plugin.connection && plugin.connection.state !== "not-checked" && (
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
      {!hasSave && check && <div className="settings-panel-actions">{check}</div>}
      {serverSettings.map((setting) => (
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
    </PanelBody>
  );
  if (!hasSave) return body;
  return (
    <form
      aria-label={`${pluginBoardName(plugin.name)} settings`}
      className="settings-panel-form"
      onSubmit={(e) => {
        e.preventDefault();
        if (dirty && !saving) onSave();
      }}
    >
      {body}
      <PanelFoot
        status={panelStatus({ saveError, saved: saved && !dirty, test: null, hint: PANEL_HINT })}
        dirty={dirty}
        saving={saving}
        onDiscard={onDiscard}
        actions={check}
      />
    </form>
  );
}

/** Check (eodgooch/OpenTerminal#180, eodgooch/OpenTerminal#204): asks the hosted API for a paid Plugin's status, and runs its connection check. */
function CheckButton({ checking, onClick }: { checking: boolean; onClick: () => void }) {
  return (
    <button type="button" className="so-btn" disabled={checking} onClick={onClick}>
      {checking ? "Checking…" : APP_LABELS.CHECK}
    </button>
  );
}

type FieldProps = {
  pluginId: string;
  setting: PluginSettingView;
  /** Its "required" tag (#40), if any. */
  requiredTag: PluginSettingRequiredTag | null;
  edit: PluginSettingEdit;
  onChange: (value: PluginSettingEdit) => void;
  /** The board world's look, in a Settings panel (#85); the terminal look when omitted. */
  look?: FieldLook;
};

/** A currently required Setting's tag (Plugin API 2.4.0, #40): in the needs-setup colour while
 * the Plugin is on and the value is missing, else dim. */
function RequiredTag({ tag }: { tag: PluginSettingRequiredTag | null }) {
  if (!tag) return null;
  return (
    <span
      data-required={tag}
      className={`${tag} text-[10px] uppercase`}
      title={tag === "needs-setup" ? "Required, and not set yet" : "Required"}
    >
      required
    </span>
  );
}

/** One declared Plugin Setting: a checkbox for a boolean, else the same field as a core Setting.
 * One the Plugin saves itself (Plugin API 2.8.0, #124) is a line saying whether it is set. */
export function PluginSettingField({ pluginId, setting, requiredTag, edit, onChange, look = "terminal" }: FieldProps) {
  const view = pluginSettingAsSettingView(pluginId, setting);
  const meta = pluginSettingFieldMeta(setting);
  const tag = <RequiredTag tag={requiredTag} />;
  if (setting.managed) {
    const cls = FIELD_LOOKS[look];
    const set = setting.type === "secret" ? setting.set : setting.type === "boolean" || !!setting.value;
    return (
      <div className={cls.field} data-managed={set ? "set" : "unset"}>
        <div className={cls.head}>
          <span className="flex items-center gap-1">
            <span className={cls.label}>{meta.label}</span>
            {tag}
          </span>
          <span className={cls.muted}>{setting.source === "env" ? "set by environment" : set ? "saved" : "not set"}</span>
        </div>
        {meta.hint && <span className={cls.muted}>{meta.hint}</span>}
      </div>
    );
  }
  if (setting.type !== "boolean") {
    return (
      <SettingField
        setting={view}
        meta={meta}
        draft={typeof edit === "boolean" ? undefined : edit}
        onChange={onChange}
        helpPopover
        labelTag={tag}
        look={look}
      />
    );
  }
  const id = `setting-${view.name}`;
  const help = hasFieldHelp(meta.hint, meta.helpUrl);
  const cls = FIELD_LOOKS[look];
  return (
    <div className={`${cls.head} relative`}>
      <span className="flex items-center gap-1">
        <label htmlFor={id} className={`${cls.check} flex items-center gap-1`}>
          <input
            id={id}
            type="checkbox"
            aria-describedby={help ? helpPopoverId(id) : undefined}
            checked={typeof edit === "boolean" ? edit : setting.value}
            disabled={!setting.editable}
            onChange={(e) => onChange(e.target.checked)}
          />
          {meta.label}
        </label>
        {tag}
        {help && <FieldHelp controlId={id} label={meta.label} description={meta.hint ?? ""} helpUrl={meta.helpUrl} />}
      </span>
      <span className={cls.muted}>{describePluginSource(setting)}</span>
    </div>
  );
}
