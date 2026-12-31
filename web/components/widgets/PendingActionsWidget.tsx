"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { ApiError, apiGet, apiPost } from "../../lib/api";
import { parseCash } from "../../lib/accountBalances";
import { SETTINGS_QUERY_KEY } from "../../lib/settingsForm";

type Portfolio = { id: number; name: string };

export type PendingAction = {
  id: number;
  portfolio_id: number;
  operation: "ADD" | "EDIT" | "DELETE" | "SET_CASH" | "CLOSE_SPREAD";
  status: "pending" | "confirmed" | "rejected" | "applied" | "undone";
  transaction_id: number | null;
  payload: string;
  created_at: string;
  resolved_at: string | null;
};

// The payload JSON snapshot stored on the Pending Action — the proposed new
// fields for ADD/EDIT, or the current row's fields for DELETE (see
// server/src/llm/transactionTools.ts).
type TxPayload = {
  symbol: string;
  side: "BUY" | "SELL";
  quantity: number;
  price: number;
  executed_at: string;
  instrument_type: "EQUITY" | "OPTION";
  option_type: "CALL" | "PUT" | null;
  strike: number | null;
  expiration: string | null;
  /** The Credit Spread this Transaction is a Leg of (ADR-0004), kept when it is confirmed. */
  spread_id?: string | null;
};

// A CLOSE_SPREAD's payload (ADR-0022): the Spread Close proposed, one net debit per share for both
// Legs, and a snapshot of which spread it closes (see server/src/llm/transactionTools.ts).
type SpreadClosePayload = {
  spread_id: string;
  quantity: number;
  price: number;
  executed_at: string;
  symbol: string;
  option_type: "CALL" | "PUT" | null;
  expiration: string | null;
  short_strike: number;
  long_strike: number;
};

type Form = {
  symbol: string;
  side: string;
  quantity: string;
  price: string;
  executed_at: string;
  instrument_type: string;
  option_type: string;
  strike: string;
  expiration: string;
};

function formFromPayload(p: TxPayload): Form {
  return {
    symbol: p.symbol,
    side: p.side,
    quantity: String(p.quantity),
    price: String(p.price),
    executed_at: p.executed_at,
    instrument_type: p.instrument_type,
    option_type: p.option_type ?? "CALL",
    strike: p.strike !== null ? String(p.strike) : "",
    expiration: p.expiration ?? "",
  };
}

/**
 * A SET_CASH Pending Action (ADR-0019, #55): an AI-proposed Cash Balance, confirmed as it stands
 * or as changed here, or rejected. Nothing changes until it is confirmed.
 */
function CashProposalCard({ pa, pid }: { pa: PendingAction; pid: number }) {
  const qc = useQueryClient();
  const [cash, setCash] = useState(() => String((JSON.parse(pa.payload) as { cash: number }).cash));
  const amount = parseCash(cash);
  const valid = amount !== null;
  function invalidateAll() {
    qc.invalidateQueries({ queryKey: ["pending-actions", pid] });
    qc.invalidateQueries({ queryKey: ["portfolios"] });
    qc.invalidateQueries({ queryKey: ["portfolio-values"] });
  }
  const confirm = useMutation({
    mutationFn: () => apiPost(`/api/portfolios/${pid}/pending-actions/${pa.id}/confirm`, { cash: amount }),
    onSuccess: invalidateAll,
  });
  const reject = useMutation({
    mutationFn: () => apiPost(`/api/portfolios/${pid}/pending-actions/${pa.id}/reject`, {}),
    onSuccess: invalidateAll,
  });
  const busy = confirm.isPending || reject.isPending;
  return (
    <div className="border-b border-[var(--border)] p-2 space-y-1">
      <div className="flex items-center gap-2 text-[11px]">
        <span className="amber font-bold">SET CASH</span>
        <span className="dim">proposed {new Date(pa.created_at).toLocaleString()}</span>
      </div>
      <div className="flex gap-1 items-center">
        <span className="dim">Cash Balance $</span>
        <input className="w-28" aria-label="Proposed Cash Balance" value={cash} onChange={(e) => setCash(e.target.value)} />
      </div>
      <div className="flex gap-2 items-center">
        <button className="term-btn" disabled={busy || !valid} onClick={() => confirm.mutate()}>
          CONFIRM
        </button>
        <button className="term-btn hover:text-[var(--down)]" disabled={busy} onClick={() => reject.mutate()}>
          REJECT
        </button>
        {confirm.error && <span className="down text-[11px]">{(confirm.error as Error).message}</span>}
        {reject.error && <span className="down text-[11px]">{(reject.error as Error).message}</span>}
      </div>
    </div>
  );
}

/** A SET_SETTING Pending Action (#222): one of the User's own Settings, or for an Admin one of the server's (#223); no Portfolio's. */
export type SettingPendingAction = {
  id: number;
  operation: "SET_SETTING";
  status: "pending" | "confirmed" | "rejected";
  payload: string;
  created_at: string;
};

/** Its payload (server/src/setSetting.ts): the item and Setting, the value when proposed, and the one proposed. */
type SettingPayload = {
  item: string;
  itemName: string;
  link: string;
  setting: string;
  label: string;
  from: string | null;
  to: string;
  /** The only values it may be confirmed with, when the safer direction is all the assistant may propose (ADR-0030). */
  choices?: string[];
  /** A Server Setting (#223): the server's, so confirming it changes it for every User. */
  server?: true;
  /** Switching a Broker Plugin off (#225): the User's own Linked Portfolios at it, which freeze at their last sync. */
  freezes?: Array<{ id: number; name: string; accountName: string }>;
};

/** What a Server Setting's card says of whose it is (#223). */
export const SERVER_SETTING_NOTE = "Server: changes it for every User";

/** What switching a Broker Plugin off's card says of everyone else's Linked Portfolios (#225), naming none. */
export const OTHERS_FREEZE_NOTE = "Linked Portfolios of other Users at it freeze too.";

/** What switching a Broker Plugin off freezes (#225), as the card says it. */
function freezesNote(freezes: NonNullable<SettingPayload["freezes"]>): string {
  const yours =
    freezes.length === 0
      ? "None of your Linked Portfolios are at it."
      : `Freezes at their last sync, taking no orders while it is off: ${freezes.map((p) => `${p.name} (${p.accountName})`).join(", ")}.`;
  return `${yours} ${OTHERS_FREEZE_NOTE}`;
}

/**
 * A SET_SETTING Pending Action (#222): an AI-proposed change to one of the User's own Settings, or
 * for an Admin one of the server's (#223), said so on the card,
 * showing the item, the old value and the new one, confirmed as it stands or as changed here, or
 * rejected. Nothing changes until it is confirmed, and the server checks it again then (ADR-0030).
 */
export function SettingProposalCard({ pa }: { pa: SettingPendingAction }) {
  const qc = useQueryClient();
  const p = JSON.parse(pa.payload) as SettingPayload;
  const [value, setValue] = useState(p.to);
  function invalidateAll() {
    qc.invalidateQueries({ queryKey: ["pending-actions", "settings"] });
    // The Settings board's own reads, its Plugins' among them, so it shows the change.
    qc.invalidateQueries({ queryKey: SETTINGS_QUERY_KEY });
  }
  const confirm = useMutation({
    mutationFn: () => apiPost(`/api/pending-actions/${pa.id}/confirm`, { value }),
    onSuccess: invalidateAll,
  });
  const reject = useMutation({
    mutationFn: () => apiPost(`/api/pending-actions/${pa.id}/reject`, {}),
    onSuccess: invalidateAll,
  });
  const busy = confirm.isPending || reject.isPending;
  const choices = p.choices ?? [];
  const refusedLink = refusedLinkOf(confirm.error);
  return (
    <div className="border-b border-[var(--border)] p-2 space-y-1" data-testid="setting-proposal">
      <div className="flex items-center gap-2 text-[11px]">
        <span className="amber font-bold">SET SETTING</span>
        <a className="underline" href={p.link}>
          {p.itemName}
        </a>
        {p.server && <span className="amber">{SERVER_SETTING_NOTE}</span>}
        <span className="dim">proposed {new Date(pa.created_at).toLocaleString()}</span>
      </div>
      <div className="flex gap-1 items-center text-[12px]">
        <span className="dim">{p.label}</span>
        <span>{p.from === null || p.from === "" ? "(not set)" : p.from}</span>
        <span className="dim">→</span>
        {choices.length > 1 ? (
          <select aria-label={`New ${p.label}`} value={value} onChange={(e) => setValue(e.target.value)}>
            {choices.map((c) => (
              <option key={c} value={c}>
                {c}
              </option>
            ))}
          </select>
        ) : choices.length === 1 ? (
          <span className="font-bold">{value}</span>
        ) : (
          <input className="w-40" aria-label={`New ${p.label}`} value={value} onChange={(e) => setValue(e.target.value)} />
        )}
      </div>
      {p.freezes && (
        <div className="amber text-[11px]" data-testid="setting-proposal-freezes">
          {freezesNote(p.freezes)}
        </div>
      )}
      <div className="flex gap-2 items-center">
        <button className="term-btn" disabled={busy} onClick={() => confirm.mutate()}>
          CONFIRM
        </button>
        <button className="term-btn hover:text-[var(--down)]" disabled={busy} onClick={() => reject.mutate()}>
          REJECT
        </button>
        {confirm.error && <span className="down text-[11px]">{(confirm.error as Error).message}</span>}
        {reject.error && <span className="down text-[11px]">{(reject.error as Error).message}</span>}
      </div>
      {refusedLink && (
        <a className="underline text-[11px]" href={refusedLink}>
          Open {p.itemName} to make the change yourself
        </a>
      )}
    </div>
  );
}

/** Where a refused confirm's steps send the User (ADR-0030), from the 409's App Help. */
function refusedLinkOf(error: unknown): string | null {
  if (!(error instanceof ApiError)) return null;
  const help = error.data.help;
  if (!Array.isArray(help)) return null;
  const link = (help[0] as { link?: unknown } | undefined)?.link;
  return typeof link === "string" && link.startsWith("/") ? link : null;
}

type CardProps = { pa: PendingAction; pid: number; onDone?: (said: string) => void };

/**
 * A proposed ledger change, a Transaction's or a Spread Close's, confirmed as it stands or as
 * changed here, or rejected. Also lists a statement's opening Transactions on the Accounts page
 * (#59), whose Edit panel (#98) is told what each did (`onDone`), since the card goes once it's settled.
 */
export function PendingActionCard(props: CardProps) {
  return props.pa.operation === "CLOSE_SPREAD" ? <SpreadCloseCard {...props} /> : <TransactionProposalCard {...props} />;
}

/**
 * A CLOSE_SPREAD Pending Action (ADR-0022): closing contracts of a Credit Spread at one net debit
 * for both Legs, as a brokerage reports the closing order, with no price per Leg.
 */
function SpreadCloseCard({ pa, pid, onDone }: CardProps) {
  const qc = useQueryClient();
  const payload = JSON.parse(pa.payload) as SpreadClosePayload;
  const [quantity, setQuantity] = useState(String(payload.quantity));
  const [price, setPrice] = useState(String(payload.price));
  const [executedAt, setExecutedAt] = useState(payload.executed_at);
  const valid = Number(quantity) > 0 && price.trim() !== "" && Number(price) >= 0 && executedAt.trim() !== "";
  const spread = `${payload.symbol} ${payload.option_type ?? ""} ${payload.short_strike}/${payload.long_strike} ${payload.expiration ?? ""}`;

  function invalidateAll() {
    qc.invalidateQueries({ queryKey: ["pending-actions", pid] });
    qc.invalidateQueries({ queryKey: ["positions", pid] });
    qc.invalidateQueries({ queryKey: ["portfolio-values"] });
  }
  const confirm = useMutation({
    mutationFn: () =>
      apiPost(`/api/portfolios/${pid}/pending-actions/${pa.id}/confirm`, {
        spread_id: payload.spread_id,
        quantity: Number(quantity),
        price: Number(price),
        executed_at: executedAt,
      }),
    onSuccess: () => {
      invalidateAll();
      onDone?.(`Closed ${quantity} of ${spread}.`);
    },
  });
  const reject = useMutation({
    mutationFn: () => apiPost(`/api/portfolios/${pid}/pending-actions/${pa.id}/reject`, {}),
    onSuccess: () => {
      invalidateAll();
      onDone?.(`Rejected closing ${spread}.`);
    },
  });
  const busy = confirm.isPending || reject.isPending;
  return (
    <div className="border-b border-[var(--border)] p-2 space-y-1">
      <div className="flex items-center gap-2 text-[11px]">
        <span className="amber font-bold">CLOSE SPREAD</span>
        <span className="dim">proposed {new Date(pa.created_at).toLocaleString()}</span>
      </div>
      <div className="text-[12px] font-bold" data-testid="spread-close-spread">{spread}</div>
      <div className="flex gap-1 flex-wrap items-center">
        <input className="w-20" placeholder="Qty" aria-label="Contracts closed" value={quantity} onChange={(e) => setQuantity(e.target.value)} />
        <span className="dim">@ net debit</span>
        <input className="w-24" placeholder="Net debit" aria-label="Net debit per share" value={price} onChange={(e) => setPrice(e.target.value)} />
        <input className="w-40" placeholder="Executed at" aria-label="Executed at" value={executedAt} onChange={(e) => setExecutedAt(e.target.value)} />
      </div>
      <div className="flex gap-2 items-center">
        <button className="term-btn" disabled={busy || !valid} onClick={() => confirm.mutate()}>
          CONFIRM
        </button>
        <button className="term-btn hover:text-[var(--down)]" disabled={busy} onClick={() => reject.mutate()}>
          REJECT
        </button>
        {confirm.error && <span className="down text-[11px]">{(confirm.error as Error).message}</span>}
        {reject.error && <span className="down text-[11px]">{(reject.error as Error).message}</span>}
      </div>
    </div>
  );
}

/** A proposed Transaction ADD, EDIT or DELETE. */
function TransactionProposalCard({ pa, pid, onDone }: CardProps) {
  const qc = useQueryClient();
  const payload = JSON.parse(pa.payload) as TxPayload;
  const [form, setForm] = useState<Form>(() => formFromPayload(payload));

  function invalidateAll() {
    qc.invalidateQueries({ queryKey: ["pending-actions", pid] });
    qc.invalidateQueries({ queryKey: ["positions", pid] });
    qc.invalidateQueries({ queryKey: ["transactions", pid] });
    // The Accounts page's values count the Positions a confirmed Transaction changes.
    qc.invalidateQueries({ queryKey: ["portfolio-values"] });
  }

  const confirm = useMutation({
    mutationFn: () => {
      const base = {
        symbol: form.symbol,
        side: form.side,
        quantity: Number(form.quantity),
        price: Number(form.price),
        executed_at: form.executed_at,
        instrument_type: form.instrument_type,
      };
      const body =
        pa.operation === "DELETE"
          ? {}
          : form.instrument_type === "OPTION"
          ? // The Leg's spread_id goes back as proposed: without it the Leg is no part of its spread.
            { ...base, option_type: form.option_type, strike: Number(form.strike), expiration: form.expiration, spread_id: payload.spread_id ?? null }
          : base;
      return apiPost(`/api/portfolios/${pid}/pending-actions/${pa.id}/confirm`, body);
    },
    onSuccess: () => {
      invalidateAll();
      onDone?.(`Confirmed ${pa.operation} ${pa.operation === "DELETE" ? payload.symbol : form.symbol}.`);
    },
  });

  const reject = useMutation({
    mutationFn: () => apiPost(`/api/portfolios/${pid}/pending-actions/${pa.id}/reject`, {}),
    onSuccess: () => {
      invalidateAll();
      onDone?.(`Rejected ${pa.operation} ${payload.symbol}.`);
    },
  });

  const busy = confirm.isPending || reject.isPending;

  return (
    <div className="border-b border-[var(--border)] p-2 space-y-1">
      <div className="flex items-center gap-2 text-[11px]">
        <span className="amber font-bold">{pa.operation}</span>
        <span className="dim">proposed {new Date(pa.created_at).toLocaleString()}</span>
        {pa.operation !== "ADD" && <span className="dim">tx #{pa.transaction_id}</span>}
        {payload.spread_id && <span className="dim">Credit Spread Leg</span>}
      </div>

      {pa.operation === "DELETE" ? (
        <div className="flex gap-2 text-[12px] flex-wrap">
          <span className="font-bold">{payload.symbol}</span>
          <span className={payload.side === "BUY" ? "up" : "down"}>{payload.side}</span>
          <span>{payload.quantity}</span>
          <span>@ {payload.price}</span>
          {payload.instrument_type === "OPTION" && (
            <span className="dim">
              {payload.option_type} ${payload.strike} {payload.expiration}
            </span>
          )}
        </div>
      ) : (
        <div className="flex gap-1 flex-wrap items-center">
          <input
            className="w-20"
            placeholder="Ticker"
            value={form.symbol}
            onChange={(e) => setForm({ ...form, symbol: e.target.value.toUpperCase() })}
          />
          <select value={form.side} onChange={(e) => setForm({ ...form, side: e.target.value })}>
            <option>BUY</option>
            <option>SELL</option>
          </select>
          <select
            value={form.instrument_type}
            onChange={(e) => setForm({ ...form, instrument_type: e.target.value })}
          >
            <option>EQUITY</option>
            <option>OPTION</option>
          </select>
          <input
            className="w-20"
            placeholder="Qty"
            value={form.quantity}
            onChange={(e) => setForm({ ...form, quantity: e.target.value })}
          />
          <input
            className="w-24"
            placeholder="Price"
            value={form.price}
            onChange={(e) => setForm({ ...form, price: e.target.value })}
          />
          <input
            className="w-40"
            placeholder="Executed at"
            value={form.executed_at}
            onChange={(e) => setForm({ ...form, executed_at: e.target.value })}
          />
          {form.instrument_type === "OPTION" && (
            <>
              <select value={form.option_type} onChange={(e) => setForm({ ...form, option_type: e.target.value })}>
                <option>CALL</option>
                <option>PUT</option>
              </select>
              <input
                className="w-20"
                placeholder="Strike"
                value={form.strike}
                onChange={(e) => setForm({ ...form, strike: e.target.value })}
              />
              <input
                className="w-32"
                type="date"
                value={form.expiration}
                onChange={(e) => setForm({ ...form, expiration: e.target.value })}
              />
            </>
          )}
        </div>
      )}

      <div className="flex gap-2 items-center">
        <button className="term-btn" disabled={busy} onClick={() => confirm.mutate()}>
          CONFIRM
        </button>
        <button className="term-btn hover:text-[var(--down)]" disabled={busy} onClick={() => reject.mutate()}>
          REJECT
        </button>
        {confirm.error && <span className="down text-[11px]">{(confirm.error as Error).message}</span>}
        {reject.error && <span className="down text-[11px]">{(reject.error as Error).message}</span>}
      </div>
    </div>
  );
}

/** How long a Recorded Fill stays listed here to undo. */
const RECORDED_LISTED_MS = 7 * 24 * 60 * 60 * 1000;

/** SQLite's UTC "YYYY-MM-DD HH:MM:SS" as epoch milliseconds. */
const sqliteTime = (at: string) => Date.parse(at.replace(" ", "T") + "Z");

/** What a Recorded Fill wrote, in a line: a Transaction's fill or a Spread Close. */
function recordedSummary(pa: PendingAction): string {
  if (pa.operation === "CLOSE_SPREAD") {
    const p = JSON.parse(pa.payload) as SpreadClosePayload;
    return `Closed ${p.quantity} ${p.symbol} ${p.option_type ?? ""} ${p.short_strike}/${p.long_strike} ${p.expiration ?? ""} @ ${p.price} net debit`;
  }
  const p = JSON.parse(pa.payload) as TxPayload;
  const what = p.instrument_type === "OPTION" ? `${p.symbol} ${p.option_type} $${p.strike} ${p.expiration}` : p.symbol;
  return `${p.side} ${p.quantity} ${what} @ ${p.price}`;
}

/**
 * A Recorded Fill (ADR-0023): a fill the AI wrote straight to the ledger from a screenshot of the
 * broker's own fills, with nothing to confirm. Listed for a week so a misread one can be undone.
 */
function RecordedFillCard({ pa, pid }: { pa: PendingAction; pid: number }) {
  const qc = useQueryClient();
  const undo = useMutation({
    mutationFn: () => apiPost(`/api/portfolios/${pid}/pending-actions/${pa.id}/undo`, {}),
    onSuccess: () => {
      for (const key of ["pending-actions", "positions", "transactions", "portfolio-values"]) qc.invalidateQueries({ queryKey: [key] });
    },
  });
  return (
    <div className="border-b border-[var(--border)] p-2 flex gap-2 items-center text-[12px]" data-testid="recorded-fill">
      <span className="flex-1">{recordedSummary(pa)}</span>
      <span className="dim text-[11px]">{new Date(sqliteTime(pa.created_at)).toLocaleString()}</span>
      <button className="term-btn hover:text-[var(--down)]" disabled={undo.isPending} onClick={() => undo.mutate()}>
        UNDO
      </button>
      {undo.error && <span className="down text-[11px]">{(undo.error as Error).message}</span>}
    </div>
  );
}

export default function PendingActionsWidget() {
  const { data: portfolios = [] } = useQuery({
    queryKey: ["portfolios"],
    queryFn: () => apiGet<Portfolio[]>("/api/portfolios"),
  });
  const pid = portfolios[0]?.id;

  const { data: pendingActions = [], isLoading } = useQuery({
    queryKey: ["pending-actions", pid],
    queryFn: () => apiGet<PendingAction[]>(`/api/portfolios/${pid}/pending-actions`),
    enabled: !!pid,
  });

  const { data: applied = [] } = useQuery({
    queryKey: ["pending-actions", pid, "applied"],
    queryFn: () => apiGet<PendingAction[]>(`/api/portfolios/${pid}/pending-actions?status=applied`),
    enabled: !!pid,
  });
  const recorded = applied.filter((pa) => Date.now() - sqliteTime(pa.created_at) < RECORDED_LISTED_MS);

  // The User's own Settings' (#222), which are no Portfolio's.
  const { data: settingActions = [] } = useQuery({
    queryKey: ["pending-actions", "settings"],
    queryFn: () => apiGet<SettingPendingAction[]>("/api/pending-actions"),
  });
  const settingCards = settingActions.map((pa) => <SettingProposalCard key={`setting-${pa.id}`} pa={pa} />);

  if (!pid) return <div>{settingCards.length > 0 ? settingCards : <div className="dim p-2">No portfolio yet.</div>}</div>;
  if (isLoading) return <div className="dim p-2">Loading…</div>;

  return (
    <div>
      {settingCards}
      {pendingActions.length === 0 ? (
        settingCards.length > 0 ? null : (
        <div className="dim p-2">No Pending Actions. AI-proposed transactions and setting changes will show up here for review.</div>
        )
      ) : (
        pendingActions.map((pa) =>
          pa.operation === "SET_CASH" ? <CashProposalCard key={pa.id} pa={pa} pid={pid} /> : <PendingActionCard key={pa.id} pa={pa} pid={pid} />
        )
      )}
      {recorded.length > 0 && (
        <>
          <div className="amber font-bold text-[11px] px-2 pt-2">RECORDED BY AI · from your broker&apos;s fills</div>
          {recorded.map((pa) => (
            <RecordedFillCard key={pa.id} pa={pa} pid={pid} />
          ))}
        </>
      )}
    </div>
  );
}
