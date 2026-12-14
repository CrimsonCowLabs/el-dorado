"use client";

import { optionsSession } from "@crimsoncowlabs/el-dorado-market-calendar";
import { useEffect, useState } from "react";
import { optionsSessionLabel } from "../lib/optionsSessionLabel";

/**
 * The options session of one underlying's option class (eodgooch/OpenTerminal#211), from the market calendar, for the
 * option chain and the order ticket. Display only; the top bar keeps the generic options flag.
 */
export default function OptionsSessionStatus({ underlying }: { underlying: string }) {
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    const timer = setInterval(() => setNow(new Date()), 15_000);
    return () => clearInterval(timer);
  }, []);
  if (underlying.trim() === "") return null;
  const label = optionsSessionLabel(underlying, optionsSession(now, underlying));
  return (
    <span className={label.className} data-testid="options-session" title="Times are ET. Index options' own sessions are not shown.">
      ● {label.text}
    </span>
  );
}
