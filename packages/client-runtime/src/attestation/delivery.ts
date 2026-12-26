import type { DeviceSharingStatus } from "@t3tools/contracts/attestation";
import { WS_METHODS } from "@t3tools/contracts/rpc";
import * as Effect from "effect/Effect";
import * as Queue from "effect/Queue";
import type { RpcSession } from "../rpc/session.ts";
import { deviceSharing, subscribeDeviceSharingActivity } from "./versions.ts";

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

  const wake = yield* Queue.dropping<void>(1);
  return yield* Effect.acquireUseRelease(
    Effect.sync(() =>
      subscribeDeviceSharingActivity(() => {
        Queue.offerUnsafe(wake, undefined);
      }),
    ),
    () =>
      Effect.gen(function* () {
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
              const received = yield* session.client[WS_METHODS.exchangeApprovalFrames]({
                frame: state.outgoing,
              }).pipe(
                Effect.timeout("8 seconds"),
                Effect.catchCause(() => Effect.succeed([] as readonly string[])),
              );
              // Apply any returned frames immediately (e.g. offline approvals fetched on connect)
              // instead of waiting another poll interval before verifying them locally.
              if (received.length > 0) {
                state = yield* Effect.tryPromise({
                  try: () => send({ action: "exchange", origin, frames: received }),
                  catch: () => ({ _tag: "SharingUnavailable" as const }),
                }).pipe(Effect.orElseSucceed(() => state));
              }
            }
          }
          const delay = state?.pairing ? "2 seconds" : state?.outgoing ? "6 seconds" : "10 seconds";
          yield* Queue.take(wake).pipe(Effect.timeoutOption(delay));
        }
      }),
    (unsubscribe) => Effect.sync(unsubscribe),
  );
});
