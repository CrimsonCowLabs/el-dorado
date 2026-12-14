import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import ManagePluginsLink from "./ManagePluginsLink";

// The Settings modal's link to the Plugins page (eodgooch/OpenTerminal#252), server-rendered to static markup.

describe("ManagePluginsLink", () => {
  it("links to the Plugins page", () => {
    const html = renderToStaticMarkup(<ManagePluginsLink />);
    expect(html).toMatch(/<a [^>]*href="\/settings\/plugins"[^>]*>Manage plugins →<\/a>/);
  });
});
