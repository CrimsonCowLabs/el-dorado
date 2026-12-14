"use client";

import { fmt } from "../../lib/api";
import { groupTransactions } from "../../lib/linkedPortfolio";

/** One Transaction as GET /api/portfolios/:id/transactions returns it. */
export type Tx = {
  id: number;
  symbol: string;
  side: string;
  quantity: number;
  price: number;
  executed_at: string;
  instrument_type: "EQUITY" | "OPTION";
  option_type: "CALL" | "PUT" | null;
  strike: number | null;
  expiration: string | null;
  /** Who wrote it: entered by hand, a confirmed AI Pending Action, or imported from a Broker (eodgooch/OpenTerminal#197). */
  source: "manual" | "ai" | "broker";
  /** Shared by the Legs of one Credit Spread or multi-leg Broker order (ADR-0004 and its amendment). */
  spread_id: string | null;
};

const instrumentLabel = (t: Tx) => (t.instrument_type === "OPTION" ? `${t.option_type} $${t.strike} ${t.expiration}` : "EQUITY");

function Row({ t, spreadId, onDelete }: { t: Tx; spreadId: string | null; onDelete?: (t: Tx) => void }) {
  return (
    <tr data-spread-leg={spreadId ?? undefined}>
      <td className="!text-left dim">{new Date(t.executed_at).toLocaleDateString()}</td>
      <td className={`font-bold ${spreadId ? "pl-4" : ""}`}>{t.symbol}</td>
      <td className="dim">{instrumentLabel(t)}</td>
      <td className={t.side === "BUY" ? "up" : "down"}>{t.side}</td>
      <td>{fmt(t.quantity, 4)}</td>
      <td>{fmt(t.price)}</td>
      <td>
        {t.source === "broker" && (
          <span className="dim" title="Imported from the Broker">BROKER</span>
        )}
        {onDelete && (
          <button className="dim hover:text-[var(--down)]" onClick={() => onDelete(t)}>
            ✕
          </button>
        )}
      </td>
    </tr>
  );
}

/**
 * A Portfolio's Transactions, newest first as the server sends them. The Legs sharing a
 * `spread_id` show as one group under a heading (a Credit Spread, or a multi-leg order filled
 * at a Broker, eodgooch/OpenTerminal#197); a Transaction imported from a Broker is marked as such. `onDelete` is left
 * out for a Linked Portfolio, whose Transactions can't be deleted by hand; once it is unlinked
 * (eodgooch/OpenTerminal#198), its imported ones can be, and stay marked as from the Broker.
 */
export default function TransactionsTable({ txs, onDelete }: { txs: readonly Tx[]; onDelete?: (t: Tx) => void }) {
  return (
    <table className="data-table">
      <thead>
        <tr><th>Date</th><th>Sym</th><th>Type</th><th>Side</th><th>Qty</th><th>Price</th><th></th></tr>
      </thead>
      <tbody>
        {groupTransactions(txs).flatMap(({ spreadId, legs }) =>
          spreadId === null || legs.length < 2
            ? legs.map((t) => <Row key={t.id} t={t} spreadId={null} onDelete={onDelete} />)
            : [
                <tr key={`group-${spreadId}`} data-testid="tx-group">
                  <td className="!text-left dim">{new Date(legs[0].executed_at).toLocaleDateString()}</td>
                  <td className="font-bold amber" colSpan={6}>
                    {legs[0].symbol} {legs.length} Legs
                  </td>
                </tr>,
                ...legs.map((t) => <Row key={t.id} t={t} spreadId={spreadId} onDelete={onDelete} />),
              ]
        )}
      </tbody>
    </table>
  );
}
