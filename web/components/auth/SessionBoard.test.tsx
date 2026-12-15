import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { sessionBoard } from "../../lib/sessionBoard";
import { SessionBoardView } from "./SessionBoard";

// The session board on the sign-in page (#74), server-rendered to static markup: a semantic
// table, the open row marked current with its lamp lit, and the next open named while shut.

const render = (instant: string) => renderToStaticMarkup(<SessionBoardView board={sessionBoard(new Date(instant))} />);

describe("SessionBoardView", () => {
  it("is a table of the four Market Sessions in time order, with column and row headers", () => {
    const html = render("2026-12-15T10:00:00-05:00");
    expect(html).toContain("<caption>Market Sessions · Tue Dec 15 · ET</caption>");
    expect(html).toContain('<th scope="col" class="so-board-hours">Hours (ET)</th>');
    const names = [...html.matchAll(/<th scope="row"><span class="so-flap"><span class="sr-only">([^<]+)<\/span>/g)].map((m) => m[1]);
    expect(names).toEqual(["Overnight", "Pre-market", "Regular", "After-hours"]);
  });

  it("marks the open row current, lights its lamp and reads its status as text", () => {
    const html = render("2026-12-15T10:00:00-05:00");
    const current = html.match(/<tr data-status="OPEN" data-focus="" aria-current="true">.*?<\/tr>/)?.[0] ?? "";
    expect(current).toContain('<span class="sr-only">Regular</span>');
    expect(current).toContain('<span class="sr-only">09:30–16:00</span>');
    expect(current).toContain('data-lamp="lit" aria-hidden="true"');
    expect(current).toContain('<span class="sr-only">OPEN</span>');
    expect(html.match(/aria-current/g)).toHaveLength(1);
    expect(html).toContain('<tr data-status="NEXT">');
    expect(html).not.toContain("Next open:");
  });

  it("reads CLOSED on every row on a weekend, lights no lamp and names the next open", () => {
    const html = render("2026-12-19T12:00:00-05:00");
    expect(html.match(/<span class="sr-only">CLOSED<\/span>/g)).toHaveLength(4);
    expect(html).not.toContain('data-lamp="lit"');
    expect(html).not.toContain("aria-current");
    expect(html).toContain("Next open: Overnight, Sun Dec 20 at 21:00 ET");
  });

  it("names the next open on a market holiday", () => {
    expect(render("2027-01-18T12:00:00-05:00")).toContain("Next open: Overnight, Mon Jan 18 at 21:00 ET");
  });
});
