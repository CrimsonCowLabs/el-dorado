// How an order that waits for the user's approval reads (Plugin API 2.11.0, #130), kept free of React.
import type { BrokerOrder, BrokerOrderApproval } from "@crimsoncowlabs/el-dorado-plugin-api";

/** What a Broker's answer to a send or a cancel needs to say about the order. */
export type AnsweredOrder = Pick<BrokerOrder, "id" | "rejectReason" | "approval"> & { status: string };

/** What the user must do about an order its Broker holds for their approval, and by when. */
export function approvalText(approval: BrokerOrderApproval | null | undefined): string {
  const where = approval?.where ? `Approve it in ${approval.where}` : "Approve it at the Broker";
  const until = approval?.expiresAt ? new Date(approval.expiresAt) : null;
  return until && !Number.isNaN(until.getTime()) ? `${where} before ${until.toLocaleString()}, or it won't be placed.` : `${where}, or it won't be placed.`;
}

/** The page that opens the approval, only when it is an `https:` one. */
export function approvalUrl(approval: BrokerOrderApproval | null | undefined): string | null {
  const url = approval?.url;
  return url && URL.canParse(url) && new URL(url).protocol === "https:" ? url : null;
}
