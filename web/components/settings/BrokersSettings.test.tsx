import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import AdvancedSettings from "./AdvancedSettings";
import BrokersSettings from "./BrokersSettings";
import type { SettingView } from "../../lib/settingsForm";

// Settings › Brokers (ADR-0021, #64): the User's own Trading Switch, moved out of Settings ›
// Advanced, which holds the server's Settings.

const tradingSwitch = (source: SettingView["source"] = "default"): SettingView => ({
  name: "TRADING_ENABLED",
  tier: "advanced",
  source,
  editable: source !== "env",
  secret: false,
  value: "true",
});
const bargo: SettingView = { name: "BARGO_API_KEY", tier: "advanced", source: "default", editable: true, secret: true, set: false, last4: null };

const render = (settings: SettingView[]) => renderToStaticMarkup(<BrokersSettings settings={settings} draft={{}} onChange={() => {}} />);

describe("BrokersSettings", () => {
  it("holds the Trading Switch under a Brokers heading, and no server Setting", () => {
    const html = render([tradingSwitch(), bargo]);
    expect(html).toMatch(/<h3[^>]*>Brokers<\/h3>/);
    expect(html).toContain('id="setting-TRADING_ENABLED"');
    expect(html).not.toContain('id="setting-BARGO_API_KEY"');
  });

  it("is the only section with the Trading Switch: Advanced no longer has it", () => {
    const advanced = renderToStaticMarkup(<AdvancedSettings settings={[tradingSwitch(), bargo]} draft={{}} onChange={() => {}} />);
    expect(advanced).not.toContain('id="setting-TRADING_ENABLED"');
    expect(advanced).toContain('id="setting-BARGO_API_KEY"');
  });

  it("shows a Trading Switch set by environment as such, and won't edit it", () => {
    const html = render([tradingSwitch("env")]);
    expect(html).toContain("set by environment");
    expect(html).toMatch(/<select[^>]*id="setting-TRADING_ENABLED"[^>]*disabled/);
  });

  it("renders nothing when the server reports no Trading Switch", () => {
    expect(render([bargo])).toBe("");
  });
});
