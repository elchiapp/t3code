import type { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { useEnvironmentHttpBaseUrl } from "../state/environments";
import { useOriginAttestation } from "./useOriginAttestation";
export function useAttestation(
  environmentId: EnvironmentId,
  threadId: ThreadId | null,
  instanceId?: string,
) {
  return useOriginAttestation(useEnvironmentHttpBaseUrl(environmentId), threadId, instanceId);
}
