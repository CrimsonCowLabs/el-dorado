"use client";

import Link from "next/link";
import type { MouseEvent } from "react";
import { pluginsPageHref } from "../../lib/pluginsPage";

/** The Settings modal's way to the Plugins page (eodgooch/OpenTerminal#252), where the License Key, each Plugin and
 * the order of Market Data Sources now live. `onOpen` may prevent the navigation. */
export default function ManagePluginsLink({ onOpen }: { onOpen?: (e: MouseEvent<HTMLAnchorElement>) => void }) {
  return (
    <section className="mt-4" aria-labelledby="settings-plugins-title">
      <div id="settings-plugins-title" className="panel-title">
        Plugins
      </div>
      <p className="pt-3 flex items-center justify-between gap-2">
        <span className="dim">The License Key, each Plugin and the Market Data Sources are on the Plugins page.</span>
        <Link href={pluginsPageHref()} className="term-btn amber shrink-0" onClick={onOpen}>
          Manage plugins →
        </Link>
      </p>
    </section>
  );
}
