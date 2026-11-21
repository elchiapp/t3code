import { msg } from "gt-i18n";
import { mFallback } from "gt-i18n";
import { attestationScope, failedAttestation, missingAttestation } from "./scope.ts";
import type { AttestationStatus } from "@t3tools/contracts";

export interface AttestationProvider {
  readonly instanceId: string;
  readonly label: string;
}

interface Row {
  readonly title: string;
  readonly result: string;
  readonly tone: "green" | "yellow" | "red" | "gray";
  readonly explanation: string;
  readonly detail?: string | undefined;
}

function result(state?: string): string {
  switch (state) {
    case "verified":
      return mFallback(msg("Verified"));
    case "failed":
      return mFallback(msg("Failed"));
    case "not_offered":
      return mFallback(msg("Not offered"));
    case "not_configured":
      return mFallback(msg("Not configured"));
    case "expired":
      return mFallback(msg("Expired"));
    case "unavailable":
      return mFallback(msg("Not verified"));
    case "checking":
      return mFallback(msg("Checking"));
    case "approval_required":
      return mFallback(msg("Approval required"));
    default:
      return mFallback(msg("Not verified"));
  }
}

function verificationIssue(
  status: AttestationStatus,
  keys: ReadonlyArray<string>,
  provider: string,
) {
  const key = ["verification_service", ...keys].find((name) =>
    ["failed", "unavailable", "expired"].includes(status.checks[name]?.state ?? ""),
  );
  const check = key ? status.checks[key] : undefined;
  const rawDetail = check?.detail?.replace(/\s+/g, " ").slice(0, 220);
  const detail = rawDetail && !/[.!?]$/.test(rawDetail) ? rawDetail + "." : rawDetail;
  if (/HTTP 429|rate.limit|too many requests/i.test(detail ?? ""))
    return {
      title:
        key === "inference"
          ? mFallback(msg("{value1} verification is busy", { value1: provider }))
          : mFallback(msg("VM proof service is busy")),
      summary: mFallback(
        msg("Wait a few seconds, then check again. Your version approvals have not changed."),
      ),
    };
  if (key === "verification_service")
    return {
      title: mFallback(msg("Local verifier is unavailable")),
      summary: detail
        ? mFallback(msg("{value1} Restart T3 or check again.", { value1: detail }))
        : mFallback(msg("Restart T3, then check again.")),
    };
  if (check?.state === "expired" || status.phase === "expired")
    return {
      title: mFallback(msg("Verification expired")),
      summary: mFallback(msg("The last check is too old. Check again to get fresh evidence.")),
    };
  const name =
    key === "inference"
      ? provider
      : key === "hardware"
        ? "VM hardware"
        : key === "tls_key_commitment" || key === "environment_connection"
          ? "VM connection"
          : "Connection";
  return {
    title: mFallback(msg("{value1} verification failed", { value1: name })),
    summary: detail
      ? mFallback(msg("{value1} Check again.", { value1: detail }))
      : mFallback(msg("The check did not complete. Check again; technical details are below.")),
  };
}

export function attestationReport(
  status: AttestationStatus,
  canSend: boolean,
  environmentLabel?: string,
  provider?: AttestationProvider,
) {
  let local = false;
  try {
    local = ["127.0.0.1", "localhost", "[::1]"].includes(new URL(status.origin).hostname);
  } catch {}
  const targets = status.targets;
  const covered =
    provider === undefined ||
    targets?.inferenceProviderIds.includes(provider.instanceId) === true ||
    status.checks[`inference:${provider.instanceId}`] !== undefined;
  const directService = !covered
    ? provider?.instanceId === "codex"
      ? "ChatGPT / OpenAI"
      : provider?.instanceId === "claudeAgent"
        ? "Claude / Anthropic"
        : undefined
    : undefined;
  const providerName = (provider?.label ?? "Selected inference provider").replace(
    /^tinfoil(?:\s*·.*| via .*)?$/i,
    "Tinfoil",
  );
  const currentResult = (state?: string) =>
    state === "verified" && status.phase === "expired"
      ? "Expired"
      : state === "verified" && status.phase === "checking"
        ? "Checking"
        : result(state);
  const inferenceState = status.checks.inference?.state;
  const inferenceResult = directService
    ? "TEE attestation not offered"
    : !covered
      ? "TEE attestation not configured"
      : inferenceState === undefined && status.phase === "checking"
        ? "Checking"
        : currentResult(inferenceState);
  const platformPassed =
    status.phase !== "expired" &&
    status.phase !== "checking" &&
    ["environment_connection", "hardware", "tls_key_commitment"].every(
      (key) => status.checks[key]?.state === "verified",
    );
  const row = (key: string, title: string, explanation: string): Row => {
    const state = status.checks[key]?.state;
    const assumed =
      ["proxy_workload", "key_custody", "inference_route"].includes(key) &&
      (state === undefined || state === "not_configured");
    const label = assumed ? "Trusted assumption" : currentResult(state);
    return {
      title,
      explanation,
      result: label,
      tone:
        label === "Verified"
          ? "green"
          : assumed
            ? "yellow"
            : ["failed", "expired", "unavailable", "approval_required"].includes(state ?? "")
              ? "red"
              : missingAttestation(state)
                ? "gray"
                : "yellow",
      detail: status.checks[key]?.detail,
    };
  };
  const unconfiguredEnvironment =
    missingAttestation(status.checks.environment_connection?.state) ||
    (!local && targets !== undefined && status.origin !== targets.vmOrigin);
  const platformRows = unconfiguredEnvironment
    ? [
        {
          ...row(
            "environment_connection",
            "Environment attestation",
            "No trusted attestation verifier is configured for this environment. This is not a failed verification.",
          ),
          result:
            status.checks.environment_connection?.state === "not_offered"
              ? "Not offered"
              : "Not configured",
          tone: "gray" as const,
        },
      ]
    : local
      ? [
          row(
            "environment_connection",
            "Local connection",
            "Agents and tools run on this device. A local connection is not hardware attestation.",
          ),
        ]
      : [
          row(
            "environment_connection",
            "Environment connection",
            "Checks that this connection reaches the paired environment.",
          ),
          row(
            "hardware",
            "VM hardware",
            "Checks the VM hardware signature, fresh challenge and approved launch and firmware policy.",
          ),
          row(
            "tls_key_commitment",
            "Connection key",
            "Checks that the VM hardware proof commits to the key used for this encrypted connection.",
          ),
          row(
            "proxy_workload",
            "VM software",
            "The operating system, agents and proxy inside this VM are trusted. Their application code is not independently measured.",
          ),
          row(
            "key_custody",
            "Exclusive key custody",
            "The trusted VM manages its private keys. Separate proof that they were never copied is outside the current scope.",
          ),
        ];
  const inferenceRows: Row[] = directService
    ? [
        {
          title: mFallback(msg("TEE attestation")),
          result: "Not offered",
          tone: "gray",
          explanation:
            "This connection does not offer TEE attestation. This is not a verification failure.",
        },
      ]
    : !covered
      ? [
          {
            title: mFallback(msg("TEE attestation")),
            result: "Not configured",
            tone: "gray",
            explanation:
              "No trusted verifier is configured for this provider. This does not establish whether its service uses a TEE.",
          },
        ]
      : [
          row(
            "inference",
            "Inference hardware, keys and release",
            "Independently checks the selected inference endpoint's TEE evidence, encryption keys and approved software release.",
          ),
          ...((local || unconfiguredEnvironment) && targets
            ? [
                row(
                  "hardware",
                  "Proxy VM hardware",
                  `This proof describes the inference proxy at ${targets.vmOrigin}, not this local environment.`,
                ),
                row(
                  "tls_key_commitment",
                  "Proxy connection key",
                  "Checks the key commitment for the confidential VM used as an inference proxy.",
                ),
              ]
            : []),
          row(
            "inference_route",
            "Actual request routing",
            "The trusted agent and VM proxy route the requests. Endpoint attestation does not independently prove that application behavior.",
          ),
        ];
  const allVerified =
    canSend && [...platformRows, ...inferenceRows].every((item) => item.result === "Verified");
  const platformSummary = unconfiguredEnvironment
    ? "This environment is not attested. Inference is checked separately."
    : local
      ? "Local device. No confidential-VM attestation applies to this environment."
      : platformPassed
        ? "Required VM hardware and connection checks passed. Software inside this VM is trusted."
        : "VM hardware or connection verification has not passed. See the individual results below.";
  const contextualLabel = provider
    ? `${local ? "Local device" : unconfiguredEnvironment ? "Environment: not attested" : platformPassed ? "VM verified" : "VM not verified"} · ${
        directService
          ? `${providerName}: no TEE`
          : !covered
            ? `${providerName}: not configured`
            : inferenceResult === "Verified"
              ? providerName
              : `${providerName}: ${inferenceResult.toLowerCase()}`
      }`
    : undefined;
  const scopedStatus: AttestationStatus = covered
    ? status
    : {
        ...status,
        checks: {
          ...status.checks,
          inference: { state: directService ? "not_offered" : "not_configured" },
        },
      };
  const scope = attestationScope(scopedStatus);
  const active = scope.required.filter(
    (key) => !missingAttestation(scopedStatus.checks[key]?.state),
  );
  const tone = failedAttestation(scopedStatus)
    ? "red"
    : allVerified
      ? "green"
      : active.length > 0
        ? "yellow"
        : "gray";
  const pending = status.phase === "checking";
  const label =
    contextualLabel ??
    (pending
      ? "Verifying connection"
      : allVerified
        ? "Attestation verified"
        : canSend
          ? "Attestation incomplete"
          : status.phase === "expired" || status.phase === "verified"
            ? "Verification expired"
            : status.phase === "unavailable"
              ? "Verification unavailable"
              : "Verification failed");
  const reviewComponents: Array<"vm-firmware" | "inference-release"> = [
    ...(scope.required.includes("hardware") ? ["vm-firmware" as const] : []),
    ...(scope.required.includes("inference") ? ["inference-release" as const] : []),
  ];
  const firmwareApproval =
    reviewComponents.includes("vm-firmware") &&
    scopedStatus.checks.hardware?.state === "approval_required";
  const inferenceApproval =
    reviewComponents.includes("inference-release") &&
    scopedStatus.checks.inference?.state === "approval_required";
  const needsApproval = firmwareApproval || inferenceApproval;
  const issue = verificationIssue(scopedStatus, scope.required, providerName);
  const actionableLabel =
    firmwareApproval && inferenceApproval
      ? "Updates need approval"
      : firmwareApproval
        ? "Private server update needs approval"
        : inferenceApproval
          ? `${providerName} update needs approval`
          : tone === "red"
            ? issue.title
            : label;
  const summary = needsApproval
    ? "A new version is waiting for your approval."
    : pending
      ? "Checking your connection…"
      : tone === "red"
        ? issue.summary
        : tone === "gray"
          ? "No attestation applies to this environment and AI service. This is not a failure."
          : tone === "yellow"
            ? "Hardware checks passed. Software and request routing remain trusted assumptions."
            : "The available checks passed.";
  return {
    label: actionableLabel,
    summary,
    needsApproval,
    reviewComponents,
    actionLabel: needsApproval
      ? mFallback(msg("Review update"))
      : tone === "red"
        ? mFallback(msg("Review issue"))
        : undefined,
    allVerified,
    tone,
    pending,
    sections: [
      {
        title: mFallback(msg("Agent environment")),
        name: environmentLabel ?? status.origin,
        origin: status.origin,
        summary: platformSummary,
        result: unconfiguredEnvironment
          ? "Not attested"
          : local
            ? "Local device"
            : platformPassed
              ? "Verified"
              : "Not verified",
        tone:
          unconfiguredEnvironment || local
            ? ("gray" as const)
            : platformPassed
              ? ("green" as const)
              : ("red" as const),
        rows: platformRows,
      },
      {
        title: mFallback(msg("Inference endpoint")),
        name: directService ?? providerName,
        origin: covered ? targets?.inferenceOrigin : undefined,
        summary: covered ? mFallback(msg("Confidential compute")) : inferenceResult,
        result: directService ? "No TEE" : !covered ? "Not configured" : inferenceResult,
        tone:
          directService ||
          !covered ||
          missingAttestation(inferenceState) ||
          (inferenceState === undefined && !targets)
            ? ("gray" as const)
            : inferenceResult === "Verified"
              ? ("green" as const)
              : pending
                ? ("yellow" as const)
                : ("red" as const),
        route: covered && targets ? `Via inference proxy: ${targets.proxyOrigin}` : undefined,
        rows: inferenceRows,
      },
    ],
  };
}
