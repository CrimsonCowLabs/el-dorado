// Registers the core's own widgets. Imported for its side effect by every module that reads
// the registry (Workspace, Sidebar, Terminal), so the built-ins are in place before any of
// them render; ES modules run this file once however many import it.
//
// Built-ins go through registerWidget exactly as a Plugin's web entry will (ADR-0008, eodgooch/OpenTerminal#145),
// so a plugin widget is no different from these. Registration order is the add-widget menu
// order: keep it, and never rename a `type`, since it's stored in persisted workspaces.

import { APP_LABELS } from "@crimsoncowlabs/el-dorado-settings-catalogue/help";
import { registerWidget } from "../lib/widgetRegistry";
import QuoteWidget from "./widgets/QuoteWidget";
import ChartWidget from "./widgets/ChartWidget";
import WatchlistWidget from "./widgets/WatchlistWidget";
import NewsWidget from "./widgets/NewsWidget";
import HeatmapWidget from "./widgets/HeatmapWidget";
import ScreenerWidget from "./widgets/ScreenerWidget";
import CryptoWidget from "./widgets/CryptoWidget";
import MacroWidget from "./widgets/MacroWidget";
import OptionsWidget from "./widgets/OptionsWidget";
import PortfolioWidget from "./widgets/PortfolioWidget";
import CreditSpreadScanWidget from "./widgets/CreditSpreadScanWidget";
import AiWidget from "./widgets/AiWidget";
import CalendarWidget from "./widgets/CalendarWidget";
import InsiderWidget from "./widgets/InsiderWidget";
import TvWidget from "./widgets/TvWidget";
import RecapWidget from "./widgets/RecapWidget";
import MemoryWidget from "./widgets/MemoryWidget";
import PendingActionsWidget from "./widgets/PendingActionsWidget";
import AuditLogWidget from "./widgets/AuditLogWidget";
import CongressTradesWidget from "./widgets/CongressTradesWidget";
import OrderTicketWidget from "./widgets/OrderTicketWidget";
import OpenOrdersWidget from "./widgets/OpenOrdersWidget";
import PendingOrdersWidget from "./widgets/PendingOrdersWidget";
import PriceAlertsWidget from "./widgets/PriceAlertsWidget";
import TechnicalScreenerWidget from "./widgets/TechnicalScreenerWidget";
import BacktestWidget from "./widgets/BacktestWidget";

registerWidget({ type: "chart", title: "Chart", menuLabel: "CHART", shortcut: "1", component: ChartWidget, symbolAware: true, defaultSize: { w: 7, h: 12 } });
registerWidget({ type: "quote", title: "Quote", menuLabel: "QUOTE", shortcut: "2", component: QuoteWidget, symbolAware: true, defaultSize: { w: 5, h: 6 } });
registerWidget({ type: "news", title: "News", menuLabel: "NEWS", shortcut: "3", component: NewsWidget, symbolAware: true, defaultSize: { w: 5, h: 8 } });
registerWidget({ type: "screener", title: "Screener", menuLabel: "SCREENER", shortcut: "4", component: ScreenerWidget, symbolAware: false, defaultSize: { w: 12, h: 9 } });
registerWidget({ type: "heatmap", title: "Heatmap", menuLabel: "HEATMAP", shortcut: "5", component: HeatmapWidget, symbolAware: false, defaultSize: { w: 7, h: 10 } });
registerWidget({ type: "crypto", title: "Crypto", menuLabel: "CRYPTO", shortcut: "6", component: CryptoWidget, symbolAware: false, defaultSize: { w: 6, h: 9 } });
registerWidget({ type: "options", title: "Option Chain", menuLabel: "OPTIONS", shortcut: "7", component: OptionsWidget, symbolAware: true, defaultSize: { w: 12, h: 9 } });
registerWidget({ type: "portfolio", title: APP_LABELS.PORTFOLIO_WIDGET, menuLabel: APP_LABELS.PORTFOLIO_MENU, shortcut: "8", component: PortfolioWidget, symbolAware: false, defaultSize: { w: 7, h: 8 } });
registerWidget({ type: "ai", title: "AI Assistant", menuLabel: "AI ASSIST", shortcut: "9", component: AiWidget, symbolAware: false, defaultSize: { w: 5, h: 10 } });
registerWidget({ type: "pending-actions", title: "Pending Actions", menuLabel: "PENDING", component: PendingActionsWidget, symbolAware: false, defaultSize: { w: 6, h: 9 } });
registerWidget({ type: "watchlist", title: "Watchlist", menuLabel: "WATCHLIST", component: WatchlistWidget, symbolAware: false, defaultSize: { w: 4, h: 7 } });
registerWidget({ type: "macro", title: "Macro / Indexes", menuLabel: "MACRO", component: MacroWidget, symbolAware: false, defaultSize: { w: 5, h: 7 } });
registerWidget({ type: "calendar", title: "Calendar", menuLabel: "CALENDAR", component: CalendarWidget, symbolAware: false, defaultSize: { w: 12, h: 11 } });
registerWidget({ type: "insider", title: "Insider Transactions", menuLabel: "INSIDER", component: InsiderWidget, symbolAware: true, defaultSize: { w: 7, h: 9 } });
registerWidget({ type: "tv", title: "Live TV", menuLabel: "LIVE TV", component: TvWidget, symbolAware: false, defaultSize: { w: 6, h: 11 } });
registerWidget({ type: "recap", title: "Market Recap", menuLabel: "MARKET RECAP", component: RecapWidget, symbolAware: false, defaultSize: { w: 5, h: 12 } });
registerWidget({ type: "memory", title: "Memory", menuLabel: "MEMORY", component: MemoryWidget, symbolAware: false, defaultSize: { w: 5, h: 8 } });
registerWidget({ type: "audit-log", title: "Audit Log", menuLabel: "AUDIT LOG", component: AuditLogWidget, symbolAware: false, defaultSize: { w: 7, h: 10 } });
registerWidget({ type: "credit-spread-scan", title: "Credit Spread Scanner", menuLabel: "SPREAD SCANNER", component: CreditSpreadScanWidget, symbolAware: false, defaultSize: { w: 12, h: 10 } });
// Issue eodgooch/OpenTerminal#114: congress-trades is symbol-aware (a ticker-filtered mode alongside eodgooch/OpenTerminal#113's
// global-only feed), so it gets the SymbolTag/link-to-active-symbol title bar.
registerWidget({ type: "congress-trades", title: "Congress Trades", menuLabel: "CONGRESS TRADES", component: CongressTradesWidget, symbolAware: true, defaultSize: { w: 8, h: 10 } });
// The order ticket (ADR-0011, eodgooch/OpenTerminal#199): single-leg orders against a Linked Portfolio.
registerWidget({ type: "order-ticket", title: "Order Ticket", menuLabel: "ORDER TICKET", component: OrderTicketWidget, symbolAware: false, defaultSize: { w: 5, h: 9 } });
// Open orders (ADR-0011, eodgooch/OpenTerminal#200): a Linked Portfolio's working orders, replaced or cancelled.
registerWidget({ type: "open-orders", title: "Open Orders", menuLabel: "OPEN ORDERS", component: OpenOrdersWidget, symbolAware: false, defaultSize: { w: 7, h: 9 } });
// Pending Orders (ADR-0011, eodgooch/OpenTerminal#202): orders the AI assistant proposed, confirmed or rejected here.
registerWidget({ type: "pending-orders", title: "Pending Orders", menuLabel: "PENDING ORDERS", component: PendingOrdersWidget, symbolAware: false, defaultSize: { w: 7, h: 10 } });
// Price Alerts (#165): every alert the User's server checks, and the ones that fired.
registerWidget({ type: "price-alerts", title: "Price Alerts", menuLabel: "PRICE ALERTS", component: PriceAlertsWidget, symbolAware: false, defaultSize: { w: 6, h: 8 } });
// The Technical Screener (#202): a condition list in the Price Alerts' model, run on demand over a
// Watchlist or the S&P 500 on 1D Price Bars. Not the Screener above, TradingView's market scan.
registerWidget({ type: "technical-screener", title: "Technical Screener", menuLabel: "TECH SCREENER", component: TechnicalScreenerWidget, symbolAware: false, defaultSize: { w: 7, h: 10 } });
// The Backtest (#204): entry and exit rules in the same condition model, run over the symbol's
// stored 1D Price Bars, reporting its trades, summary figures and equity curve.
registerWidget({ type: "backtest", title: "Backtest", menuLabel: "BACKTEST", component: BacktestWidget, symbolAware: true, defaultSize: { w: 8, h: 14 } });
