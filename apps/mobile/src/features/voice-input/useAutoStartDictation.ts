import type { VoiceInputPhase } from "@t3tools/client-runtime/voice-input";
import { useIsFocused } from "@react-navigation/native";
import { useEffect, useRef } from "react";
import { Keyboard } from "react-native";

import { useAppActive } from "../../lib/appState";
import { createAutoStartDictationTracker } from "./autoStartDictation";

const appAutoStartDictationTracker = createAutoStartDictationTracker();

/**
 * Starts dictation once for a launch-requested key (such as the Dictate quick action) as soon as
 * the composer is focused, in the active foreground, and has a ready transcriber.
 */
export function useAutoStartDictation(input: {
  readonly autoDictateKey: string | undefined;
  readonly isAvailable: boolean;
  readonly phase: VoiceInputPhase;
  readonly disabled: boolean;
  readonly hidden: boolean;
  readonly draftHasText: boolean;
  readonly onStart: () => void;
}): void {
  const { autoDictateKey, isAvailable, phase, disabled, hidden, draftHasText, onStart } = input;
  const isFocused = useIsFocused();
  const isAppActive = useAppActive();
  const wasFocusedRef = useRef(false);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- triggers voice recording once when the screen is active and the transcriber is ready, or cancels if the user types or navigates away
  useEffect(() => {
    const decision = appAutoStartDictationTracker.step({
      autoDictateKey,
      isFocused,
      wasFocused: wasFocusedRef.current,
      isAppActive,
      isAvailable,
      phase,
      disabled,
      hidden,
      draftHasText,
    });
    if (isFocused) {
      wasFocusedRef.current = true;
    }
    if (decision === "start") {
      Keyboard.dismiss();
      onStart();
    }
  }, [
    autoDictateKey,
    disabled,
    draftHasText,
    hidden,
    isAppActive,
    isAvailable,
    isFocused,
    onStart,
    phase,
  ]);
}
