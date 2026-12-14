"use client";

import Link from "next/link";
import type { MouseEvent } from "react";
import { describePluginSource, type PluginView } from "../../lib/pluginSettings";
import {
  describePluginStatusDot,
  pluginsPageHref,
  pluginStatusDot,
  type PluginsPageList,
  type PluginStatusDot,
} from "../../lib/pluginsPage";

type Props = {
  list: PluginsPageList;
  /** The id of the item the detail pane shows, if any. */
  currentId?: string;
  /** Switches a Plugin on or off at once. */
  onSwitch: (plugin: PluginView, on: boolean) => void;
  /** The id of the Plugin whose switch is being saved, if any. */
  switching?: string | null;
  /** Called on a click on an item's link; it may prevent the navigation (unsaved edits, eodgooch/OpenTerminal#252). */
  onNavigate: (e: MouseEvent<HTMLAnchorElement>, itemId: string) => void;
};

const DOT_CLASS: Record<PluginStatusDot, string> = {
  off: "dim",
  "needs-setup": "needs-setup",
  "not-checked": "amber",
  connected: "up",
  failed: "down",
  "nothing-to-check": "",
};

/** A Plugin's status dot, with its state in words for a screen reader and on hover. */
export function StatusDot({ plugin }: { plugin: PluginView }) {
  const dot = pluginStatusDot(plugin);
  const label = describePluginStatusDot(dot);
  return (
    <span data-dot={dot} className={DOT_CLASS[dot]} title={label}>
      <span aria-hidden="true">{dot === "off" ? "○" : "●"}</span>
      <span className="sr-only">{label}</span>
    </span>
  );
}

/**
 * The Plugins page's list (eodgooch/OpenTerminal#252): a General group (the License Key, shown under its rule, and
 * the Market Data Sources), then a Plugins group in `plugins` config order, each Plugin with its
 * name, its on/off switch (which applies at once) and a status dot.
 */
export default function PluginsList({ list, currentId, onSwitch, switching = null, onNavigate }: Props) {
  const itemClass = (id: string) =>
    `flex-1 truncate px-1 ${id === currentId ? "bg-[#1f1a10] text-[var(--amber)]" : "hover:text-[var(--amber)]"}`;
  return (
    <nav aria-label="Plugins" className="flex flex-col gap-3 p-2 text-[12px]">
      <div>
        <h2 className="dim uppercase tracking-wider text-[10px] pb-1">General</h2>
        <ul className="flex flex-col gap-1">
          {list.general.map((item) => (
            <li key={item.id} data-item={item.id}>
              <Link
                href={pluginsPageHref(item.id)}
                aria-current={item.id === currentId ? "page" : undefined}
                className={`block ${itemClass(item.id)}`}
                onClick={(e) => onNavigate(e, item.id)}
              >
                {item.label}
              </Link>
            </li>
          ))}
        </ul>
      </div>
      <div>
        <h2 className="dim uppercase tracking-wider text-[10px] pb-1">Plugins</h2>
        {list.plugins.length === 0 ? (
          <p className="dim">No plugins are installed. Plugins are listed in eldorado.config.json and built into the app.</p>
        ) : (
          <ul className="flex flex-col gap-1">
            {list.plugins.map((plugin) => (
              <li key={plugin.id} data-item={plugin.id} className="flex items-center gap-2">
                <StatusDot plugin={plugin} />
                <Link
                  href={pluginsPageHref(plugin.id)}
                  aria-current={plugin.id === currentId ? "page" : undefined}
                  className={itemClass(plugin.id)}
                  onClick={(e) => onNavigate(e, plugin.id)}
                >
                  {plugin.name}
                </Link>
                <label className="flex items-center gap-1 dim" title={describePluginSource(plugin)}>
                  <input
                    id={`plugin-${plugin.id}-row-enabled`}
                    type="checkbox"
                    aria-label={`${plugin.name} on`}
                    checked={plugin.enabled}
                    disabled={!plugin.editable || switching === plugin.id}
                    onChange={(e) => onSwitch(plugin, e.target.checked)}
                  />
                  {plugin.enabled ? "On" : "Off"}
                </label>
              </li>
            ))}
          </ul>
        )}
      </div>
    </nav>
  );
}
