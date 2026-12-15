import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { SignUpView } from "./SignUp";
import { SignInView } from "./SignIn";
import AuthPanel from "./AuthPanel";

// #78's finish review: every signed-out page carries the EL DORADO wordmark in flap cells, not a
// bare panel on an empty ground. The sign-in page's sits in its welcome, beside the board; every
// other page's sits above the panel, after it in the markup so the form still comes first.

const wordmarks = (html: string) => html.match(/<p class="so-wordmark">/g) ?? [];

describe("the wordmark on every signed-out page", () => {
  it("heads a page with no aside, after its panel in the markup, flipping in", () => {
    const html = renderToStaticMarkup(
      <AuthPanel title="CHOOSE YOUR PASSWORD">
        <p>Body</p>
      </AuthPanel>
    );
    expect(wordmarks(html)).toHaveLength(1);
    expect(html.indexOf("CHOOSE YOUR PASSWORD")).toBeLessThan(html.indexOf('class="so-wordmark"'));
    const wordmark = html.match(/<p class="so-wordmark">.*?<\/p>/)?.[0] ?? "";
    expect(wordmark).toContain('<span class="sr-only">El Dorado</span>');
    // One flipping cell per letter of "El Dorado"; the space is a still, blank cell.
    expect(wordmark.match(/data-flip=""/g)).toHaveLength(8);
  });

  it("is on the sign-up page", () => {
    expect(wordmarks(renderToStaticMarkup(<SignUpView page={{ kind: "form" }} />))).toHaveLength(1);
  });

  it("is shown once on the sign-in page, in its welcome beside the board", () => {
    const html = renderToStaticMarkup(<SignInView choice={{ usable: true }} usePassword={false} />);
    expect(wordmarks(html)).toHaveLength(1);
    expect(html.indexOf('aria-label="Welcome"')).toBeLessThan(html.indexOf('class="so-wordmark"'));
  });
});
