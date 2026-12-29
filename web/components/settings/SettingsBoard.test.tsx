// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import SettingsBoard, { isTextField } from "./SettingsBoard";
import { settingsBoard, type SettingsBoardGroup } from "../../lib/settingsBoard";

// The Settings board (#84): a filter over one table of every item. `/` focuses the filter from
// anywhere but a text field; in it ↑↓ move a highlight through the rows shown, Enter opens the
// highlighted one and Esc clears it; a filter with no match says so, with a Clear button.

const groups: SettingsBoardGroup[] = settingsBoard({ admin: true });

function renderBoard(props: { currentId?: string; groups?: SettingsBoardGroup[] } = {}) {
  const onOpen = vi.fn();
  render(<SettingsBoard groups={props.groups ?? groups} currentId={props.currentId} onOpen={onOpen} />);
  const filter = screen.getByRole("searchbox", { name: "Filter settings" }) as HTMLInputElement;
  return { onOpen, filter };
}

const rowLinks = () => screen.queryAllByRole("link").map((a) => a.textContent);
const highlighted = () => document.querySelector("tr[data-active] a")?.textContent;
const key = (el: Element, k: string) => fireEvent.keyDown(el, { key: k });
/** A cell's text as assistive tech reads it: without what is aria-hidden (a value's flip cells). */
function heard(el: Element): string {
  const copy = el.cloneNode(true) as Element;
  copy.querySelectorAll("[aria-hidden='true']").forEach((hidden) => hidden.remove());
  return copy.textContent ?? "";
}

describe("SettingsBoard", () => {
  afterEach(cleanup);

  it("lists every row under its group heading, with lamp, name, value and source", () => {
    renderBoard({ currentId: "llm-provider" });
    expect(screen.getByRole("table", { name: "Settings" })).toBeTruthy();
    expect(screen.getByRole("rowgroup", { name: "Personal" })).toBeTruthy();
    expect(screen.getByRole("rowgroup", { name: "Server" })).toBeTruthy();
    const row = screen.getByRole("link", { name: "Password" }).closest("tr")!;
    const cells = within(row).getAllByRole("cell").map(heard);
    expect(cells).toEqual(["Set", "set", "Own"]);
    expect(row.querySelector(".so-lamp")?.getAttribute("data-lamp")).toBe("lit");
    expect(screen.getByRole("link", { name: "LLM Provider" }).getAttribute("aria-current")).toBe("page");
  });

  describe("the filter", () => {
    it("keeps only the rows that match, by name or a Setting inside", () => {
      const { filter } = renderBoard();
      fireEvent.change(filter, { target: { value: "pass" } });
      expect(rowLinks()).toEqual(["Passkeys", "Password"]);
      expect(screen.getByText("2 settings match")).toBeTruthy();
    });

    it("moves the highlight with ↓ and ↑ through the rows shown, staying within them", () => {
      const { filter } = renderBoard();
      fireEvent.change(filter, { target: { value: "pass" } });
      expect(highlighted()).toBe("Passkeys");
      key(filter, "ArrowDown");
      expect(highlighted()).toBe("Password");
      key(filter, "ArrowDown");
      expect(highlighted()).toBe("Password");
      key(filter, "ArrowUp");
      key(filter, "ArrowUp");
      expect(highlighted()).toBe("Passkeys");
    });

    it("says the highlighted row to a screen reader, since focus stays in the filter", () => {
      const { filter } = renderBoard();
      fireEvent.change(filter, { target: { value: "pass" } });
      key(filter, "ArrowDown");
      expect(screen.getByText("Password, set, 2 of 2")).toBeTruthy();
    });

    it("starts the highlight on the current row with no filter", () => {
      const { filter } = renderBoard({ currentId: "sessions" });
      expect(highlighted()).toBe("Sessions");
      key(filter, "ArrowDown");
      expect(highlighted()).toBe("API Tokens");
    });

    it("opens the highlighted row on Enter", () => {
      const { filter, onOpen } = renderBoard();
      fireEvent.change(filter, { target: { value: "key" } });
      key(filter, "ArrowDown");
      key(filter, "Enter");
      expect(onOpen).toHaveBeenCalledTimes(1);
      expect(onOpen.mock.calls[0][0].label).toBe(highlighted());
    });

    it("clears on Esc", () => {
      const { filter } = renderBoard();
      fireEvent.change(filter, { target: { value: "pass" } });
      key(filter, "Escape");
      expect(filter.value).toBe("");
      expect(rowLinks()).toContain("Bargo key");
    });

    it("says when nothing matches, with a Clear button that brings every row back", () => {
      const { filter } = renderBoard();
      fireEvent.change(filter, { target: { value: "zzz" } });
      expect(screen.queryByRole("table")).toBeNull();
      expect(screen.getByText(/No setting matches “zzz”/)).toBeTruthy();
      fireEvent.click(screen.getByRole("button", { name: "Clear" }));
      expect(filter.value).toBe("");
      expect(document.activeElement).toBe(filter);
      expect(rowLinks()).toContain("LLM Provider");
    });
  });

  describe("on a row's link", () => {
    it("moves focus to the next and previous row with ↓ and ↑", () => {
      renderBoard();
      const passkeys = screen.getByRole("link", { name: "Passkeys" });
      passkeys.focus();
      key(passkeys, "ArrowDown");
      expect(document.activeElement?.textContent).toBe("Password");
      key(document.activeElement!, "ArrowUp");
      key(document.activeElement!, "ArrowUp");
      expect(document.activeElement?.textContent).toBe("Alert delivery");
      key(document.activeElement!, "ArrowUp");
      expect(document.activeElement?.textContent).toBe("Trading Switch");
    });

    it("goes back to the filter, cleared, on Esc", () => {
      const { filter } = renderBoard();
      fireEvent.change(filter, { target: { value: "pass" } });
      const password = screen.getByRole("link", { name: "Password" });
      password.focus();
      key(password, "Escape");
      expect(document.activeElement).toBe(filter);
      expect(filter.value).toBe("");
    });
  });

  describe("/", () => {
    it("focuses the filter from anywhere on the page", () => {
      const { filter } = renderBoard();
      const event = fireEvent.keyDown(document.body, { key: "/" });
      expect(document.activeElement).toBe(filter);
      expect(event).toBe(false);
    });

    it("focuses it from a checkbox too, which takes no text", () => {
      const { filter } = renderBoard();
      const box = document.createElement("input");
      box.type = "checkbox";
      document.body.append(box);
      box.focus();
      fireEvent.keyDown(box, { key: "/" });
      expect(document.activeElement).toBe(filter);
      box.remove();
    });

    it("types into a text field instead", () => {
      const { filter } = renderBoard();
      const field = document.createElement("input");
      document.body.append(field);
      field.focus();
      expect(fireEvent.keyDown(field, { key: "/" })).toBe(true);
      expect(document.activeElement).toBe(field);
      expect(document.activeElement).not.toBe(filter);
      field.remove();
    });

    it("leaves ⌘/ and Ctrl+/ alone", () => {
      renderBoard();
      expect(fireEvent.keyDown(document.body, { key: "/", metaKey: true })).toBe(true);
      expect(fireEvent.keyDown(document.body, { key: "/", ctrlKey: true })).toBe(true);
    });
  });

  it("tells a text field from other controls", () => {
    const make = (tag: string, type?: string) => {
      const el = document.createElement(tag);
      if (type) el.setAttribute("type", type);
      return el;
    };
    expect(isTextField(make("input"))).toBe(true);
    expect(isTextField(make("input", "password"))).toBe(true);
    expect(isTextField(make("input", "search"))).toBe(true);
    expect(isTextField(make("textarea"))).toBe(true);
    expect(isTextField(make("select"))).toBe(true);
    expect(isTextField(make("input", "checkbox"))).toBe(false);
    expect(isTextField(make("button"))).toBe(false);
    expect(isTextField(null)).toBe(false);
  });

  // #87, the signature move: a save flips the row's value and relights its lamp; with reduced
  // motion the value just swaps.
  describe("the flip", () => {
    const trading = (value: "on" | "off", saving = false) =>
      settingsBoard({
        admin: false,
        settings: [
          { name: "TRADING_ENABLED", value: value === "on" ? "true" : "false", source: "stored", editable: true, secret: false, tier: "setup" },
        ],
        saving: saving ? ["trading-switch"] : [],
      });
    const tradingRow = () => screen.getByRole("link", { name: "Trading Switch" }).closest("tr")!;
    const valueChars = () => [...tradingRow().querySelectorAll<HTMLElement>(".settings-col-value .so-flip-char")];
    const flipped = () => valueChars().filter((c) => c.hasAttribute("data-flip")).map((c) => c.textContent).join("");
    const lamp = () => tradingRow().querySelector<HTMLElement>(".so-lamp")!;
    const draw = (g: SettingsBoardGroup[], saves: Record<string, number> = {}) => (
      <SettingsBoard groups={g} onOpen={vi.fn()} saves={saves} />
    );
    function prefersReducedMotion(reduce: boolean) {
      vi.stubGlobal(
        "matchMedia",
        (query: string) => ({ matches: reduce && query.includes("prefers-reduced-motion: reduce"), media: query }) as MediaQueryList
      );
    }
    afterEach(() => vi.unstubAllGlobals());

    it("shows the value still when the board loads", () => {
      prefersReducedMotion(false);
      const { rerender } = render(draw(settingsBoard({ admin: false })));
      rerender(draw(trading("off")));
      expect(heard(tradingRow().querySelector(".settings-col-value")!)).toBe("off");
      expect(flipped()).toBe("");
      expect(lamp().hasAttribute("data-relight")).toBe(false);
    });

    it("holds the value with its lamp dimmed while saving, then flips to the saved value and relights", () => {
      prefersReducedMotion(false);
      const { rerender } = render(draw(trading("off")));
      rerender(draw(trading("on", true)));
      expect(lamp().getAttribute("data-lamp")).toBe("saving");
      expect(screen.getByText("Saving")).toBeTruthy();
      expect(heard(tradingRow().querySelector(".settings-col-value")!)).toBe("off");
      rerender(draw(trading("on"), { "trading-switch": 1 }));
      expect(heard(tradingRow().querySelector(".settings-col-value")!)).toBe("on");
      expect(flipped()).toBe("on");
      expect(lamp().getAttribute("data-lamp")).toBe("lit");
      expect(lamp().hasAttribute("data-relight")).toBe(true);
    });

    it("flips after a save that leaves the value as it was", () => {
      prefersReducedMotion(false);
      const { rerender } = render(draw(trading("on")));
      rerender(draw(trading("on", true)));
      rerender(draw(trading("on"), { "trading-switch": 1 }));
      expect(flipped()).toBe("on");
    });

    it("swaps the value in one step when the reader prefers reduced motion", () => {
      prefersReducedMotion(true);
      const { rerender } = render(draw(trading("off")));
      rerender(draw(trading("on", true)));
      rerender(draw(trading("on"), { "trading-switch": 1 }));
      expect(heard(tradingRow().querySelector(".settings-col-value")!)).toBe("on");
      expect(flipped()).toBe("");
    });
  });

  // #87: as the sign-in board's caption carries the day, this one says how many rows are failing.
  it("says in its caption how many rows are failing", () => {
    const failed = { ok: false as const, reason: "bad-key" as const, message: "Bad key" };
    const settings = [
      { name: "LLM_PROVIDER", value: "ollama", source: "stored" as const, editable: true, secret: false as const, tier: "setup" as const },
      { name: "OLLAMA_BASE_URL", value: "http://x", source: "stored" as const, editable: true, secret: false as const, tier: "setup" as const },
    ];
    render(<SettingsBoard groups={settingsBoard({ admin: false, settings, llmCheck: failed })} onOpen={vi.fn()} />);
    expect(screen.getByRole("table", { name: "Settings · 1 failing" })).toBeTruthy();
  });

  it("shows errors in place, and that it is loading", () => {
    render(<SettingsBoard groups={groups} onOpen={vi.fn()} loading errors={["Couldn't load settings: down"]} />);
    expect(screen.getByRole("alert").textContent).toBe("Couldn't load settings: down");
    expect(screen.getByText("Loading settings…")).toBeTruthy();
  });
});
