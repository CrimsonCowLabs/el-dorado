"use client";

import { useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { apiPost } from "../../lib/api";
import {
  PLUGIN_SETTINGS_QUERY_KEY,
  pluginStepActionPath,
  pluginStepActionUrl,
  type PluginSetupStepAction,
} from "../../lib/pluginSettings";

type Props = {
  pluginId: string;
  action: PluginSetupStepAction;
  /** Whether the Plugin is switched on; its routes answer 404 while it isn't. */
  enabled: boolean;
};

/**
 * A setup step's button (Plugin API 2.8.0, #124): it POSTs this page's origin to the Plugin's own
 * route, as the signed-in User, then opens the page the route answers with in this tab (a sign-in
 * page, say), or else asks for the Plugins again, whose state the route may have changed. A
 * refusal shows under it in the Plugin's own words.
 */
export default function SetupStepAction({ pluginId, action, enabled }: Props) {
  const queryClient = useQueryClient();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function press() {
    setBusy(true);
    setError(null);
    try {
      const url = pluginStepActionUrl(await apiPost<unknown>(pluginStepActionPath(pluginId, action), { origin: window.location.origin }));
      if (url) {
        window.location.assign(url);
        return; // busy until the page is gone
      }
      await queryClient.invalidateQueries({ queryKey: PLUGIN_SETTINGS_QUERY_KEY });
    } catch (err) {
      setError((err as Error).message);
    }
    setBusy(false);
  }

  return (
    <span className="mt-1 flex flex-col items-start gap-1">
      <button type="button" className="so-btn" disabled={busy || !enabled} onClick={() => void press()}>
        {busy ? "Working…" : action.label}
      </button>
      {!enabled && <span className="settings-field-note">Switch the plugin on first.</span>}
      {error && (
        <span className="so-error" role="alert">
          {error}
        </span>
      )}
    </span>
  );
}
