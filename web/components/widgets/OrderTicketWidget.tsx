"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { ApiError, apiGet, apiPost, fmt } from "../../lib/api";
import type { BrokerSummary, Portfolio } from "../../lib/linkedPortfolio";
import BrokerPluginLink from "./BrokerPluginLink";
import TradingSwitchLink from "./TradingSwitchLink";
import {
  acknowledgementOf,
  addLeg,
  awaitsAcknowledgement,
  buildMultiLegOrder,
  buildOrder,
  beyondCore,
  canPlace,
  CORE_ONLY,
  unofferedType,
  effectiveSessions,
  EMPTY_MULTI_LEG_TICKET,
  EMPTY_TICKET,
  environmentLabel,
  maxLegsOf,
  multiLegOffered,
  needsLimitPrice,
  needsStopPrice,
  offeredChoices,
  orderablePortfolios,
  ORDER_TYPE_LABELS,
  refusedWarnings,
  removeLeg,
  sessionsKey,
  sessionsLabel,
  sessionsOffered,
  sessionsWarning,
  TIME_IN_FORCE_LABELS,
  tradingSwitchOff,
  viewOnlyNotice,
  withDeclaredSessions,
  withRefusedWarnings,
  type BrokerLimits,
  type LegForm,
  type MultiLegForm,
  type OrderPreviewResponse,
  type OrderTicketForm,
  type PreviewedOrder,
  type TicketOrder,
  type TimeInForce,
} from "../../lib/orderTicket";
import type { AnsweredOrder } from "../../lib/orderStatus";
import { SETTINGS_QUERY_KEY, type SettingsResponse } from "../../lib/settingsForm";
import MarketSessionStatus from "../MarketSessionStatus";
import OptionsSessionStatus from "../OptionsSessionStatus";
import OrderAnswer, { PreviewNotes } from "./OrderAnswer";

type PlacedOrder = { environment: string; order: AnsweredOrder & { clientOrderId: string } };

/**
 * An Order Preview's warnings, with the box a person ticks to say they've read them (#26). Any
 * warning stops the order: the server sends it only with an acknowledgement of exactly these
 * warnings, so the order ticket, the open-orders replace view and Pending Orders keep their send
 * button off until the box is ticked. Nothing at all when the preview has no warnings.
 */
export function PreviewWarnings({
  previewed,
  onAcknowledge,
}: {
  previewed: PreviewedOrder<unknown>;
  onAcknowledge: (acknowledged: boolean) => void;
}) {
  const { warnings } = previewed.response.preview;
  if (warnings.length === 0) return null;
  return (
    <div data-testid="preview-warnings">
      {warnings.map((w, i) => (
        <div key={i} className="down">⚠ {w}</div>
      ))}
      <label className="flex gap-1 items-center">
        <input
          type="checkbox"
          data-testid="acknowledge-warnings"
          checked={previewed.acknowledged === true}
          onChange={(e) => onAcknowledge(e.target.checked)}
        />
        I&apos;ve read these warnings
      </label>
      {awaitsAcknowledgement(previewed) && <div className="dim">The Broker warns about this order: read the warnings and tick the box to send it.</div>}
    </div>
  );
}

/** Whether the order is no longer the one previewed, or its preview went stale: whatever the warnings say. */
export const previewOutdated = <O,>(order: O | null, previewed: PreviewedOrder<O>, portfolioId: number, now: Date) =>
  !canPlace(order, { ...previewed, acknowledged: true }, portfolioId, now);

/**
 * The multi-leg ticket's fields (eodgooch/OpenTerminal#201): the underlying, 2 to `maxLegs` option Legs (each with
 * its side, option and contracts), and one net limit price that is a debit or a credit.
 */
export function MultiLegFields({
  form,
  maxLegs,
  timeInForce,
  onChange,
}: {
  form: MultiLegForm;
  maxLegs: number;
  timeInForce: readonly TimeInForce[];
  onChange: (next: MultiLegForm) => void;
}) {
  const editLeg = (index: number, patch: Partial<LegForm>) => onChange({ ...form, legs: form.legs.map((l, i) => (i === index ? { ...l, ...patch } : l)) });
  return (
    <div className="flex flex-col gap-1" data-testid="multi-leg-fields">
      <div className="flex gap-1 items-center flex-wrap">
        <input placeholder="Underlying" value={form.symbol} onChange={(e) => onChange({ ...form, symbol: e.target.value })} className="w-20 px-1" />
        <span className="dim">
          {form.legs.length} of at most {maxLegs} Legs
        </span>
        <OptionsSessionStatus underlying={form.symbol} />
      </div>
      {form.legs.map((leg, i) => (
        <div key={i} className="flex gap-1 items-center flex-wrap" data-testid="order-leg">
          <span className="dim">Leg {i + 1}</span>
          <select value={leg.side} onChange={(e) => editLeg(i, { side: e.target.value as LegForm["side"] })}>
            <option value="BUY">Buy</option>
            <option value="SELL">Sell</option>
          </select>
          <input placeholder="Contracts" value={leg.quantity} onChange={(e) => editLeg(i, { quantity: e.target.value })} className="w-16 px-1" />
          <select value={leg.optionType} onChange={(e) => editLeg(i, { optionType: e.target.value as LegForm["optionType"] })}>
            <option value="CALL">Call</option>
            <option value="PUT">Put</option>
          </select>
          <input placeholder="Strike" value={leg.strike} onChange={(e) => editLeg(i, { strike: e.target.value })} className="w-20 px-1" />
          <input type="date" value={leg.expiration} onChange={(e) => editLeg(i, { expiration: e.target.value })} className="px-1" />
          {form.legs.length > 2 && (
            <button className="term-btn" type="button" data-testid="remove-leg" onClick={() => onChange(removeLeg(form, i))}>
              ✕
            </button>
          )}
        </div>
      ))}
      <div className="flex gap-1 items-center flex-wrap">
        <button className="term-btn" type="button" data-testid="add-leg" disabled={form.legs.length >= maxLegs} onClick={() => onChange(addLeg(form, maxLegs))}>
          + LEG
        </button>
        <span className="dim">Net limit</span>
        <input placeholder="Net price" value={form.limitPrice} onChange={(e) => onChange({ ...form, limitPrice: e.target.value })} className="w-20 px-1" />
        <select value={form.priceEffect} onChange={(e) => onChange({ ...form, priceEffect: e.target.value as MultiLegForm["priceEffect"] })}>
          <option value="debit">Debit</option>
          <option value="credit">Credit</option>
        </select>
        <select value={form.timeInForce} onChange={(e) => onChange({ ...form, timeInForce: e.target.value as TimeInForce })}>
          {timeInForce.map((t) => (
            <option key={t} value={t}>{TIME_IN_FORCE_LABELS[t]}</option>
          ))}
        </select>
      </div>
    </div>
  );
}

/**
 * The single-leg ticket's fields (eodgooch/OpenTerminal#199): an equity or option Leg, the order type with the prices
 * it needs, and the time-in-force, offering only the `choices` the Broker declared. Also how a
 * Pending Order is edited (eodgooch/OpenTerminal#202).
 */
export function SingleLegFields({
  form,
  choices,
  onChange: edit,
}: {
  form: OrderTicketForm;
  choices: ReturnType<typeof offeredChoices>;
  onChange: (patch: Partial<OrderTicketForm>) => void;
}) {
  // Order sessions (ADR-0013, eodgooch/OpenTerminal#220): offered only when the Broker declared more than core, for an
  // equity limit order, with a fixed warning whenever they go beyond core. A set the order would
  // carry but the choice can't show (a Pending Order's, before its Broker's limits arrive or when
  // they don't declare it) is shown as it stands, never hidden.
  const sessions = effectiveSessions(form);
  const declared = choices.sessions.some((set) => sessionsKey(set) === sessionsKey(sessions));
  const offerSessions = sessionsOffered(choices, form) && declared;
  const warning = sessionsWarning(sessions);
  return (
    <>
      <div className="flex gap-1 items-center flex-wrap">
        <select value={form.instrumentType} onChange={(e) => edit({ instrumentType: e.target.value as OrderTicketForm["instrumentType"] })}>
          {choices.instrumentTypes.map((t) => (
            <option key={t} value={t}>{t === "EQUITY" ? "Equity" : "Option"}</option>
          ))}
        </select>
        <input placeholder="Symbol" value={form.symbol} onChange={(e) => edit({ symbol: e.target.value })} className="w-20 px-1" />
        <select value={form.side} onChange={(e) => edit({ side: e.target.value as OrderTicketForm["side"] })}>
          <option value="BUY">Buy</option>
          <option value="SELL">Sell</option>
        </select>
        <input placeholder={form.instrumentType === "OPTION" ? "Contracts" : "Shares"} value={form.quantity} onChange={(e) => edit({ quantity: e.target.value })} className="w-20 px-1" />
      </div>

      {form.instrumentType === "OPTION" && (
        <div className="flex gap-1 items-center flex-wrap">
          <select value={form.optionType} onChange={(e) => edit({ optionType: e.target.value as OrderTicketForm["optionType"] })}>
            <option value="CALL">Call</option>
            <option value="PUT">Put</option>
          </select>
          <input placeholder="Strike" value={form.strike} onChange={(e) => edit({ strike: e.target.value })} className="w-20 px-1" />
          <input type="date" value={form.expiration} onChange={(e) => edit({ expiration: e.target.value })} className="px-1" />
          <OptionsSessionStatus underlying={form.symbol} />
        </div>
      )}

      <div className="flex gap-1 items-center flex-wrap">
        <select value={form.type} onChange={(e) => edit({ type: e.target.value as OrderTicketForm["type"] })}>
          {choices.orderTypes.map((t) => (
            <option key={t} value={t}>{ORDER_TYPE_LABELS[t]}</option>
          ))}
        </select>
        {needsStopPrice(form.type) && (
          <input placeholder="Stop price" value={form.stopPrice} onChange={(e) => edit({ stopPrice: e.target.value })} className="w-24 px-1" />
        )}
        {needsLimitPrice(form.type) && (
          <input placeholder="Limit price" value={form.limitPrice} onChange={(e) => edit({ limitPrice: e.target.value })} className="w-24 px-1" />
        )}
        <select value={form.timeInForce} onChange={(e) => edit({ timeInForce: e.target.value as OrderTicketForm["timeInForce"] })}>
          {choices.timeInForce.map((t) => (
            <option key={t} value={t}>{TIME_IN_FORCE_LABELS[t]}</option>
          ))}
        </select>
      </div>

      {form.instrumentType === "EQUITY" && (
        <div className="flex gap-1 items-center flex-wrap">
          <MarketSessionStatus />
          {!offerSessions && beyondCore(sessions) && (
            <span className="amber" data-testid="order-sessions-fixed">
              Sessions: {sessionsLabel(sessions)}
            </span>
          )}
          {offerSessions && (
            <>
              <span className="dim">Sessions</span>
              <select
                data-testid="order-sessions"
                value={sessionsKey(form.sessions)}
                onChange={(e) => edit({ sessions: choices.sessions.find((set) => sessionsKey(set) === e.target.value) ?? CORE_ONLY })}
              >
                {choices.sessions.map((set) => (
                  <option key={sessionsKey(set)} value={sessionsKey(set)}>{sessionsLabel(set)}</option>
                ))}
              </select>
            </>
          )}
        </div>
      )}
      {warning && (
        <div className="amber" data-testid="sessions-warning">⚠ {warning}</div>
      )}
    </>
  );
}

/**
 * The order ticket (ADR-0011, eodgooch/OpenTerminal#199): a single-leg equity or option order, or a multi-leg option
 * order at a net debit or credit (eodgooch/OpenTerminal#201), against one Linked Portfolio, through whichever Broker
 * owns it. A multi-leg order is offered only when the Broker declares it takes one, and never
 * with more Legs than it declares; it is previewed and placed as one order. The portfolio's
 * Order Environment is always on show. PLACE is enabled only for the exact order last previewed, while that Order Preview is
 * fresh; the server checks all of this again (the Trading Switch, the Broker being available,
 * its limits, the preview) and gives the order its Client Order ID, so this widget is only one
 * caller of the core's order path.
 */
export default function OrderTicketWidget() {
  return <OrderTicket />;
}

/**
 * The order ticket's form, as the Order Ticket widget shows it and as a chart opens it filled in
 * with an order at a price (#215): `initial` is its fields to start with. With `askPortfolio`, a
 * User with more than one Linked Portfolio picks the one the order goes to before it can be
 * previewed; none is picked for them. Either way the order is previewed and placed only from here,
 * through the same routes.
 */
export function OrderTicket({ initial = EMPTY_TICKET, askPortfolio = false }: { initial?: OrderTicketForm; askPortfolio?: boolean }) {
  const qc = useQueryClient();
  const [portfolioId, setPortfolioId] = useState<number | null>(null);
  const [form, setForm] = useState<OrderTicketForm>(initial);
  const [mode, setMode] = useState<"single" | "multi">("single");
  const [multiForm, setMultiForm] = useState<MultiLegForm>(EMPTY_MULTI_LEG_TICKET);
  const [previewed, setPreviewed] = useState<PreviewedOrder | null>(null);
  const [placed, setPlaced] = useState<PlacedOrder | null>(null);
  const [now, setNow] = useState(() => new Date());

  const { data: portfolios = [] } = useQuery({ queryKey: ["portfolios"], queryFn: () => apiGet<Portfolio[]>("/api/portfolios") });
  const { data: brokers = [] } = useQuery({
    queryKey: ["brokers"],
    queryFn: () => apiGet<Array<BrokerSummary & { limits?: BrokerLimits }>>("/api/brokers"),
  });
  const { data: settings } = useQuery({ queryKey: SETTINGS_QUERY_KEY, queryFn: () => apiGet<SettingsResponse>("/api/settings") });

  const linked = orderablePortfolios(portfolios, brokers);
  // Asked to, the User picks among several; one alone is the one.
  const target = linked.find((p) => p.id === portfolioId) ?? (askPortfolio && linked.length > 1 ? undefined : linked[0]);
  const broker = target ? brokers.find((b) => b.id === target.link.brokerId) : undefined;
  const choices = offeredChoices(broker?.limits);
  const maxLegs = maxLegsOf(broker?.limits);
  const multiOffered = multiLegOffered(broker?.limits);
  const multi = mode === "multi" && multiOffered;
  const singleForm = withDeclaredSessions(form, choices);
  const built = multi ? buildMultiLegOrder(multiForm, maxLegs) : unofferedType(singleForm, choices) ?? buildOrder(singleForm);
  const order = "order" in built ? built.order : null;
  const tradingOff = tradingSwitchOff(settings?.settings);
  const placeable = !!target && canPlace(order, previewed, target.id, now);

  // Re-rendered every second while a preview is showing, so PLACE turns off when it goes stale.
  useEffect(() => {
    if (!previewed) return;
    const timer = setInterval(() => setNow(new Date()), 1_000);
    return () => clearInterval(timer);
  }, [previewed]);

  const preview = useMutation({
    mutationFn: ({ id, order }: { id: number; order: TicketOrder }) =>
      apiPost<OrderPreviewResponse>(`/api/portfolios/${id}/orders/preview`, { order }).then((response) => ({ id, order, response })),
    onSuccess: ({ id, order, response }) => {
      setPreviewed({ order, portfolioId: id, response });
      setPlaced(null);
      setNow(new Date());
    },
  });
  const place = useMutation({
    mutationFn: ({ id, order, clientOrderId, acknowledgedWarnings }: { id: number; order: TicketOrder; clientOrderId: string; acknowledgedWarnings?: string[] }) =>
      apiPost<PlacedOrder>(`/api/portfolios/${id}/orders`, { clientOrderId, order, acknowledgedWarnings }),
    onSuccess: (result, { id }) => {
      setPlaced(result);
      setPreviewed(null);
      for (const key of ["positions", "balances", "transactions", "open-orders"]) void qc.invalidateQueries({ queryKey: [key, id] });
    },
    // A failed send may have reached the Broker: it can be sent again, with the same Client Order ID.
    // Only a failed send (502) may have reached it; a refusal never left the server. A refusal
    // for warnings not acknowledged (#26) shows the server's warnings, to be read and ticked again.
    onError: (err) => {
      if (err instanceof ApiError && err.status === 502) setPreviewed((p) => (p ? { ...p, sent: true } : p));
      const warnings = refusedWarnings(err);
      if (warnings) setPreviewed((p) => (p ? withRefusedWarnings(p, warnings) : p));
    },
  });

  const edit = (patch: Partial<OrderTicketForm>) => {
    setForm((f) => ({ ...f, ...patch }));
    place.reset();
  };
  const editMulti = (next: MultiLegForm) => {
    setMultiForm(next);
    place.reset();
  };

  if (linked.length === 0) {
    return (
      <div className="p-2 dim" data-testid="order-ticket">
        {viewOnlyNotice(portfolios, brokers) ?? "Orders go to a Linked Portfolio. Link a Broker account in the Portfolio widget (LINK ACCOUNT) first."}
      </div>
    );
  }

  const production = target?.link.environment === "production";

  return (
    <form
      className="flex flex-col gap-1 p-1 text-xs"
      data-testid="order-ticket"
      onSubmit={(e) => {
        e.preventDefault();
        if (order && target) preview.mutate({ id: target.id, order });
      }}
    >
      <div className="flex gap-1 items-center flex-wrap">
        <span className="dim">Portfolio</span>
        <select
          aria-label="Portfolio"
          value={target?.id ?? ""}
          onChange={(e) => {
            setPortfolioId(Number(e.target.value));
            setPreviewed(null);
          }}
        >
          {!target && (
            <option value="" disabled>
              Pick a Linked Portfolio
            </option>
          )}
          {linked.map((p) => (
            <option key={p.id} value={p.id}>{p.name}</option>
          ))}
        </select>
        {target ? (
          <span className={production ? "down font-bold" : "up font-bold"} data-testid="order-environment">
            {environmentLabel(target.link.environment)}
          </span>
        ) : (
          <span className="amber" data-testid="order-pick-portfolio">
            Pick the Linked Portfolio this order goes to
          </span>
        )}
      </div>

      {tradingOff && (
        <div className="down" data-testid="trading-switch-off">
          The Trading Switch is off, so every order is blocked. Switch it on in <TradingSwitchLink />.
        </div>
      )}
      {target && !target.link.brokerAvailable && (
        <div className="down">
          BROKER UNAVAILABLE: its Plugin is switched off on the Plugins page, so this Linked Portfolio takes no orders.{" "}
          <BrokerPluginLink pluginId={target.link.brokerId} />
        </div>
      )}

      {multiOffered && (
        <div className="flex gap-1 items-center" data-testid="order-mode">
          {(["single", "multi"] as const).map((m) => (
            <button
              key={m}
              type="button"
              className={`term-btn${mode === m ? " font-bold" : " dim"}`}
              aria-pressed={mode === m}
              onClick={() => {
                setMode(m);
                setPreviewed(null);
                place.reset();
              }}
            >
              {m === "single" ? "SINGLE LEG" : "MULTI-LEG"}
            </button>
          ))}
        </div>
      )}

      {multi ? (
        <MultiLegFields form={multiForm} maxLegs={maxLegs} timeInForce={choices.timeInForce} onChange={editMulti} />
      ) : (
        <SingleLegFields form={singleForm} choices={choices} onChange={edit} />
      )}

      <div className="flex gap-1 items-center">
        <button className="term-btn" type="submit" disabled={!order || !target || tradingOff || preview.isPending}>
          PREVIEW
        </button>
        <button
          className="term-btn"
          type="button"
          data-testid="place-order"
          disabled={!placeable || tradingOff || place.isPending}
          onClick={() => {
            if (order && previewed && target && placeable) {
              place.mutate({ id: target.id, order, clientOrderId: previewed.response.clientOrderId, ...acknowledgementOf(previewed) });
            }
          }}
        >
          PLACE{production ? " (REAL MONEY)" : ""}
        </button>
        {"error" in built && (multi ? multiForm.symbol : form.symbol) !== "" && <span className="dim">{built.error}</span>}
      </div>

      {previewed && target && previewed.portfolioId === target.id && (
        <div className="border-t border-[var(--border)] pt-1" data-testid="order-preview">
          <div>
            Buying power effect: {fmt(previewed.response.preview.buyingPowerEffect)} · Fees: {fmt(previewed.response.preview.fees)}
          </div>
          <PreviewNotes notes={previewed.response.preview.notes} />
          <PreviewWarnings
            previewed={previewed}
            onAcknowledge={(acknowledged) => {
              setPreviewed((p) => (p ? { ...p, acknowledged } : p));
              place.reset();
            }}
          />
          {previewOutdated(order, previewed, target.id, now) && <div className="dim">The order changed or its preview went stale: preview it again to place it.</div>}
        </div>
      )}
      {preview.error && <div className="down">{(preview.error as Error).message}</div>}
      {place.error && <div className="down">{(place.error as Error).message}</div>}
      {placed && <OrderAnswer order={placed.order} environment={placed.environment} testId="order-placed" />}
    </form>
  );
}
