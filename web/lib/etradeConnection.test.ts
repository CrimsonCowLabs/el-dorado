import { describe, expect, it } from "vitest";
import {
  etradeConnectionClass,
  etradeConnectionLabel,
  resolveEtradeConnectionState,
  type EtradeStatusResponse,
} from "./etradeConnection";

describe("resolveEtradeConnectionState", () => {
  it("maps configured: false to not_configured regardless of status", () => {
    const status: EtradeStatusResponse = { configured: false, status: "connected", accountIdKey: "x" };
    expect(resolveEtradeConnectionState(status)).toEqual({ kind: "not_configured" });
  });

  it("maps status: not_connected to not_connected when configured", () => {
    const status: EtradeStatusResponse = { configured: true, status: "not_connected" };
    expect(resolveEtradeConnectionState(status)).toEqual({ kind: "not_connected" });
  });

  it("maps status: pending to pending when configured", () => {
    const status: EtradeStatusResponse = { configured: true, status: "pending" };
    expect(resolveEtradeConnectionState(status)).toEqual({ kind: "pending" });
  });

  it("maps status: connected to connected with its accountIdKey", () => {
    const status: EtradeStatusResponse = { configured: true, status: "connected", accountIdKey: "key-1" };
    expect(resolveEtradeConnectionState(status)).toEqual({ kind: "connected", accountIdKey: "key-1" });
  });

  it("defaults accountIdKey to an empty string if connected status is somehow missing one", () => {
    const status: EtradeStatusResponse = { configured: true, status: "connected" };
    expect(resolveEtradeConnectionState(status)).toEqual({ kind: "connected", accountIdKey: "" });
  });

  it("maps status: expired to expired when configured, even if the server still sent a stale accountIdKey", () => {
    const status: EtradeStatusResponse = { configured: true, status: "expired", accountIdKey: "stale-key" };
    expect(resolveEtradeConnectionState(status)).toEqual({ kind: "expired" });
  });
});

describe("etradeConnectionLabel", () => {
  it("labels each state", () => {
    expect(etradeConnectionLabel({ kind: "not_configured" })).toBe("Not configured");
    expect(etradeConnectionLabel({ kind: "not_connected" })).toBe("Not connected");
    expect(etradeConnectionLabel({ kind: "pending" })).toBe("Waiting for verification code");
    expect(etradeConnectionLabel({ kind: "connected", accountIdKey: "key-1" })).toBe("Connected");
    expect(etradeConnectionLabel({ kind: "expired" })).toBe("Expired — reconnect needed");
  });
});

describe("etradeConnectionClass", () => {
  it("maps connected to 'up'", () => {
    expect(etradeConnectionClass({ kind: "connected", accountIdKey: "k" })).toBe("up");
  });

  it("maps not_configured and expired to 'down'", () => {
    expect(etradeConnectionClass({ kind: "not_configured" })).toBe("down");
    expect(etradeConnectionClass({ kind: "expired" })).toBe("down");
  });

  it("maps not_connected and pending to 'dim'", () => {
    expect(etradeConnectionClass({ kind: "not_connected" })).toBe("dim");
    expect(etradeConnectionClass({ kind: "pending" })).toBe("dim");
  });
});
