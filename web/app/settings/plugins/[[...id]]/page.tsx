"use client";

import { useParams } from "next/navigation";
import PluginsPage from "../../../../components/plugins/PluginsPage";
import { pluginsPageItemId } from "../../../../lib/pluginsPage";

/** The Plugins page (eodgooch/OpenTerminal#252): /settings/plugins, and /settings/plugins/<item> for one item on it. */
export default function PluginsRoute() {
  const params = useParams<{ id?: string[] }>();
  return <PluginsPage itemId={pluginsPageItemId(params.id)} />;
}
