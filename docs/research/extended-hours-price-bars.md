# Extended-hours Price Bars: which sources serve which sessions

Research notes behind extended-hours Price Bars (#2, eodgooch/OpenTerminal#215, eodgooch/OpenTerminal#216; [ADR-0009](../adr/0009-price-bars-live-in-their-own-sqlite-file-behind-a-narrow-store-interface.md)'s eodgooch/OpenTerminal#215 amendment, [ADR-0012](../adr/0012-one-market-calendar-package-defaults-to-nyse-arca-23x5-sessions-and-the-options-window.md)'s eodgooch/OpenTerminal#216 amendment) and overnight Price Bars (#4).

## Yahoo serves no overnight bars (re-checked December 2026)

- **First probe (2026-12-07, the triage on #2).** Yahoo's chart API with `includePrePost=true` adds `early` bars (from 04:00 ET) and `late` ones (to 20:00 ET) to its 5m and 1h series, with no bars from 20:00 to 04:00 ET, extended-hours volume of 0 on past days, and small holes before 09:30 and after about 19:00. That is what the store keeps today (eodgooch/OpenTerminal#215).
- **Re-check over Dec 7–11, 2026** (SPY, 5m, `includePrePost=true`), the first full week of the exchanges' overnight sessions (from Sunday, December 6): again **no bars from 20:00 to 04:00 ET** on any of the five nights, and the answer's trading periods listed only `pre`, `regular` and `post`, with no overnight period.
- **Decision: Yahoo is dropped as an overnight source.** Overnight Price Bars depend only on tastytrade's DXLink Candles, which #4 checks live. The check script (`plugins/tastytrade/probe`, #35; see [tastytrade-api.md](tastytrade-api.md#the-check-script-35)) records whether `SPY{=5m}` without `tho` returns bars from 20:00 to 04:00 ET.
