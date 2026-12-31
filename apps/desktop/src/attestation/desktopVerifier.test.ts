import "../i18n/messages.ts";
import { describe, expect, it } from "vite-plus/test";
import {
  createCertificateVerifier,
  createDesktopVerifier,
  resolveDesktopSharingPolicy,
} from "./desktopVerifier.ts";
import { ClientAttestationGate, attestationReport } from "@t3tools/client-runtime/attestation";

const origin = "https://vm.example:8446";
const key = "a".repeat(64);
const policy = {
  verifierOrigin: "http://127.0.0.1:3420",
  modelOrigin: "https://vm.example:8447",
  allowedEnvironmentOrigins: [origin, "http://127.0.0.1:3219"],
};
const proof = () => ({
  ready: true,
  modelOrigin: policy.modelOrigin,
  verifiedAt: 0,
  expiresAt: 60_000,
  tlsSpkiSha256: key,
  checks: {
    hardware: { state: "verified" },
    tls_key_commitment: { state: "verified" },
    inference: { state: "verified" },
  },
});
const services = () => ({
  readPolicy: async (): Promise<unknown> => policy,
  readStatus: async (): Promise<unknown> => proof(),
  refresh: async () => {},
  peerKey: async () => key,
  now: () => 0,
});

describe("desktop device verifier boundary", () => {
  it("preserves exact-build approval state and a valid key proof without admitting the request", async () => {
    const verify = createDesktopVerifier({
      ...services(),
      readPolicy: async () => ({ ...policy, inferenceOrigin: "https://inference.example" }),
      readStatus: async () => ({
        ...proof(),
        ready: false,
        checks: { ...proof().checks, hardware: { state: "approval_required" } },
      }),
    });
    const status = await verify({ origin });
    expect(status.phase).toBe("failed");
    expect(status.checks.hardware?.state).toBe("approval_required");
    expect(status.checks.tls_key_commitment?.state).toBe("verified");
    expect(status.message).toContain("system authentication");
    const mac = await verify({ origin: "http://100.64.0.2:3773" });
    expect(mac.phase).toBe("failed");
    expect(mac.checks.hardware?.state).toBe("approval_required");
    expect(mac.checks.environment_connection?.state).toBe("not_configured");
  });
  it("checks the actual transport certificate even when a separate probe would pass", async () => {
    const verify = createCertificateVerifier(services());
    expect(await verify("vm.example", "b".repeat(64), true)).toBe(-2);
    expect(await verify("vm.example", key, true)).toBe(0);
  });
  it("keeps normal certificate validation for hosts without an attestation profile", async () => {
    const verify = createCertificateVerifier(services());
    expect(await verify("vm.example", key, false)).toBe(-2);
    expect(await verify("other.example", key, true)).toBe(-3);
    expect(await verify("other.example", key, false)).toBe(-2);
  });
  it("keeps the approved connection key enforced when fresh attestation is unavailable", async () => {
    const verify = createCertificateVerifier({
      ...services(),
      readPolicy: async () => ({ ...policy, tlsSpkiSha256: key }),
      readStatus: async () => {
        throw new Error("Proof service unavailable");
      },
    });
    expect(await verify("vm.example", key, true)).toBe(0);
    expect(await verify("vm.example", "b".repeat(64), true)).toBe(-2);
    expect(await verify("vm.example", key, false)).toBe(-2);
  });
  it("does not fall back to normal TLS when a configured pin is malformed", async () => {
    const verify = createCertificateVerifier({
      ...services(),
      readPolicy: async () => ({ ...policy, tlsSpkiSha256: "invalid" }),
    });
    expect(await verify("vm.example", key, true)).toBe(-2);
  });
  it("provides the complete native receipt required by the shared send gate", async () => {
    const gate = new ClientAttestationGate(
      createDesktopVerifier(services()),
      () => 0,
      () => 0,
    );
    await gate.authorize(origin);
    expect(gate.canSend(origin)).toBe(true);
  });
  it("accepts complete fresh local proof and the matching environment TLS key", async () => {
    const verify = createDesktopVerifier(services());
    expect((await verify({ origin })).phase).toBe("verified");
  });
  it("treats alternate allowed HTTPS origins on the same VM host as attested", async () => {
    const alternate = "https://vm.example";
    const multiPolicy = {
      ...policy,
      allowedEnvironmentOrigins: ["http://127.0.0.1:3773", origin, alternate],
      inferenceOrigin: "https://inference.example",
    };
    const verify = createDesktopVerifier({
      ...services(),
      readPolicy: async () => multiPolicy,
    });
    const verified = await verify({ origin: alternate });
    expect(verified.phase).toBe("verified");
    expect(verified.targets?.vmOrigin).toBe(alternate);
    expect(verified.checks.environment_connection?.state).toBe("verified");
    const report = attestationReport(verified, true, "Heisenberg", {
      instanceId: "tinfoil",
      label: "Tinfoil",
    });
    expect(report.sections[0]?.result).not.toBe("Not attested");
    expect(report.sections[0]?.result).not.toBe("Not configured");

    const blocked = await createDesktopVerifier({
      ...services(),
      readPolicy: async () => multiPolicy,
      readStatus: async () => ({
        ...proof(),
        ready: false,
        checks: { ...proof().checks, inference: { state: "approval_required" } },
      }),
    })({ origin: alternate });
    expect(blocked.phase).toBe("failed");
    expect(blocked.targets?.vmOrigin).toBe(alternate);

    expect(
      resolveDesktopSharingPolicy({
        ...multiPolicy,
        tlsSpkiSha256: key,
      }),
    ).toEqual({
      origin,
      origins: [origin, alternate],
      modelOrigin: multiPolicy.modelOrigin,
      tlsSpkiSha256: key,
      inferenceOrigin: multiPolicy.inferenceOrigin,
    });
  });
  it("refuses a VM-provided verifier address", async () => {
    const verify = createDesktopVerifier({
      ...services(),
      readPolicy: async () => ({ ...policy, verifierOrigin: "https://vm.example" }),
    });
    expect((await verify({ origin })).phase).toBe("unavailable");
  });
  it("does not let an unlisted environment reuse a verified VM", async () => {
    let reads = 0;
    const verify = createDesktopVerifier({
      ...services(),
      readStatus: async () => {
        reads++;
        return proof();
      },
    });
    expect((await verify({ origin: "https://other.example" })).phase).toBe("unavailable");
    expect(reads).toBe(0);
    const remoteOrigin = "http://100.64.0.2:3773";
    const gate = new ClientAttestationGate(
      verify,
      () => 0,
      () => 0,
    );
    let confirmations = 0;
    gate.setOverrideConfirmation(async () => {
      confirmations++;
      return false;
    });
    expect((await gate.authorizeWithOverride(remoteOrigin, "mac", "tinfoil")).allowed).toBe(true);
    expect(confirmations).toBe(0);
    expect(gate.canSend(remoteOrigin, "tinfoil")).toBe(false);
    expect(gate.hasOverride(remoteOrigin, "mac", "tinfoil")).toBe(false);
    let probes = 0;
    const proxyVerify = createDesktopVerifier({
      ...services(),
      readPolicy: async () => ({ ...policy, inferenceOrigin: "https://inference.example" }),
      peerKey: async () => {
        probes++;
        return key;
      },
    });
    const mac = await proxyVerify({ origin: "http://100.64.0.2:3773" });
    expect(mac.checks.environment_connection?.state).toBe("not_configured");
    expect(mac.checks.hardware?.state).toBe("verified");
    expect(mac.checks["inference:tinfoil"]?.state).toBe("verified");
    expect(mac.targets?.vmOrigin).toBe(origin);
    expect(probes).toBe(0);
  });
  it("rejects a ready boolean without the real checks", async () => {
    const verify = createDesktopVerifier({
      ...services(),
      readStatus: async () => ({ ...proof(), checks: {} }),
    });
    expect((await verify({ origin })).phase).toBe("failed");
  });
  it("rejects evidence for a different inference target", async () => {
    const verify = createDesktopVerifier({
      ...services(),
      readPolicy: async () => ({ ...policy, inferenceOrigin: "https://inference.example" }),
      readStatus: async () => ({ ...proof(), modelOrigin: "https://other.example" }),
    });
    const wrongTarget = await verify({ origin });
    expect(wrongTarget.phase).toBe("failed");
    expect(wrongTarget.checks.inference?.state).toBe("failed");
    const mac = await verify({ origin: "http://100.64.0.2:3773" });
    expect(mac.phase).toBe("failed");
    expect(mac.checks.inference?.state).toBe("failed");
  });
  it("rejects the wrong environment TLS key", async () => {
    const verify = createDesktopVerifier({ ...services(), peerKey: async () => "b".repeat(64) });
    expect((await verify({ origin })).phase).toBe("failed");
  });
  it("rejects expired evidence when renewal fails", async () => {
    const verify = createDesktopVerifier({
      ...services(),
      readStatus: async () => ({ ...proof(), expiresAt: -1 }),
    });
    const expired = await verify({ origin });
    expect(expired.phase).toBe("failed");
    expect(expired.checks.hardware?.state).toBe("expired");
  });
  it("fails closed when the device verifier cannot be reached", async () => {
    const verify = createDesktopVerifier({
      ...services(),
      readStatus: async () => {
        throw new Error("offline");
      },
    });
    expect((await verify({ origin })).phase).toBe("failed");
    const remoteMac = await createDesktopVerifier({
      ...services(),
      readPolicy: async () => ({ ...policy, inferenceOrigin: "https://inference.example" }),
      readStatus: async () => {
        throw new Error("Local verifier is unreachable");
      },
    })({ origin: "https://mac.example" });
    expect(remoteMac.checks.environment_connection?.state).toBe("not_configured");
    expect(remoteMac.checks.verification_service?.detail).toContain(
      "Local verifier is unreachable",
    );
  });
  it("permits an explicitly configured loopback T3 without a remote TLS probe", async () => {
    let probes = 0;
    const verify = createDesktopVerifier({
      ...services(),
      peerKey: async () => {
        probes++;
        return key;
      },
    });
    expect((await verify({ origin: "http://127.0.0.1:3219" })).phase).toBe("verified");
    expect(probes).toBe(0);
    const local = await verify({ origin: "http://127.0.0.1:3219" });
    expect(local.targets?.vmOrigin).toBe(origin);
    expect(local.targets?.proxyOrigin).toBe(policy.modelOrigin);
    expect(local.targets?.inferenceProviderIds).toEqual(["tinfoil"]);
  });
  it("unreadable policy remains a failure rather than missing attestation support", async () => {
    const verify = createDesktopVerifier({
      ...services(),
      readPolicy: async () => {
        throw new Error("missing");
      },
    });
    expect((await verify({ origin })).phase).toBe("failed");
  });
});

describe("composer status for environments and providers without a TEE", () => {
  const tinfoilPolicy = { ...policy, inferenceOrigin: "https://inference.example" };
  const blockedProof = () => ({
    ...proof(),
    ready: false,
    checks: { ...proof().checks, inference: { state: "approval_required" } },
  });
  const setup = (readStatus: () => Promise<unknown> = async () => proof()) => {
    const verify = createDesktopVerifier({
      ...services(),
      readPolicy: async () => tinfoilPolicy,
      readStatus,
    });
    const gate = new ClientAttestationGate(
      verify,
      () => 0,
      () => 0,
    );
    let confirmations = 0;
    gate.setOverrideConfirmation(async () => {
      confirmations++;
      return false;
    });
    let reviews = 0;
    gate.onVersionReviewRequired(() => {
      reviews++;
    });
    const report = (target: string, instanceId: string, label: string) => {
      const status = gate.get(target, instanceId);
      return attestationReport(status, status.phase === "verified", "Mac", { instanceId, label });
    };
    return { gate, report, confirmations: () => confirmations, reviews: () => reviews };
  };
  const neutral = (report: ReturnType<ReturnType<typeof setup>["report"]>) => {
    expect(report.tone).toBe("gray");
    expect(report.actionLabel).toBeUndefined();
    expect(report.needsApproval).toBe(false);
    expect(report.reviewComponents).toEqual([]);
    expect(report.label).not.toMatch(/fail|issue/i);
    expect(report.summary).not.toMatch(/fail(ed)?\b(?!ure\.)|did not complete/i);
  };

  const unattestedProviders = [
    { instanceId: "claudeAgent", label: "Claude", suffix: "no TEE" },
    { instanceId: "codex", label: "Codex", suffix: "no TEE" },
    { instanceId: "antigravity", label: "Antigravity", suffix: "not configured" },
  ] as const;

  it.each(unattestedProviders)(
    "local Mac + $label is neutral and sends without an override",
    async ({ instanceId, label, suffix }) => {
      for (const readStatus of [async () => proof(), async () => blockedProof()]) {
        const local = "http://127.0.0.1:3219";
        const t = setup(readStatus);
        const authorization = await t.gate.authorizeWithOverride(local, "chat", instanceId);
        expect(authorization.allowed).toBe(true);
        expect(authorization.requiresOverride).toBe(false);
        expect(t.confirmations()).toBe(0);
        expect(t.reviews()).toBe(0);
        expect(t.gate.hasOverride(local, "chat", instanceId)).toBe(false);
        const report = t.report(local, instanceId, label);
        neutral(report);
        expect(report.label).toBe(`Local device · ${label}: ${suffix}`);
      }
    },
  );

  it.each(unattestedProviders)(
    "another Mac outside the attestation policy + $label is neutral, even after a verifier error",
    async ({ instanceId, label }) => {
      // e.g. the Pro opened from the Air over Tailscale while the Tinfoil proof is healthy.
      const mac = "http://100.64.0.2:3773";
      let broken = false;
      const t = setup(async () => {
        if (broken) throw new Error("Proof service unavailable");
        return proof();
      });
      expect((await t.gate.authorizeWithOverride(mac, "chat", instanceId)).allowed).toBe(true);
      expect(t.confirmations()).toBe(0);
      neutral(t.report(mac, instanceId, label));
      expect(t.report(mac, instanceId, label).sections[0]!.result).toBe("Not attested");
      broken = true;
      await t.gate.refresh(mac);
      expect((await t.gate.authorizeWithOverride(mac, "chat", instanceId)).allowed).toBe(true);
      expect(t.confirmations()).toBe(0);
      neutral(t.report(mac, instanceId, label));
    },
  );

  it("local Mac + Tinfoil waiting for approval stays blocked with the approval review", async () => {
    const local = "http://127.0.0.1:3219";
    const t = setup(async () => blockedProof());
    const authorization = await t.gate.authorizeWithOverride(local, "chat", "tinfoil");
    expect(authorization.allowed).toBe(false);
    expect(authorization.requiresOverride).toBe(false);
    expect(t.reviews()).toBe(1);
    expect(t.confirmations()).toBe(0);
    const report = t.report(local, "tinfoil", "Tinfoil");
    expect(report.tone).toBe("red");
    expect(report.needsApproval).toBe(true);
    expect(report.reviewComponents).toContain("inference-release");
    expect(report.label).toBe("Tinfoil update needs approval");
    expect(report.actionLabel).toBe("Review update");
  });

  it("another Mac + Tinfoil waiting for approval stays blocked", async () => {
    const mac = "http://100.64.0.2:3773";
    const t = setup(async () => blockedProof());
    expect((await t.gate.authorizeWithOverride(mac, "chat", "tinfoil")).allowed).toBe(false);
    expect(t.reviews()).toBe(1);
    expect(t.report(mac, "tinfoil", "Tinfoil").actionLabel).toBe("Review update");
  });

  it("the attested VM with failing hardware is still a failure for every provider", async () => {
    const t = setup(async () => ({
      ...proof(),
      ready: false,
      checks: { ...proof().checks, hardware: { state: "failed", detail: "Bad signature" } },
    }));
    for (const [instanceId, label] of [
      ["claudeAgent", "Claude"],
      ["tinfoil", "Tinfoil"],
    ] as const) {
      expect((await t.gate.authorizeWithOverride(origin, "chat", instanceId)).allowed).toBe(false);
      expect(t.gate.canProceed(origin, instanceId)).toBe(false);
      const report = t.report(origin, instanceId, label);
      expect(report.tone).toBe("red");
      expect(report.label).toBe("VM hardware verification failed");
      expect(report.actionLabel).toBe("Review issue");
    }
    expect(t.confirmations()).toBeGreaterThan(0);
  });

  it("the attested VM cannot be passed off as an unattested environment", async () => {
    const gate = new ClientAttestationGate(
      async () => ({
        origin,
        phase: "verified",
        message: "Verified",
        verifiedAt: 0,
        expiresAt: 60_000,
        targets: { vmOrigin: origin, proxyOrigin: policy.modelOrigin, inferenceProviderIds: [] },
        checks: { ...proof().checks, environment_connection: { state: "not_configured" } },
      }),
      () => 0,
      () => 0,
    );
    const status = await gate.refresh(origin);
    expect(status.phase).toBe("failed");
    expect(status.checks).toEqual({});
    expect(gate.canProceed(origin, "claudeAgent")).toBe(false);
  });
});
