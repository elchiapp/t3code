import type { VoiceInputPhase } from "@t3tools/client-runtime/voice-input";

const MAX_CONSUMED_KEYS = 32;

export interface AutoStartDictationStepInput {
  readonly autoDictateKey: string | undefined;
  readonly isFocused: boolean;
  readonly wasFocused: boolean;
  readonly isAppActive: boolean;
  readonly isAvailable: boolean;
  readonly phase: VoiceInputPhase;
  readonly disabled: boolean;
  readonly hidden: boolean;
  readonly draftHasText: boolean;
}

export function createAutoStartDictationTracker(maxConsumedKeys = MAX_CONSUMED_KEYS) {
  const consumed = new Set<string>();

  const markConsumed = (key: string) => {
    consumed.add(key);
    if (consumed.size > maxConsumedKeys) {
      const oldest = consumed.values().next().value;
      if (oldest !== undefined) consumed.delete(oldest);
    }
  };

  return {
    /** Evaluates whether dictation should start now, updating consumed keys on start or cancellation. */
    step(input: AutoStartDictationStepInput): "start" | "idle" {
      const { autoDictateKey } = input;
      if (!autoDictateKey || consumed.has(autoDictateKey)) return "idle";
      if (input.draftHasText || (!input.isFocused && input.wasFocused)) {
        markConsumed(autoDictateKey);
        return "idle";
      }
      if (!input.isFocused || !input.isAppActive || input.hidden || input.disabled) return "idle";
      if (!input.isAvailable || input.phase !== "idle") return "idle";
      markConsumed(autoDictateKey);
      return "start";
    },
    isConsumed: (key: string) => consumed.has(key),
  };
}
