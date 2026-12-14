"use client";

import SaveForm from "./SaveForm";
import SetupGuide from "./SetupGuide";
import { StatusDot } from "./PluginsList";
import FieldHelp from "../settings/FieldHelp";
import SettingField from "../settings/SettingField";
import { hasFieldHelp, helpPopoverId } from "../../lib/helpPopover";
import { pluginSettingRequiredTag, pluginSetupGuide, type PluginSettingRequiredTag } from "../../lib/pluginsPage";
import {
  describePluginConnection,
  describePluginSource,
  describePluginStatus,
  pluginSettingAsSettingView,
  pluginSettingFieldMeta,
  type PluginSettingEdit,
  type PluginSettingView,
  type PluginView,
} from "../../lib/pluginSettings";

type Props = {
  plugin: PluginView;
  /** Unsaved edits of this Plugin's own Settings (eodgooch/OpenTerminal#177), by key. */
  settingsDraft: Record<string, PluginSettingEdit>;
  onSettingChange: (key: string, value: PluginSettingEdit) => void;
  /** Switches the Plugin on or off at once. */
  onSwitch: (on: boolean) => void;
  /** Gives (after a confirmation) or revokes its Trade Grant at once (eodgooch/OpenTerminal#203). */
  onTradeGrant: (granted: boolean) => void;
  /** Its switch or Trade Grant is being saved. */
  switching?: boolean;
  /** Asks a paid Plugin's hosted API for its status again (eodgooch/OpenTerminal#180), and runs its connection check (eodgooch/OpenTerminal#204). */
  onCheck: () => void;
  checking?: boolean;
  /** Its Plugin Settings' Save. */
  dirty: boolean;
  saving: boolean;
  saveSucceeded: boolean;
  saveError: Error | null;
  onSave: () => void;
};

/**
 * One Plugin on the Plugins page (eodgooch/OpenTerminal#252; formerly Settings › Plugins, ADR-0010, eodgooch/OpenTerminal#176). Its header
 * has the Plugin's on/off switch, which applies at once like the one in the list, and its
 * package `description`, when it has one, is the pane's intro (eodgooch/OpenTerminal#253), and its package
 * `homepage`, when an `https:` URL, is a **Docs ↗** link beside its name (#41). A trading
 * Plugin (Plugin API 1.2.0, ADR-0011, eodgooch/OpenTerminal#203) shows a Trade Grant switch, off until the user turns
 * it on and separate from the Plugin's own switch; granting asks first, then applies at once.
 * With it, the Plugin can place, replace and cancel orders through the core; the Trading Switch
 * still overrides it.
 *
 * A Plugin that declared setup steps (Plugin API 2.4.0, #42) has its setup guide right under the
 * header, switched on or off; one without steps has none.
 *
 * A paid Plugin that declared a `statusPath` (Plugin API 1.1.0, eodgooch/OpenTerminal#180) shows its status as its
 * hosted API last answered, and a Plugin that registered a connection check (Plugin API 1.2.0,
 * eodgooch/OpenTerminal#204) shows its last answer in the check's own words; Check asks again, switched on or not.
 *
 * Below are the Settings the Plugin declared (Plugin API 1.1.0, eodgooch/OpenTerminal#177), drawn from their declared
 * type (a Plugin can't supply its own settings UI), with their own Save. Each one's
 * `description` is behind an ⓘ beside it (eodgooch/OpenTerminal#253).
 */
export default function PluginPane({
  plugin,
  settingsDraft,
  onSettingChange,
  onSwitch,
  onTradeGrant,
  switching = false,
  onCheck,
  checking = false,
  dirty,
  saving,
  saveSucceeded,
  saveError,
  onSave,
}: Props) {
  const headingId = `plugin-${plugin.id}-heading`;
  const guide = pluginSetupGuide(plugin);
  return (
    <section data-plugin={plugin.id} aria-labelledby={headingId} className="flex flex-col gap-3">
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <h2 id={headingId} className="amber flex items-center gap-2 text-[13px]">
            <StatusDot plugin={plugin} />
            {plugin.name}
          </h2>
          {plugin.homepage && (
            <a href={plugin.homepage} target="_blank" rel="noopener noreferrer" className="dim underline">
              Docs ↗
            </a>
          )}
        </div>
        <label htmlFor={`plugin-${plugin.id}-enabled`} className="flex items-center gap-1">
          <input
            id={`plugin-${plugin.id}-enabled`}
            type="checkbox"
            checked={plugin.enabled}
            disabled={!plugin.editable || switching}
            onChange={(e) => onSwitch(e.target.checked)}
          />
          On
        </label>
      </div>
      {guide && <SetupGuide key={plugin.id} pluginId={plugin.id} guide={guide} />}
      {plugin.description.trim() && <p>{plugin.description}</p>}
      <div className="dim text-[10px]">
        {describePluginSource(plugin)}. Switching applies to its routes and AI tools at once, and to its widgets when
        you go back to the workspace.
      </div>
      {plugin.tradeGrant !== undefined && (
        <div className="flex flex-col gap-1">
          <label htmlFor={`plugin-${plugin.id}-trade-grant`} className="flex items-center gap-1">
            <input
              id={`plugin-${plugin.id}-trade-grant`}
              type="checkbox"
              checked={plugin.tradeGrant}
              disabled={switching}
              onChange={(e) => onTradeGrant(e.target.checked)}
            />
            Trade Grant
          </label>
          <span className="dim">
            This plugin trades. With a Trade Grant it can place, replace and cancel orders in your Linked Portfolios,
            through the same checks as your own orders; each is in the Audit Log under its id. The Trading Switch still
            stops every order.
          </span>
        </div>
      )}
      {plugin.status && (
        <div className="flex items-center justify-between gap-2">
          <span>
            <span className="dim">Status: </span>
            {describePluginStatus(plugin.status)}
          </span>
          <CheckButton checking={checking} onClick={onCheck} />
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
            {!plugin.status && <CheckButton checking={checking} onClick={onCheck} />}
          </div>
          {plugin.connection.state !== "not-checked" && (
            <span className="dim" title={`Checked ${new Date(plugin.connection.checkedAt).toLocaleString()}`}>
              {plugin.connection.message}
            </span>
          )}
        </div>
      )}
      {plugin.settings.length > 0 && (
        <SaveForm
          label={`${plugin.name} settings`}
          dirty={dirty}
          saving={saving}
          saveSucceeded={saveSucceeded}
          saveError={saveError}
          onSave={onSave}
        >
          <div className="flex flex-col gap-3" aria-labelledby={headingId} role="group">
            {plugin.settings.map((setting) => (
              <PluginSettingField
                key={setting.key}
                pluginId={plugin.id}
                setting={setting}
                requiredTag={pluginSettingRequiredTag(plugin, setting)}
                edit={settingsDraft[setting.key]}
                onChange={(value) => onSettingChange(setting.key, value)}
              />
            ))}
          </div>
        </SaveForm>
      )}
    </section>
  );
}

/** Check (eodgooch/OpenTerminal#180, eodgooch/OpenTerminal#204): asks the hosted API for a paid Plugin's status, and runs its connection check. */
function CheckButton({ checking, onClick }: { checking: boolean; onClick: () => void }) {
  return (
    <button type="button" className="term-btn" disabled={checking} onClick={onClick}>
      {checking ? "Checking…" : "Check"}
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

/** One declared Plugin Setting: a checkbox for a boolean, else the same field as a core Setting. */
function PluginSettingField({ pluginId, setting, requiredTag, edit, onChange }: FieldProps) {
  const view = pluginSettingAsSettingView(pluginId, setting);
  const meta = pluginSettingFieldMeta(setting);
  const tag = <RequiredTag tag={requiredTag} />;
  if (setting.type !== "boolean") {
    return (
      <SettingField
        setting={view}
        meta={meta}
        draft={typeof edit === "boolean" ? undefined : edit}
        onChange={onChange}
        helpPopover
        labelTag={tag}
      />
    );
  }
  const id = `setting-${view.name}`;
  const help = hasFieldHelp(meta.hint, meta.helpUrl);
  return (
    <div className="relative flex justify-between">
      <span className="flex items-center gap-1">
        <label htmlFor={id} className="amber flex items-center gap-1">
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
      <span className="dim">{describePluginSource(setting)}</span>
    </div>
  );
}
