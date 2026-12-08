import { describe, expect, it, vi } from "vitest";
import { copyText } from "./copyText";

describe("copyText", () => {
  it("copies with the clipboard API when it works, without the fallback", async () => {
    const writeText = vi.fn(() => Promise.resolve());
    const legacyCopy = vi.fn(() => true);
    await expect(copyText("ABCD-1234", { clipboard: { writeText }, legacyCopy })).resolves.toBe("copied");
    expect(writeText).toHaveBeenCalledWith("ABCD-1234");
    expect(legacyCopy).not.toHaveBeenCalled();
  });

  it("falls back to the legacy copy when the clipboard API is missing, as on a plain-HTTP remote host", async () => {
    const legacyCopy = vi.fn(() => true);
    await expect(copyText("ABCD-1234", { clipboard: undefined, legacyCopy })).resolves.toBe("copied");
    expect(legacyCopy).toHaveBeenCalledWith("ABCD-1234");
  });

  it("falls back to the legacy copy when the clipboard API refuses", async () => {
    const writeText = vi.fn(() => Promise.reject(new DOMException("denied", "NotAllowedError")));
    const legacyCopy = vi.fn(() => true);
    await expect(copyText("ABCD-1234", { clipboard: { writeText }, legacyCopy })).resolves.toBe("copied");
    expect(legacyCopy).toHaveBeenCalledWith("ABCD-1234");
  });

  it("fails when the clipboard API refuses and the legacy copy doesn't copy", async () => {
    const writeText = vi.fn(() => Promise.reject(new Error("denied")));
    await expect(copyText("ABCD-1234", { clipboard: { writeText }, legacyCopy: () => false })).resolves.toBe("failed");
  });

  it("fails, without throwing, when there's no clipboard API and the legacy copy throws", async () => {
    const legacyCopy = () => {
      throw new Error("execCommand unsupported");
    };
    await expect(copyText("ABCD-1234", { clipboard: undefined, legacyCopy })).resolves.toBe("failed");
  });
});
