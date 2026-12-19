import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { approvalText, approvalUrl } from "../../lib/orderStatus";
import OrderAnswer, { PreviewNotes } from "./OrderAnswer";

// What a Broker's answer to an order reads as (Plugin API 2.11.0, #130).
describe("OrderAnswer", () => {
  it("never reads as placed while the order waits for approval", () => {
    const approval = { where: "the Robinhood app", url: "https://applink.robinhood.com/a", expiresAt: "2026-12-21T15:10:00Z" };
    const html = renderToStaticMarkup(<OrderAnswer order={{ id: "A-1", status: "awaiting_approval", approval }} environment="production" />);
    expect(html).toContain("Not placed yet: the order waits for your approval.");
    expect(html).toContain(`Approve it in the Robinhood app before ${new Date(approval.expiresAt).toLocaleString()}, or it won&#x27;t be placed.`);
    expect(html).toContain('href="https://applink.robinhood.com/a"');
    expect(html).not.toContain('class="up"');
  });

  it("gives an order's status and why it was refused", () => {
    expect(renderToStaticMarkup(<OrderAnswer order={{ id: "O-1", status: "open" }} environment="sandbox" />)).toBe('<div class="up">Order O-1 open (sandbox)</div>');
    const refused = renderToStaticMarkup(<OrderAnswer verb="Cancelled" order={{ id: "O-1", status: "rejected", rejectReason: "No." }} environment="sandbox" />);
    expect(refused).toBe('<div class="down">Cancelled O-1: rejected: No. (sandbox)</div>');
  });

  it("links only to https, and reads without a place or a time", () => {
    expect(approvalUrl({ where: "x", url: "javascript:alert(1)" })).toBeNull();
    expect(approvalUrl({ where: "x", url: "http://x.test" })).toBeNull();
    expect(approvalText(null)).toBe("Approve it at the Broker, or it won't be placed.");
  });

  it("shows a preview's notes, and nothing without any", () => {
    expect(renderToStaticMarkup(<PreviewNotes notes={["Approve it."]} />)).toContain("Approve it.");
    expect(renderToStaticMarkup(<PreviewNotes />)).toBe("");
  });
});
