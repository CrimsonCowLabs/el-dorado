"use client";

import Link from "next/link";
import { pluginsPageHref } from "../../lib/pluginsPage";

/** A Linked Portfolio's way from a Broker problem to the Plugin that registered its Broker
 * (`brokerId` is that Plugin's id) on the Plugins page (#254), where its switch and credentials
 * are. The workspace store is persisted, so coming back finds the workspace as it was. */
export default function BrokerPluginLink({ brokerId }: { brokerId: string }) {
  return (
    <Link href={pluginsPageHref(brokerId)} className="amber underline whitespace-nowrap" data-testid="broker-plugin-link">
      Open its Plugin →
    </Link>
  );
}
