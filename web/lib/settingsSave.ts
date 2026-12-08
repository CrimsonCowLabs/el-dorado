/** Something that happens to the Settings modal that can change its save confirmation. */
export type SettingsModalEvent = "opened" | "saved" | "failed" | "edited";

/**
 * Whether the Settings modal confirms that it saved (#244), after `event`. Only a successful
 * save confirms. The next edit, a failed save or opening Settings again clears it, so it
 * always describes what the form shows. Use it as a useReducer reducer.
 */
export function saveConfirmation(_saved: boolean, event: SettingsModalEvent): boolean {
  return event === "saved";
}
