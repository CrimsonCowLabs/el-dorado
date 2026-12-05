"use client";

import { describePluginSource, isPluginOnInForm, type PluginsDraft, type PluginView } from "../../lib/pluginSettings";

type Props = {
  plugins: PluginView[];
  draft: PluginsDraft;
  onToggle: (id: string, on: boolean) => void;
};

/**
 * Settings › Plugins (ADR-0010, "Plugins: compiled in, switched on or off at runtime", #176):
 * every installed Plugin, each under its own heading with an on/off switch. It shares the
 * modal's one Save. The server applies a change to its next request; the workspace (the
 * add-widget menu and widget placeholders) picks it up on the next page load.
 *
 * Laid out to grow: the License Key field (#179) goes above the list, and each Plugin's own
 * Settings (#177) go under its heading, below its switch.
 */
export default function PluginSettings({ plugins, draft, onToggle }: Props) {
  return (
    <section className="mt-4" aria-labelledby="settings-plugins-title">
      <div id="settings-plugins-title" className="panel-title">
        Plugins
      </div>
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
              </div>
            );
          })}
          <p className="dim">
            Switching a plugin applies to its routes and AI tools at once, and to its widgets the next time the page
            loads.
          </p>
        </div>
      )}
    </section>
  );
}
