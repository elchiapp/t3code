import * as Schema from "effect/Schema";

export const AttestationRequest = Schema.Struct({
  origin: Schema.String,
  refresh: Schema.optionalKey(Schema.Boolean),
});
export type AttestationRequest = typeof AttestationRequest.Type;

export const AttestationCheck = Schema.Struct({
  state: Schema.String,
  detail: Schema.optionalKey(Schema.String),
});

export const AttestationStatus = Schema.Struct({
  origin: Schema.String,
  phase: Schema.Literals(["checking", "verified", "failed", "expired", "unavailable"]),
  message: Schema.String,
  verifiedAt: Schema.NullOr(Schema.Number),
  expiresAt: Schema.NullOr(Schema.Number),
  checks: Schema.Record(Schema.String, AttestationCheck),
  targets: Schema.optionalKey(
    Schema.Struct({
      vmOrigin: Schema.String,
      proxyOrigin: Schema.String,
      inferenceOrigin: Schema.optionalKey(Schema.String),
      inferenceProviderIds: Schema.Array(Schema.String),
    }),
  ),
});
export type AttestationStatus = typeof AttestationStatus.Type;

export const AttestationReviewLink = Schema.Struct({
  label: Schema.String,
  url: Schema.String,
  kind: Schema.Literals(["changes", "source", "evidence", "vendor"]),
});

export const AttestationVersionReview = Schema.Struct({
  id: Schema.String,
  origin: Schema.String,
  component: Schema.Literals(["vm-firmware", "inference-release"]),
  targetOrigin: Schema.String,
  binding: Schema.String,
  vendor: Schema.String,
  title: Schema.String,
  version: Schema.String,
  fingerprint: Schema.String,
  previousVersion: Schema.NullOr(Schema.String),
  previousFingerprint: Schema.NullOr(Schema.String),
  eligible: Schema.Boolean,
  approvalState: Schema.Literals(["approved", "required", "revoked", "rejected"]),
  explanation: Schema.String,
  changes: Schema.Array(Schema.String),
  links: Schema.Array(AttestationReviewLink),
  sourceAvailability: Schema.String,
  expiresAt: Schema.Number,
});
export type AttestationVersionReview = typeof AttestationVersionReview.Type;

export const AttestationVersionDecision = Schema.Struct({
  reviewId: Schema.String,
  action: Schema.Literals(["approve", "revoke", "cancel"]),
});
export type AttestationVersionDecision = typeof AttestationVersionDecision.Type;

export const DeviceVersionDecisionRecord = Schema.Struct({
  component: Schema.Literals(["vm-firmware", "inference-release"]),
  targetOrigin: Schema.String,
  binding: Schema.String,
  version: Schema.String,
  fingerprint: Schema.String,
  action: Schema.Literals(["approve", "revoke"]),
  decidedAt: Schema.Number,
});
export type DeviceVersionDecisionRecord = typeof DeviceVersionDecisionRecord.Type;

// The server relays short-lived, untrusted public envelopes. Only a native app can decide.
export const ApprovalFrame = Schema.String.check(Schema.isMaxLength(8192));
const PeerLabel = Schema.Literals([
  "MacBook Pro",
  "MacBook Air",
  "Mac",
  "iPhone",
  "iPad",
  "Android",
  "Linux",
]);
export type ApprovalLabel = typeof PeerLabel.Type;
const PeerID = Schema.String.check(Schema.isMaxLength(64));
export const ApprovalPeer = Schema.Struct({
  id: PeerID,
  label: PeerLabel,
  code: Schema.String,
  ready: Schema.Boolean,
});
export type ApprovalPeer = typeof ApprovalPeer.Type;
export const DeviceSharingRequest = Schema.Union([
  Schema.Struct({ action: Schema.Literals(["status", "start", "stop"]) }),
  Schema.Struct({ action: Schema.Literal("trust"), id: PeerID, code: Schema.String }),
  Schema.Struct({ action: Schema.Literal("unpair"), id: PeerID }),
  Schema.Struct({
    action: Schema.Literal("share"),
    reviewId: Schema.String,
    targets: Schema.Array(PeerID).check(Schema.isMaxLength(6)),
  }),
  Schema.Struct({
    action: Schema.Literal("exchange"),
    origin: Schema.String,
    frames: Schema.Array(ApprovalFrame).check(Schema.isMaxLength(16)),
  }),
]);
export type DeviceSharingRequest = typeof DeviceSharingRequest.Type;
export const DeviceSharingStatus = Schema.Struct({
  pairing: Schema.Boolean,
  online: Schema.Boolean,
  offers: Schema.Array(ApprovalPeer),
  peers: Schema.Array(ApprovalPeer),
  outgoing: Schema.optionalKey(ApprovalFrame),
  policyChanged: Schema.optionalKey(Schema.Boolean),
});
export type DeviceSharingStatus = typeof DeviceSharingStatus.Type;
export type DeviceSharing = (request: DeviceSharingRequest) => Promise<DeviceSharingStatus>;
