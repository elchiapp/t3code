import * as Crypto from "expo-crypto";
import * as SecureStore from "expo-secure-store";
import type { DeviceKeys } from "@t3tools/client-runtime/attestation";
import { requireOptionalNativeModule } from "expo";
import { Platform } from "react-native";
import * as Schema from "effect/Schema";
import type { MobileProofPolicy } from "./deviceVerifier";

interface NativeAttestation {
  approvalKey?(create: boolean): Promise<string>;
  verifyApproval?(key: string, body: string, signature: string): Promise<boolean>;
  signApproval?(body: string, reason: string): Promise<string | null>;
  policy(): unknown;
  transportProtected(): boolean;
  authenticateOwner?(reason: string): Promise<boolean>;
  cancelAuthentication?(): void;
}

export interface BundledMobilePolicy extends MobileProofPolicy {
  readonly verifierSha256: string;
}

const native = requireOptionalNativeModule<NativeAttestation>("T3Attestation");
const decodePolicy = Schema.decodeUnknownSync(
  Schema.Struct({
    environmentOrigins: Schema.Array(Schema.String),
    proofOrigin: Schema.String,
    modelOrigin: Schema.String,
    inferenceOrigin: Schema.optionalKey(Schema.String),
    tlsSpkiSha256: Schema.String,
    verifierSha256: Schema.String,
    inferenceProviderIds: Schema.optionalKey(Schema.Array(Schema.String)),
  }),
);

export function readBundledMobilePolicy(): BundledMobilePolicy {
  if (!native) throw new Error("The native attestation module is missing.");
  const raw = native.policy();
  const policy = decodePolicy(typeof raw === "string" ? JSON.parse(raw) : raw);
  if (
    !policy ||
    !Array.isArray(policy.environmentOrigins) ||
    !/^[a-f0-9]{64}$/.test(policy.verifierSha256 ?? "") ||
    !/^[a-f0-9]{64}$/.test(policy.tlsSpkiSha256 ?? "")
  )
    throw new Error("The signed app has no trusted verification policy.");
  return policy;
}

export function nativeTransportProtected(): boolean {
  return ["ios", "android"].includes(Platform.OS) && native?.transportProtected() === true;
}

export async function authenticateAttestationOwner(reason: string): Promise<boolean> {
  if (!native?.authenticateOwner)
    throw new Error("Device authentication is unavailable in this app build.");
  return native.authenticateOwner(reason);
}

export function cancelAttestationAuthentication(): void {
  native?.cancelAuthentication?.();
}

export function pairedDeviceKeys(): DeviceKeys | undefined {
  if (
    !native?.approvalKey ||
    !native.signApproval ||
    !native.verifyApproval ||
    !nativeTransportProtected() ||
    (Platform.OS === "android" && Number(Platform.Version) < 30)
  )
    return undefined;
  const store = "t3-attested-approved-devices-v2";
  return {
    label: Platform.OS === "ios" ? (Platform.isPad ? "iPad" : "iPhone") : "Android",
    random: () => Crypto.randomUUID(),
    hash: (text) => Crypto.digestStringAsync(Crypto.CryptoDigestAlgorithm.SHA256, text),
    publicKey: (create) => native.approvalKey!(create),
    verify: (key, text, signature) => native.verifyApproval!(key, text, signature),
    sign: async (text, reason) => {
      const result = await native.signApproval!(text, reason);
      if (!result) throw new Error("Device authentication cancelled.");
      return result;
    },
    load: () => SecureStore.getItemAsync(store),
    save: (data) =>
      SecureStore.setItemAsync(store, data, {
        keychainAccessible: SecureStore.WHEN_UNLOCKED_THIS_DEVICE_ONLY,
      }),
    loadState: (slot) => {
      if (!/^[a-z0-9-]+$/.test(slot))
        return Promise.reject(new Error("Invalid device state slot."));
      return SecureStore.getItemAsync(`t3-attested-approval-${slot}-v2`);
    },
    saveState: (slot, data) => {
      if (!/^[a-z0-9-]+$/.test(slot))
        return Promise.reject(new Error("Invalid device state slot."));
      const key = `t3-attested-approval-${slot}-v2`;
      if (data === null) return SecureStore.deleteItemAsync(key);
      return SecureStore.setItemAsync(key, data, {
        keychainAccessible: SecureStore.WHEN_UNLOCKED_THIS_DEVICE_ONLY,
      });
    },
  };
}
