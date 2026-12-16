"use client";

import Link from "next/link";
import { settingsItemHref, TRADING_SWITCH_LABEL } from "../../lib/settingsBoard";

/** A link from an order widget that says the Trading Switch is off to the Trading Switch's own
 * row on the Settings board (#94), where it is switched on. The workspace store is persisted, so
 * coming back finds the workspace as it was. */
export default function TradingSwitchLink() {
  return (
    <Link href={settingsItemHref("trading-switch")} className="amber underline whitespace-nowrap" data-testid="trading-switch-link">
      Settings › {TRADING_SWITCH_LABEL}
    </Link>
  );
}
