"use client";

import Link from "next/link";
import { pluginsPageHref } from "../../lib/pluginsPage";

/** A link from a Linked Portfolio whose Broker is unavailable to the Plugin that registered
 * that Broker on the Plugins page (eodgooch/OpenTerminal#254), where its switch and credentials are. `pluginId` is
 * the link's `brokerId`, since a Broker is kept under its Plugin's id. The workspace store is
 * persisted, so coming back finds the workspace as it was. */
export default function BrokerPluginLink({ pluginId }: { pluginId: string }) {
  return (
    <Link href={pluginsPageHref(pluginId)} className="amber underline whitespace-nowrap" data-testid="broker-plugin-link">
      Open its Plugin →
    </Link>
  );
}
