import { describe, expect, it } from "vitest";
import { saveConfirmation } from "./settingsSave";

// Saving Settings confirms that it saved (#244): whether the Settings modal's footer shows
// "✓ Settings saved", after each thing that can happen to the modal.

describe("saveConfirmation", () => {
  it("confirms a successful save", () => {
    expect(saveConfirmation(false, "saved")).toBe(true);
  });

  it("doesn't confirm a failed save, even after an earlier one succeeded", () => {
    expect(saveConfirmation(false, "failed")).toBe(false);
    expect(saveConfirmation(true, "failed")).toBe(false);
  });

  it("clears the confirmation on the next edit", () => {
    expect(saveConfirmation(true, "edited")).toBe(false);
  });

  it("starts fresh each time Settings is opened", () => {
    expect(saveConfirmation(true, "opened")).toBe(false);
  });
});
