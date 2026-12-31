// Trade Grants (Plugin API 1.2.0, ADR-0011, eodgooch/OpenTerminal#203): the trading API a Plugin gets when its server
// entry calls declareTrading(). A Plugin never gets a Broker: every call goes through the core
// order path (orders.ts) with the Plugin as its cause, exactly as the user's own orders do, and
// orders.ts asks this module's `admit` check first on every call, before the Trading Switch:
// the Plugin must have finished loading, be switched on and hold a Trade Grant, each read fresh,
// so a grant revoked on the Plugins page (or the Plugin switched off) stops its very next call.
//
// A Plugin is the server's, but a Trade Grant is a User's (ADR-0021, #63): a call on a Portfolio
// is let in only with a grant from the User whose Portfolio it is, and the Plugin sees only the
// Linked Portfolios of the Users who have given it one.
//
// orders.ts (and with it terminal.db) is imported only when a call is made, so loading plugins
// never opens the database by itself.
import type {
  PluginLinkedPortfolio,
  PluginOpenOrdersResult,
  PluginTradingApi,
  PluginTradingOrderResult,
  PluginTradingPreviewResult,
  PluginTradingRefusal,
} from "@crimsoncowlabs/el-dorado-plugin-api";
import { getTradeGrant, usersGrantingTrade } from "../config.js";
import type { AdmitRefusal, OrderCause, OrderRefusal } from "../orders.js";
import type { BrokerRegistry } from "./brokers.js";

/** What the trading API needs to know about its Plugin, asked on every call. */
export interface TradingPluginState {
  pluginId: string;
  /** False until the Plugin's entry has run and its registrations landed. */
  loaded: () => boolean;
  /** Whether the Plugin is switched on right now. */
  enabled: () => boolean;
}

/** Whether the Plugin is loaded and switched on, so it may trade for whoever has given it a grant. */
function pluginReady(state: TradingPluginState): AdmitRefusal | null {
  const { pluginId } = state;
  if (!state.loaded()) return { reason: "no_trade_grant", error: `the Plugin "${pluginId}" didn't load, so it can't trade` };
  if (!state.enabled()) return { reason: "plugin_off", error: `the Plugin "${pluginId}" is switched off, so it can't trade` };
  return null;
}

const noGrant = (pluginId: string): AdmitRefusal => ({
  reason: "no_trade_grant",
  error: `the Plugin "${pluginId}" has no Trade Grant: the User whose Portfolio it is grants one on its Broker's item in Settings`,
});

/** Whether the Plugin may trade on one of `userId`'s Portfolios right now, or why not. */
export function admitPlugin(state: TradingPluginState, userId: number): AdmitRefusal | null {
  return pluginReady(state) ?? (getTradeGrant(userId, state.pluginId) ? null : noGrant(state.pluginId));
}

/** A core order result as a Plugin sees it: a refusal without its HTTP status. */
function forPlugin<T extends { ok: true }>(result: T | OrderRefusal): T | PluginTradingRefusal {
  return result.ok ? result : { ok: false, reason: result.reason, error: result.error };
}

/** The trading API for one Plugin, reaching Brokers only through `brokers` and the core order path. */
export function createPluginTradingApi(state: TradingPluginState, brokers: BrokerRegistry): PluginTradingApi {
  const cause: OrderCause = { kind: "plugin", pluginId: state.pluginId };
  const options = { admit: (userId: number) => admitPlugin(state, userId) };
  const orders = () => import("../orders.js");
  return {
    async linkedPortfolios() {
      const refusal = pluginReady(state);
      if (refusal) return { ok: false, ...refusal };
      const granting = usersGrantingTrade(state.pluginId);
      if (granting.length === 0) return { ok: false, ...noGrant(state.pluginId) };
      const { listLinkedPortfolios } = await import("../linkedPortfolios.js");
      const portfolios: PluginLinkedPortfolio[] = listLinkedPortfolios(brokers, granting).map(({ id, name, link }) => ({
        id,
        name,
        brokerId: link.brokerId,
        accountId: link.accountId,
        accountName: link.accountName,
        environment: link.environment,
        brokerAvailable: link.brokerAvailable,
      }));
      return { ok: true, portfolios };
    },
    async openOrders(portfolioId): Promise<PluginOpenOrdersResult> {
      return forPlugin(await (await orders()).listOpenOrders(brokers, portfolioId, options));
    },
    async previewOrder({ portfolioId, order, replaces }): Promise<PluginTradingPreviewResult> {
      return forPlugin(await (await orders()).previewOrder(brokers, { portfolioId, order, cause, replaces }, options));
    },
    async placeOrder({ portfolioId, clientOrderId, order }): Promise<PluginTradingOrderResult> {
      return forPlugin(await (await orders()).placeOrder(brokers, { portfolioId, clientOrderId, order, cause }, options));
    },
    async replaceOrder({ portfolioId, orderId, clientOrderId, order }): Promise<PluginTradingOrderResult> {
      return forPlugin(
        await (await orders()).replaceOrder(brokers, { portfolioId, brokerOrderId: orderId, clientOrderId, order, cause }, options)
      );
    },
    async cancelOrder({ portfolioId, orderId }): Promise<PluginTradingOrderResult> {
      return forPlugin(await (await orders()).cancelOrder(brokers, { portfolioId, brokerOrderId: orderId, cause }, options));
    },
  };
}
