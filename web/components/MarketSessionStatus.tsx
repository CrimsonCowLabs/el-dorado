"use client";

import { marketSession } from "@crimsoncowlabs/el-dorado-market-calendar";
import { useEffect, useState } from "react";
import { equitySessionLabel } from "../lib/marketStatusLabel";

/**
 * The current equity Market Session (ADR-0012), from the market calendar, for the order ticket
 * (eodgooch/OpenTerminal#220). Display only: Arca's windows, which a Broker's own hours may be narrower than.
 */
export default function MarketSessionStatus() {
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    const timer = setInterval(() => setNow(new Date()), 15_000);
    return () => clearInterval(timer);
  }, []);
  const label = equitySessionLabel(marketSession(now).equity);
  return (
    <span className={label.className} data-testid="market-session" title="The Market Session now, on NYSE Arca's schedule. Your Broker's own hours may be narrower.">
      ● {label.text}
    </span>
  );
}
