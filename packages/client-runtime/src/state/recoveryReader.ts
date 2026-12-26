import { ThreadRestoreInput } from "@t3tools/contracts/rpc";
import { type ProjectId } from "@t3tools/contracts/baseSchemas";
import * as Schema from "effect/Schema";
import * as Option from "effect/Option";
export { recoveryHtml } from "./recoveryReader.generated.ts";

const decode = Schema.decodeUnknownOption(ThreadRestoreInput);

// The parent client owns the destination. A document can supply history only.
export function readRecoveryMessage(value: unknown, projectId: ProjectId) {
  if (
    typeof value !== "object" ||
    value === null ||
    !("type" in value) ||
    value.type !== "t3-recovery"
  )
    return null;
  return Option.getOrNull(decode({ ...value, projectId }));
}
