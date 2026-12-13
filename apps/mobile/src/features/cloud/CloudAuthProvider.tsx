import { ClerkProvider, getClerkInstance } from "@clerk/expo";
import { resourceCache } from "@clerk/expo/resource-cache";
import { tokenCache } from "@clerk/expo/token-cache";
import * as Notifications from "expo-notifications";
import * as Effect from "effect/Effect";
import { useEffect, type ReactNode } from "react";
import { Platform } from "react-native";

import { runtime } from "../../lib/runtime";
import { supportsAgentAwarenessPush } from "../agent-awareness/capabilities";
import { requestAgentNotificationPermission } from "../agent-awareness/notificationPermissions";
import {
  refreshAgentAwarenessRegistration,
  setAgentAwarenessRelayTokenProvider,
} from "../agent-awareness/remoteRegistration";
import { cloudAccountService, deactivateCloudRelayAccount } from "./cloudAccountService";
import { resolveCloudPublicConfig } from "./publicConfig";

const cloudConfig = resolveCloudPublicConfig();
// Build-time constant: null when this build has no cloud config.
const publishableKey = cloudConfig.relay.url ? cloudConfig.clerk.publishableKey : null;
// Self-hosted private push relay without Clerk.
const privatePushToken =
  !publishableKey && cloudConfig.relay.url ? cloudConfig.relay.clientToken : null;

if (publishableKey) {
  // The same native singleton ClerkProvider renders with, so the service
  // observes it for the app's lifetime without a React subscription. Clerk
  // reads the resource cache only when this creates the singleton; without
  // it, a launch load that fails offline is never retried.
  cloudAccountService.attach(
    getClerkInstance({ publishableKey, __experimental_resourceCache: resourceCache }),
  );
} else if (privatePushToken) {
  setAgentAwarenessRelayTokenProvider(() => Promise.resolve(privatePushToken), "t3-private-push");
} else {
  // Without cloud config no account can ever activate, so drop anything a
  // previous build with cloud enabled left registered.
  deactivateCloudRelayAccount();
}

let privatePushPromptAttempted = false;

async function promptPrivatePushPermissions(): Promise<void> {
  try {
    const existing = await Notifications.getPermissionsAsync();
    if (existing.granted) {
      await runtime.runPromiseExit(refreshAgentAwarenessRegistration());
      return;
    }
    if (String(existing.status) !== "undetermined" || !existing.canAskAgain) {
      return;
    }
    await runtime.runPromiseExit(
      requestAgentNotificationPermission.pipe(
        Effect.tap((permission) =>
          permission.type === "granted" ? refreshAgentAwarenessRegistration() : Effect.void,
        ),
      ),
    );
  } catch {
    // Ignore startup permission check failures; the user can retry in Settings -> Notifications.
  }
}

function PrivatePushBootstrap() {
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- triggers the one-time iOS notification permission sheet on first launch after splash
  useEffect(() => {
    if (privatePushPromptAttempted || Platform.OS !== "ios" || !supportsAgentAwarenessPush()) {
      return;
    }
    privatePushPromptAttempted = true;
    const timer = setTimeout(() => {
      void promptPrivatePushPermissions();
    }, 1_500);
    return () => clearTimeout(timer);
  }, []);

  return null;
}

export function CloudAuthProvider(props: { readonly children: ReactNode }) {
  if (!publishableKey) {
    if (privatePushToken) {
      return (
        <>
          <PrivatePushBootstrap />
          {props.children}
        </>
      );
    }
    return props.children;
  }

  return (
    <ClerkProvider
      publishableKey={publishableKey}
      tokenCache={tokenCache}
      __experimental_resourceCache={resourceCache}
    >
      {props.children}
    </ClerkProvider>
  );
}
