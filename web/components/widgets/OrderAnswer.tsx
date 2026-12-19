import { approvalText, approvalUrl, type AnsweredOrder } from "../../lib/orderStatus";

/** How to approve an order its Broker holds for the user's approval (Plugin API 2.11.0, #130), with a link when the Broker gives one. */
export function ApprovalHint({ order }: { order: Pick<AnsweredOrder, "approval"> }) {
  const url = approvalUrl(order.approval);
  return (
    <span className="amber" data-testid="order-approval">
      {approvalText(order.approval)}
      {url && (
        <>
          {" "}
          <a href={url} target="_blank" rel="noreferrer" className="underline">
            Open ↗
          </a>
        </>
      )}
    </span>
  );
}

/**
 * Where an order stands once its Broker answered a send or a cancel. One that waits for the
 * user's approval is never shown as placed: it isn't, until they approve it.
 */
export default function OrderAnswer({ verb = "Order", order, environment, testId }: { verb?: string; order: AnsweredOrder; environment: string; testId?: string }) {
  if (order.status === "awaiting_approval") {
    return (
      <div className="amber" data-testid={testId}>
        Not placed yet: the order waits for your approval. <ApprovalHint order={order} /> ({environment})
      </div>
    );
  }
  return (
    <div className={order.status === "rejected" ? "down" : "up"} data-testid={testId}>
      {verb} {order.id}
      {verb === "Order" ? " " : ": "}
      {order.status}
      {order.rejectReason ? `: ${order.rejectReason}` : ""} ({environment})
    </div>
  );
}

/** What an Order Preview says besides its warnings (Plugin API 2.11.0, #130): nothing to tick. */
export function PreviewNotes({ notes }: { notes?: string[] }) {
  if (!notes?.length) return null;
  return (
    <div data-testid="preview-notes">
      {notes.map((note, i) => (
        <div key={i} className="amber">{note}</div>
      ))}
    </div>
  );
}
