import express from "express";
import cors from "cors";
import { marketRouter } from "./routes/market.js";
import { portfolioRouter } from "./routes/portfolio.js";
import { memoryRouter } from "./routes/memory.js";
import { pendingActionsRouter, settingPendingActionsRouter } from "./routes/pendingActions.js";
import { brokersRouter } from "./routes/brokers.js";
import { auditLogRouter } from "./routes/auditLog.js";
import { aiRouter } from "./routes/ai.js";
import { imagesRouter } from "./routes/images.js";
import { mountSettingsRoutes } from "./routes/settings.js";
import { mountUserRoutes } from "./routes/users.js";
import { mountApiTokenRoutes } from "./routes/apiTokens.js";
import { openApiTokenStore } from "./apiTokens.js";
import { afterUserDeleted, deleteUsersRows, startUsersData } from "./usersData.js";
import { mountDrawingRoutes } from "./routes/drawings.js";
import { mountChartOverlayRoutes } from "./routes/chartOverlays.js";
import { chartOverlayRegistry } from "./chartOverlays/overlays.js";
import { startOptionsLevelsSnapshots } from "./optionsLevels/snapshotJob.js";
import { liveSnapshotDeps } from "./optionsLevels/snapshotLive.js";
import { liveHistory, mountIndicatorRoutes } from "./routes/indicators.js";
import { indicatorRegistry } from "./indicators/indicators.js";
import { mountMarkerRoutes } from "./routes/markers.js";
import { eachUsersDeviceCodeSignIn, mountProviderSignInRoutes } from "./routes/providerSignIn.js";
import { mountAuthRoutes } from "./routes/auth.js";
import { mountSignUpRoutes } from "./routes/signUp.js";
import { mountInviteRoutes } from "./routes/invites.js";
import { openInviteStore } from "./invites.js";
import { mountWorkspaceRoutes } from "./routes/workspace.js";
import { openWorkspaceStore } from "./workspace.js";
import { openDrawingStore } from "./drawings.js";
import { openWatchlistStore } from "./watchlists.js";
import { mountWatchlistRoutes } from "./routes/watchlists.js";
import { openIndicatorTemplateStore } from "./indicatorTemplates.js";
import { mountIndicatorTemplateRoutes } from "./routes/indicatorTemplates.js";
import { mountPriceAlertRoutes } from "./routes/priceAlerts.js";
import { mountScreenRoutes } from "./routes/screens.js";
import { mountBacktestRoutes } from "./routes/backtests.js";
import { openSavedScreenStore } from "./screener/saved.js";
import { startSavedScreenRuns } from "./screener/savedScreenJob.js";
import { liveSavedScreenDeps } from "./screener/savedScreenLive.js";
import { openPriceAlertStore } from "./priceAlerts/store.js";
import { startPriceAlertChecks } from "./priceAlerts/job.js";
import { deliver, userChannels } from "./priceAlerts/delivery.js";
import { sendWebhook } from "./priceAlerts/webhook.js";
import { CRYPTO_SYMBOLS } from "./providers/binance.js";
import { spreadAllHours } from "./spreads.js";
import { getQuotesBySymbol } from "./routes/market.js";
import { openUserStore } from "./userStore.js";
import { openPasskeys, relyingPartyFor } from "./passkeys.js";
import { createSignInThrottle } from "./signInThrottle.js";
import { allStats } from "./providers/registry.js";
import { requireApiKey, setApiTokenLookup, setSessionUserLookup } from "./auth.js";
import { rateLimit } from "./rateLimit.js";
import { isAiAvailable } from "./llm/index.js";
import { FIRST_ADMIN_ID } from "./users.js";
import { startCongressTradesSync, startDailyUniverseScan, startManagementEvalScheduler } from "./scheduler.js";
import { join } from "node:path";
import { dataDir, db } from "./db.js";
import { openSettingsStore, setSettingsStore } from "./config.js";
import { setCachePersistence } from "./cache.js";
import { openSqliteCachePersistence } from "./cachePersistence.js";
import { openPriceBarStore } from "./priceBarStore.js";
import { setPriceBarStore } from "./priceHistory.js";
import { loadConfiguredServerPlugins } from "./plugins/startup.js";
import { mountPluginRoutes } from "./plugins/mount.js";
import { mountPluginSettingsRoutes } from "./routes/pluginSettings.js";
import { setInstalledPlugins } from "./settingsCatalogue.js";
import { brokerRegistry } from "./plugins/brokers.js";
import { startFillImports } from "./linkedPortfolioFills.js";
import { startDailyValuations } from "./dailyValuationJob.js";
import { liveBackfillDeps, liveDailyValuationDeps, settleMissedExpirations } from "./dailyValuationLive.js";
import { fillMissedValuations, rebuildHistory } from "./dailyValuationBackfill.js";
import { valuationsRouter } from "./routes/valuations.js";
import { positionsImportRouter } from "./routes/positionsImport.js";
import { livePositionsImport } from "./positionsImport/live.js";
import { usersPortfolios } from "./portfolioOwnership.js";
import { ordersRouter } from "./routes/orders.js";
import { pendingOrdersRouter } from "./routes/pendingOrders.js";
import { buildInfo, versionHandler } from "./buildInfo.js";
import { apiListenAddress, webOrigin } from "./env.js";
import { closeOnShutdown } from "./shutdown.js";

// Stored Settings (ADR-0010) live in terminal.db's settings table. Attached before any
// route runs; env vars still win over them, and each read goes to the table, so a value
// stored later applies to the next request.
setSettingsStore(openSettingsStore(db));

// Users (ADR-0021, #60): every route behind requireApiKey acts for a User, the one whose Web
// Session the web proxy forwards as X-Session-Id. API_KEY alone names no User, so those routes
// refuse it (#72); shared ones (market data, /api/status, /api/version) aren't behind requireApiKey.
const userStore = openUserStore(db);
setSessionUserLookup((sessionId) => {
  const session = userStore.checkSession(sessionId);
  return session ? { id: session.user.id, role: session.user.role, mustChangePassword: session.mustChangePassword } : null;
});
// A script calls the API with a User's API Token (#68) instead, and acts as that User.
const apiTokenStore = openApiTokenStore(db);
setApiTokenLookup((token) => {
  const check = apiTokenStore.check(token);
  return check ? { id: check.userId, role: check.role, scope: check.scope, mustChangePassword: check.mustChangePassword } : null;
});

// Market-data cache survives restarts (data/cache.db; safe to delete).
// Attached before any route runs so the first requests after boot can serve
// last-known values instead of all hitting providers at once.
const cachePersistence = openSqliteCachePersistence(join(dataDir, "cache.db"));
setCachePersistence(cachePersistence);

// Durable Price Bars (data/price-bars.db; safe to delete, ADR-0009): the
// daily chart windows are served as slices of a stored series.
const priceBarStore = openPriceBarStore(join(dataDir, "price-bars.db"));
setPriceBarStore(priceBarStore);

// On SIGTERM/SIGINT, flush the cache and close every store, then exit 0 (shutdown.ts).
// terminal.db closes last: closing it checkpoints its WAL, so a copy of terminal.db
// alone holds every row (#16).
closeOnShutdown([
  { name: "cache.db", close: () => cachePersistence.close() },
  { name: "price-bars.db", close: () => priceBarStore.close() },
  { name: "terminal.db", close: () => db.close() },
]);

const app = express();

// Off by default: req.ip then falls back to the immediate socket address
// (the bundled web proxy's own address when called through it), so every
// caller behind that proxy shares one rate-limit bucket — safe, if coarser
// than per-browser. Only set TRUST_PROXY=1 if you know exactly one trusted
// reverse proxy sits in front of this process (the bundled web proxy alone,
// or your own proxy in front of it that itself sets X-Forwarded-For from
// the real client and doesn't let callers inject their own value) —
// otherwise a caller can forge X-Forwarded-For to dodge the rate limit.
if (process.env.TRUST_PROXY === "1") {
  app.set("trust proxy", 1);
}

// Only the configured web origin may call this API from a browser. Without
// this, any website open in the same browser as the terminal could reach a
// server bound beyond localhost — cors() with no options reflects every
// origin.
app.use(cors({ origin: webOrigin() }));

// /api/ai is mounted ahead of the blanket express.json() below, and handles its own
// body-parsing with a larger limit -- see the comment on that limit further down. Since
// aiRouter's handler always sends a response itself (it never calls next()), a request
// under this path never falls through to the blanket parser after it; every other path
// just skips this whole app.use (path doesn't match) and reaches the blanket one as before.
app.use(
  "/api/ai",
  // requireApiKey and rateLimit both run off the request header/IP alone -- neither
  // touches the body -- so they're deliberately placed ahead of the larger json()
  // parser below. An unauthenticated or rate-limited caller is rejected before this
  // process ever spends CPU/memory parsing their body, same as every other protected
  // route below (whose body-parsing happens later, via the blanket express.json()).
  requireApiKey,
  rateLimit({ windowMs: 60_000, max: 10 }),
  // A screenshot pasted into the AI Assistant's chat input (eodgooch/OpenTerminal#29) travels as an inline
  // base64 image part on ChatMessage.content. MAX_IMAGE_BYTES (llm/types.ts) bounds one
  // image at 15MB raw, which *base64-encodes to exactly 20MB* (15MB is a multiple of 3,
  // so there's no rounding to even help) -- before counting the rest of the JSON body
  // (field names, role/type tags, conversation history, `context`). A flat "20mb" limit
  // would give that exactly-20MB image zero room to fit inside its own request, so
  // /api/ai alone gets a substantially larger cap; every other route below keeps the
  // blanket express.json()'s small default, so this doesn't widen the body-size DoS
  // surface for endpoints that never take an image (in particular the unauthenticated,
  // keyless /api market routes).
  express.json({ limit: "40mb" }),
  aiRouter
);

// Each User's Workspace (ADR-0017, #43, #63): their widgets, layout and active symbol,
// kept here so every browser and address shows the same one. Mounted ahead of the blanket
// express.json() below because it parses its own body with a 256 KB cap (routes/workspace.ts).
mountWorkspaceRoutes(app, openWorkspaceStore(db));
// Each User's Watchlists (#196), opened after the Workspace's table is up to date: the first
// open moves every saved Workspace's watchlist over to its User's first Watchlist, once.
const watchlistStore = openWatchlistStore(db);

// A Positions Import (ADR-0024, #103): a broker's positions file, previewed, applied and undone.
// Mounted ahead of the blanket express.json() below, whose 100 KB cap a file of many accounts
// could pass, with a 2 MB cap of its own.
app.use("/api/portfolios/positions-import", requireApiKey, express.json({ limit: "2mb" }), positionsImportRouter);
// Indicators (#162, ADR-0028): every one the chart draws, the core's and each Plugin's, calculated
// here from the bars it posts, with a cap of its own for a long chart's bars.
mountIndicatorRoutes(app, indicatorRegistry);

app.use(express.json());

// The auth API (ADR-0016, #17, ADR-0021): each User's username, password and passkeys that sign
// in to the web app, and their Web Sessions. Only the web app calls it, with the API key; a
// direct API caller with API_KEY needs no session. Mounted ahead of the per-IP /api limit
// below: the web app checks a session for every page and proxied call, all from its one address,
// so counting those checks there would halve the Users' budget and let a password guesser drain
// it. Failed sign-ins
// have their own per-account limit (signInThrottle.ts).
// Passkeys (#18) are tied to the configured web origin: its host name is the relying party ID
// and the origin itself the only one a passkey answer may come from.
mountAuthRoutes(app, {
  store: userStore,
  throttle: createSignInThrottle(),
  passkeys: openPasskeys(db, { relyingParty: relyingPartyFor(webOrigin()) }),
});
// Signing up (ADR-0021): with Sign-up mode Invite (#70), whoever opens an Admin's invite link
// chooses a username and password and becomes a User; with Open (#71), anyone at the sign-in page
// does, 5 an hour per client address (one address for everyone unless TRUST_PROXY=1, above) up to
// the Admin's maximum number of Users. Beside the auth API, for the same reasons.
const inviteStore = openInviteStore(db);
mountSignUpRoutes(app, {
  store: userStore,
  invites: inviteStore,
  startUsersData: (user) => startUsersData(db, user.id),
});

// No API key here by design (market.ts routes proxy free, keyless public data),
// but still bounded per-IP: unlike /api/ai and /api/portfolios, an unauthenticated
// caller could otherwise repeat the multi-provider fan-out in market.ts (up to
// hundreds of outbound calls per request — see getQuotes) fast enough to get
// this deployment's IP rate-limited or banned by Nasdaq/Yahoo/Stooq/SEC.
app.use("/api", rateLimit({ windowMs: 60_000, max: 240 }), marketRouter);
// Valuation history from the stored Daily Valuations (ADR-0020, #56), for the Accounts page's
// chart, behind the API key like the rest of /api/portfolios below.
app.use(
  "/api/portfolios/valuations",
  requireApiKey,
  valuationsRouter({
    portfolios: usersPortfolios,
    // The day each Portfolio's first Positions Import landed (#103), which the chart marks.
    marks: (userId) => livePositionsImport().importMarks(userId),
    // Rebuild history (#57) on the Accounts page.
    rebuild: (id, today) => rebuildHistory(id, today, liveBackfillDeps()),
  })
);
// Portfolio data and the paid AI endpoint require a shared secret; see auth.ts.
app.use("/api/portfolios", requireApiKey, portfolioRouter);
app.use("/api/portfolios", requireApiKey, pendingActionsRouter);
// A User's Pending Actions that are no Portfolio's: SET_SETTING (#222).
app.use("/api/pending-actions", requireApiKey, settingPendingActionsRouter);
app.use("/api/portfolios", requireApiKey, ordersRouter);
// Pending Orders the AI assistant proposed, for the user to confirm or reject (ADR-0011, eodgooch/OpenTerminal#202).
app.use("/api/pending-orders", requireApiKey, pendingOrdersRouter);
// The Brokers Plugins registered (ADR-0011, eodgooch/OpenTerminal#196), for linking an account as a Linked Portfolio.
app.use("/api/brokers", requireApiKey, brokersRouter);
app.use("/api/memory", requireApiKey, memoryRouter);
app.use("/api/audit-log", requireApiKey, auditLogRouter);
// Settings (ADR-0010, eodgooch/OpenTerminal#171): read and update the UI-editable Settings, behind X-Api-Key.
// Secrets are write-only; see routes/settings.ts.
mountSettingsRoutes(app);
// Each User's ChatGPT device-code sign-in for their own LLM Provider (#69), mounted below.
const deviceCodeSignIns = eachUsersDeviceCodeSignIn();
// Settings › Users (ADR-0021, #67): an Admin adds, disables, deletes, promotes and demotes Users,
// and resets their passwords. A new User starts with a "Main" Portfolio; a deleted one's data goes
// with them (usersData.ts).
// Its invite links (#70), ahead of the rest of /api/users.
mountInviteRoutes(app, { invites: inviteStore });
mountUserRoutes(app, {
  store: userStore,
  startUsersData: (user) => startUsersData(db, user.id),
  deleteUsersRows: (userId) => deleteUsersRows(db, userId),
  afterUserDeleted: (userId) => {
    afterUserDeleted(userId);
    deviceCodeSignIns.forget(userId);
  },
});
// Settings › Profile's API Tokens (#68): each User makes, lists and revokes their own, from the web app only.
mountApiTokenRoutes(app, apiTokenStore);
// Markers (ADR-0010, eodgooch/OpenTerminal#174): setup.completedAt, which decides whether the Setup Wizard
// shows. Kept on the server, one set per User (#63), so a new browser doesn't start onboarding again.
mountMarkerRoutes(app);
// Drawings (#160): each User's trend lines, horizontal lines and the rest, per symbol, kept here
// beside their Workspace so every chart of the symbol, on any device, shows the same ones.
// Price Alerts (#165, ADR-0028): each User's alerts on a price or on a line Drawing (#166), kept
// here and checked by the job started below, and the notices of those that fired. A deleted
// Drawing's alerts go with it, or are kept on the price.
const drawingStore = openDrawingStore(db);
const priceAlertStore = openPriceAlertStore(db);
mountDrawingRoutes(app, drawingStore, priceAlertStore);
// Each User's saved screens (#203), run after each close by the job started below.
const savedScreenStore = openSavedScreenStore(db);
// Deleting a Watchlist deletes its Watchlist alerts (#201) and the saved screens on it (#203).
mountWatchlistRoutes(app, watchlistStore, {
  watchlistDeleted: (userId, id) => {
    savedScreenStore.watchlistDeleted(userId, id);
    return priceAlertStore.watchlistDeleted(userId, id);
  },
});
// A Spread (#211) is watched at all hours only when every symbol in it is crypto.
const watchedAllHours = (symbol: string) => spreadAllHours(symbol, (ticker) => CRYPTO_SYMBOLS.has(ticker));
mountPriceAlertRoutes(app, {
  store: priceAlertStore,
  allHours: watchedAllHours,
  drawing: drawingStore.get,
  watchlist: watchlistStore.get,
  indicators: indicatorRegistry,
});
// The Screener (#202, ADR-0029): a condition list in the Price Alerts' model, run on demand over a
// Watchlist or the S&P 500 on 1D Price Bars from stored history, and saved (#203). See routes/screens.ts.
mountScreenRoutes(app, { watchlist: watchlistStore.get, indicators: indicatorRegistry, saved: savedScreenStore });
// Indicator templates (#208): each User's named sets of a chart's Indicators, applied to any chart.
mountIndicatorTemplateRoutes(app, openIndicatorTemplateStore(db), indicatorRegistry);
// The Backtest (#204, ADR-0029): entry and exit rules in the same condition model, run over a
// symbol's stored 1D Price Bars in a range. See routes/backtests.ts.
mountBacktestRoutes(app, { indicators: indicatorRegistry });
// Chart Overlays (#164, ADR-0028): earnings, insider and Congress trades and each Plugin's events,
// marked on the chart at their time.
mountChartOverlayRoutes(app, chartOverlayRegistry);
// Provider Sign-in (ADR-0014, eodgooch/OpenTerminal#237): sign in to openai-codex with a ChatGPT device code. The
// tokens stay on the server, each User's their own (#69); see routes/providerSignIn.ts.
mountProviderSignInRoutes(app, deviceCodeSignIns.flowFor);
// A chat-attached image persisted to disk under DATA_DIR/images (eodgooch/OpenTerminal#30), served back by
// its content-addressed id. No dedicated rate limit (unlike /api/ai's stricter one) --
// a single conversation turn touches at most MAX_LIVE_IMAGE_TURNS (imageHistoryCap.ts)
// live images, so normal use never approaches the cost /api/ai's limit guards against.
app.use("/api/images", requireApiKey, imagesRouter);
// Plugins (ADR-0008, eodgooch/OpenTerminal#145): each configured plugin's server entry registers its AI tools
// (after the built-ins) and its router, mounted at /api/plugins/<id> behind requireApiKey.
// Loaded before listen() so the first chat request already sees every plugin tool. With no
// plugins configured this registers and mounts nothing; a bad plugin is skipped with one
// log line instead of stopping the server. Every listed plugin is loaded, and each request
// is gated on its plugin.<id>.enabled Setting (ADR-0010, eodgooch/OpenTerminal#176): the Plugins page switches
// one off or on at /api/settings/plugins, with no restart.
const plugins = await loadConfiguredServerPlugins();
mountPluginRoutes(app, plugins.router);
mountPluginSettingsRoutes(app, plugins.loaded);
// The AI assistant's get_settings reads the same Plugins' items (#220).
setInstalledPlugins(plugins.loaded);

// Unauthenticated, like /api/status: which commit is running (eodgooch/OpenTerminal#164), so a container that
// was restarted but not rebuilt shows up as a stale SHA.
app.get("/api/version", versionHandler(buildInfo));

app.get("/api/status", (_req, res) => {
  res.json({
    ok: true,
    time: new Date().toISOString(),
    providers: allStats(),
    // The server's LLM Provider, the first Admin's (#69); a User's own is GET /api/settings/ai.
    ai: isAiAvailable(FIRST_ADMIN_ID),
  });
});

// Localhost-only unless API_HOST says otherwise; see apiListenAddress.
const { host: HOST, port: PORT } = apiListenAddress();
app.listen(PORT, HOST, () => {
  console.log(
    `El Dorado API ${buildInfo.sha} (built ${buildInfo.builtAt ?? "unknown"}) listening on http://${HOST}:${PORT}`
  );
});

// Issue eodgooch/OpenTerminal#91: runs eodgooch/OpenTerminal#3/eodgooch/OpenTerminal#90's universe scan once a day, shortly after market
// open, so the dashboard panel reflects a scheduled run's results without
// requiring a manual "Scan now" click. See scheduler.ts for the scheduling
// logic and universeScanCache.ts for where its results are read from (the
// new keyless GET /api/credit-spread-candidates/latest route).
startDailyUniverseScan();

// Issue eodgooch/OpenTerminal#94: re-evaluates every open Credit Spread Position once an hour
// during market hours, plus once more shortly after close, reusing eodgooch/OpenTerminal#91's
// scheduling infrastructure. Server-only for now: see scheduler.ts and
// managementEvalCache.ts for the scheduling/caching logic -- no HTTP route
// reads this cache yet, since eodgooch/OpenTerminal#93's PortfolioWidget already fetches each
// open credit spread's evaluation live on mount (30s refetchInterval),
// which is always at least as fresh as this hourly cache.
startManagementEvalScheduler();

// Issue eodgooch/OpenTerminal#112: runs eodgooch/OpenTerminal#111's congress-trades daily sync once a day so new
// disclosures get picked up without a manual trigger. No market-hours gate
// (unlike the two schedulers above) -- see scheduler.ts's
// shouldRunCongressTradesSync for why. Per eodgooch/OpenTerminal#131/ADR-0007, the Senate side of
// this daily run tries Bargo first, falling back to the direct senateefd.ts
// scraper -- see congressTradesIngest.ts's dailyCongressTradesSync. See
// congressTradesSyncCache.ts for where a failed run's status is recorded
// (no HTTP route reads it yet, since eodgooch/OpenTerminal#112 is server-only).
startCongressTradesSync();

// Issue eodgooch/OpenTerminal#197: keeps every Linked Portfolio's Transactions up to date with its Broker's fills.
// Its first round catches up on the fills made while the server was down; after that it takes
// live fills from a Broker's update stream, or polls a Broker that has none. See
// linkedPortfolioFills.ts.
startFillImports(brokerRegistry);

// #165: checks every User's active Price Alerts against live quotes every few seconds, through the
// Market Data Source order, so they fire with no browser open; each that fires is kept as a notice
// for the app and sent by the User's ntfy and Telegram, and to the alert's webhook (#197). See
// priceAlerts/job.ts.
startPriceAlertChecks({
  store: priceAlertStore,
  drawing: drawingStore.get,
  // #201: a Watchlist alert watches its list as it is at each check.
  watchlist: watchlistStore.get,
  quotes: (symbols) => getQuotesBySymbol(symbols, { lastKnown: false }),
  allHours: watchedAllHours,
  channels: userChannels,
  deliver: (configs, delivery) => deliver(configs, delivery),
  // #197: an alert's own webhook, tried a few times past the round.
  sendWebhook: (webhook, payload) => sendWebhook(webhook, payload),
  // #171: alerts on an Indicator read the chart's bars and the same calculation.
  indicators: { registry: indicatorRegistry, readHistory: liveHistory },
});

// ADR-0020, #56: each trading day at 16:30 ET (30 minutes after an early close), brings daily Price
// Bars up to date for every held and watched symbol and stores a Daily Valuation of every
// Portfolio, retrying one it couldn't value a few times that evening. See dailyValuationJob.ts.
startDailyValuations(liveDailyValuationDeps(watchlistStore));
// #57: the trading days the job missed while the server was down are backfilled for manual
// Portfolios, in the background; Linked Portfolios keep a gap. See dailyValuationBackfill.ts.
// ADR-0025: options that expired while the server was down are settled first, so the missed
// days are backfilled without them. See optionExpiry.ts.
void settleMissedExpirations().then(() => fillMissedValuations(liveBackfillDeps()));

// #195: after each close, snapshots the Options Levels of every symbol on any User's Watchlists
// for each User whose lists hold it, which the chart draws as past days behind the live levels.
// A day the server missed stays a gap. See optionsLevels/snapshotJob.ts.
startOptionsLevelsSnapshots(liveSnapshotDeps(watchlistStore));
// #203: an hour after each close, runs every saved screen set to run after the close and
// delivers the symbols that newly match, as a notice in the app and by the User's ntfy and
// Telegram. See screener/savedScreenJob.ts.
startSavedScreenRuns(
  liveSavedScreenDeps(db, { saved: savedScreenStore, notices: priceAlertStore, watchlist: watchlistStore.get, indicators: indicatorRegistry })
);
