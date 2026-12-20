import { describe, expect, it } from "vite-plus/test";

import {
  createAutoStartDictationTracker,
  type AutoStartDictationStepInput,
} from "./autoStartDictation";

function stepInput(
  overrides: Partial<AutoStartDictationStepInput> = {},
): AutoStartDictationStepInput {
  return {
    autoDictateKey: "scratch-1",
    isFocused: true,
    wasFocused: false,
    isAppActive: true,
    isAvailable: true,
    phase: "idle",
    disabled: false,
    hidden: false,
    draftHasText: false,
    ...overrides,
  };
}

describe("createAutoStartDictationTracker", () => {
  it("waits for active foreground and transcriber availability, then starts once per key", () => {
    const tracker = createAutoStartDictationTracker();

    expect(tracker.step(stepInput({ isAppActive: false, isAvailable: false }))).toBe("idle");
    expect(tracker.step(stepInput({ isAppActive: true, isAvailable: false }))).toBe("idle");
    expect(tracker.step(stepInput({ isAppActive: true, isAvailable: true }))).toBe("start");
    expect(tracker.step(stepInput({ isAppActive: true, isAvailable: true }))).toBe("idle");
    expect(tracker.step(stepInput({ autoDictateKey: "scratch-2" }))).toBe("start");
  });

  it("cancels a pending launch request if the user types or navigates away before it starts", () => {
    const tracker = createAutoStartDictationTracker();

    expect(
      tracker.step(stepInput({ autoDictateKey: "typing", isAvailable: false, draftHasText: true })),
    ).toBe("idle");
    expect(tracker.step(stepInput({ autoDictateKey: "typing", draftHasText: false }))).toBe("idle");

    expect(
      tracker.step(stepInput({ autoDictateKey: "blur", isAvailable: false, isFocused: true })),
    ).toBe("idle");
    expect(
      tracker.step(
        stepInput({
          autoDictateKey: "blur",
          isAvailable: false,
          isFocused: false,
          wasFocused: true,
        }),
      ),
    ).toBe("idle");
    expect(tracker.step(stepInput({ autoDictateKey: "blur", isFocused: true }))).toBe("idle");
  });

  it("evicts the oldest consumed keys once the cap is exceeded", () => {
    const tracker = createAutoStartDictationTracker(2);
    expect(tracker.step(stepInput({ autoDictateKey: "k1" }))).toBe("start");
    expect(tracker.step(stepInput({ autoDictateKey: "k2" }))).toBe("start");
    expect(tracker.step(stepInput({ autoDictateKey: "k3" }))).toBe("start");
    expect(tracker.isConsumed("k1")).toBe(false);
    expect(tracker.isConsumed("k2")).toBe(true);
    expect(tracker.isConsumed("k3")).toBe(true);
  });
});
