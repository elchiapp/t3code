import type { DeviceSharingStatus } from "@t3tools/contracts";
import { WS_METHODS } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import type { RpcSession } from "../rpc/session.ts";
import { deviceSharing } from "./versions.ts";

// Lifetime belongs to the existing, authenticated connection. Nothing is sent
// until a native client opts in. A relay outage never prevents local approvals.
export const deliverApprovals = Effect.fn("deliverApprovals")(function* (
  url: string,
  session: RpcSession,
) {
  const origin = yield* Effect.try({
    try: () => new URL(url).origin,
    catch: () => ({ _tag: "InvalidOrigin" as const }),
  }).pipe(Effect.orElseSucceed(() => ""));
  if (!origin.startsWith("https://")) return;
  let frames: readonly string[] = [];
  while (true) {
    const send = deviceSharing();
    let state: DeviceSharingStatus | undefined;
    if (send) {
      state = yield* Effect.tryPromise({
        try: () => send({ action: "exchange", origin, frames }),
        catch: () => ({ _tag: "SharingUnavailable" as const }),
      }).pipe(Effect.orElseSucceed(() => undefined));
      frames = [];
      if (state?.outgoing) {
        frames = yield* session.client[WS_METHODS.exchangeApprovalFrames]({
          frame: state.outgoing,
        }).pipe(
          Effect.timeout("8 seconds"),
          Effect.catchCause(() => Effect.succeed([] as readonly string[])),
        );
      }
    }
    yield* Effect.sleep(
      state?.pairing ? "2 seconds" : state?.outgoing ? "6 seconds" : "10 seconds",
    );
  }
});
