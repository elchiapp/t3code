// oxlint-disable effecttsgo/node-builtin-import -- Synthetic signing keys exercise the native P-256 wire format with no device enrollment.
import * as NodeCrypto from "node:crypto";
import { expect, it } from "vite-plus/test";
import type {
  ApprovalLabel,
  AttestationVersionReview as Review,
  DeviceVersionDecisionRecord as Decision,
} from "@t3tools/contracts/attestation";
import { createDeviceSharing, type SharingPolicy } from "./sharing.ts";
import { createDeviceApprovalController } from "./approvals.ts";

const defaultPolicy: SharingPolicy = {
  origin: "https://vm.example:8446",
  origins: ["https://vm.example:8446", "https://vm.example"],
  modelOrigin: "https://vm.example:8447",
  tlsSpkiSha256: "b".repeat(64),
  inferenceOrigin: "https://inference.tinfoil.sh",
};
function fixture(label: ApprovalLabel, initialPolicy: SharingPolicy = defaultPolicy) {
  let activePolicy = initialPolicy;
  const key = NodeCrypto.generateKeyPairSync("ec", { namedCurve: "prime256v1" });
  const pub = key.publicKey
    .export({ format: "der", type: "spki" })
    .subarray(-65)
    .toString("base64");
  let devices: string | null = null;
  const slots = new Map<string, string>();
  let entries: readonly Decision[] = [];
  let writes = 0,
    ms = 1_000_000;
  let different = false,
    deny = false,
    failNextWrite = false,
    versionSuffix = "199";
  function review(component: Review["component"], reviewOrigin = activePolicy.origin): Review {
    const vm = component === "vm-firmware";
    return {
      id: "",
      origin: reviewOrigin,
      component,
      targetOrigin: vm ? activePolicy.modelOrigin : activePolicy.inferenceOrigin!,
      binding: vm ? activePolicy.tlsSpkiSha256 : "tinfoilsh/confidential-model-router",
      vendor: vm ? "Google" : "Tinfoil",
      title: "Test",
      version: vm ? "101" : `v0.0.${versionSuffix}`,
      fingerprint: (different ? "e" : "a").repeat(vm ? 96 : 64),
      eligible: true,
      approvalState: "required",
      previousVersion: null,
      previousFingerprint: null,
      expiresAt: ms + 90_000,
      explanation: "",
      changes: [],
      links: [],
      sourceAvailability: "",
    };
  }
  const ops = {
    read: async () => entries,
    write: async (v: readonly Decision[]) => {
      if (failNextWrite) {
        failNextWrite = false;
        throw new Error("transient write failure");
      }
      entries = v;
      writes++;
    },
    review: async (reviewOrigin: string) => [
      review("vm-firmware", reviewOrigin),
      review("inference-release", reviewOrigin),
    ],
    authenticate: async () => true,
    invalidate: () => {},
  };
  const now = () => ms;
  const makeInstance = () => {
    const approvals = createDeviceApprovalController(ops, now, () => NodeCrypto.randomUUID());
    const device = createDeviceSharing({
      ...ops,
      policy: async () => activePolicy,
      take: approvals.takeForSharing,
      now,
      keys: {
        label,
        random: () => NodeCrypto.randomUUID(),
        hash: async (s) => NodeCrypto.createHash("sha256").update(s).digest("hex"),
        publicKey: async () => pub,
        load: async () => devices,
        save: async (s) => {
          devices = s;
        },
        loadState: async (slot) => slots.get(slot) ?? null,
        saveState: async (slot, data) => {
          if (data === null) slots.delete(slot);
          else slots.set(slot, data);
        },
        sign: async (s) => {
          if (deny) throw new Error("cancelled");
          return NodeCrypto.sign("sha256", Buffer.from(s), key.privateKey).toString("base64");
        },
        verify: async (k, s, b) =>
          NodeCrypto.verify(
            "sha256",
            Buffer.from(s),
            {
              key: Buffer.concat([
                Buffer.from("MFkwEwYHKoZIzj0CAQYIKoZIzj0DAQcDQgA=", "base64"),
                Buffer.from(k, "base64"),
              ]),
              type: "spki",
              format: "der",
            },
            Buffer.from(b, "base64"),
          ),
      },
    });
    return { approvals, device };
  };
  let instance = makeInstance();
  const status = () => instance.device.run({ action: "status" });
  return {
    run: ((command) => instance.device.run(command)) as typeof instance.device.run,
    status,
    writes: () => writes,
    entries: () => entries,
    slots: () => slots,
    setDevices: (raw: string | null) => {
      devices = raw;
    },
    setPolicy: (next: SharingPolicy) => {
      activePolicy = next;
    },
    exchange: async (...frames: string[]) =>
      (await instance.device.run({ action: "exchange", origin: activePolicy.origin, frames }))
        .outgoing!,
    exchangeAt: async (origin: string, ...frames: string[]) =>
      (await instance.device.run({ action: "exchange", origin, frames })).outgoing,
    share: async (index = 1, reviewOrigin = activePolicy.origin) =>
      instance.device.run({
        action: "share",
        reviewId: (await instance.approvals.review(reviewOrigin))[index]!.id,
        targets: (await status()).peers.map((d) => d.id),
      }),
    restart: () => {
      instance.device.stop();
      instance = makeInstance();
    },
    advance: (deltaMs: number) => {
      ms += deltaMs;
    },
    setRelease: (suffix: string, diff: boolean) => {
      versionSuffix = suffix;
      different = diff;
    },
    change: () => {
      different = true;
    },
    cancel: () => {
      deny = true;
    },
    failNextWriteOnce: () => {
      failNextWrite = true;
    },
    expire: () => {
      ms += 30 * 24 * 60 * 60 * 1000 + 1;
    },
    revoke: () => {
      const v = review("inference-release");
      entries = [{ ...v, action: "revoke", decidedAt: ms }];
    },
  };
}
type Client = ReturnType<typeof fixture>;
async function pair(a: Client, b: Client) {
  await a.run({ action: "start" });
  await b.run({ action: "start" });
  await a.exchange(await b.exchange());
  await b.exchange(await a.exchange());
  const x = (await a.status()).offers.at(-1)!;
  const y = (await b.status()).offers.at(-1)!;
  expect(x.code).toEqual(y.code);
  await expect(a.run({ action: "trust", id: x.id, code: "mismatch" })).rejects.toThrow();
  await a.run({ action: "trust", id: x.id, code: x.code });
  expect((await a.status()).peers.at(-1)?.ready).toBe(false);
  await b.run({ action: "trust", id: y.id, code: y.code });
  await a.exchange(await b.exchange());
  await b.exchange(await a.exchange());
}
it("sends two distinct decisions in both directions and rejects replay after unpairing", async () => {
  const phone = fixture("iPhone"),
    linux = fixture("Linux");
  await pair(phone, linux);
  await phone.share();
  await phone.share(0);
  const frame = await phone.exchange();
  await linux.exchange(frame);
  await linux.exchange(frame);
  expect(linux.writes()).toBe(2);
  expect(linux.entries().map((d) => d.component)).toEqual(["inference-release", "vm-firmware"]);
  await linux.run({ action: "unpair", id: (await linux.status()).peers[0]!.id });
  await linux.exchange(frame);
  expect((await linux.status()).peers).toHaveLength(0);
  expect(linux.entries()).toHaveLength(2);
});
it("can approve from Android for both Macs in one confirmed batch", async () => {
  const phone = fixture("Android"),
    pro = fixture("MacBook Pro"),
    air = fixture("MacBook Air");
  await pair(phone, pro);
  await pair(phone, air);
  await phone.share();
  const frame = await phone.exchange();
  await pro.exchange(frame);
  await air.exchange(frame);
  for (const d of [phone, pro, air]) expect(d.entries()[0]?.version).toBe("v0.0.199");
});
it("delivers one approval automatically to offline paired devices after restarts and rejects replay or rollback", async () => {
  const pro = fixture("MacBook Pro"),
    air = fixture("MacBook Air");
  await pair(pro, air);
  // Air goes offline past the 45s presence window before Pro approves.
  pro.advance(60_000);
  air.advance(60_000);
  expect((await pro.status()).peers[0]?.ready).toBe(false);

  // Single approval on Pro succeeds even with Air offline and persists across restart.
  await pro.share();
  expect(pro.entries()[0]?.version).toBe("v0.0.199");
  pro.restart();
  const persistedFrame = await pro.exchange();
  const parsed = JSON.parse(persistedFrame) as {
    scope: string;
    key: string;
    label: string;
    tickets: Array<{ body: string; signature: string }>;
  };
  expect(parsed.tickets).toHaveLength(1);
  // Simulate server store-and-forward returning a ticket-only frame 10 days later.
  const cachedFrame = JSON.stringify({
    scope: parsed.scope,
    key: parsed.key,
    label: parsed.label,
    discover: false,
    requests: [],
    tickets: parsed.tickets,
  });

  air.advance(10 * 24 * 60 * 60 * 1000);
  air.restart();
  await air.exchange(cachedFrame);
  expect(air.writes()).toBe(1);
  expect(air.entries()[0]?.version).toBe("v0.0.199");
  // Ticket-only frames never falsely mark an offline peer as ready.
  expect((await air.status()).peers[0]?.ready).toBe(false);

  // Delivering the same cached frame again after another restart is a one-use no-op.
  air.restart();
  await air.exchange(cachedFrame);
  expect(air.writes()).toBe(1);

  // If Air advances to a newer release and live evidence later regresses, the consumed/older
  // ticket cannot roll Air back.
  air.advance(120_000);
  pro.advance(10 * 24 * 60 * 60 * 1000 + 120_000);
  air.setRelease("200", true);
  pro.setRelease("200", true);
  await air.share();
  expect(air.entries()[0]?.version).toBe("v0.0.200");
  air.setRelease("199", false);
  air.restart();
  await air.exchange(cachedFrame);
  expect(air.entries()[0]?.version).toBe("v0.0.200");
  expect(air.writes()).toBe(2);
});
it("drops persisted outgoing approval tickets when locally revoked", async () => {
  const pro = fixture("MacBook Pro"),
    air = fixture("MacBook Air");
  await pair(pro, air);
  await pro.share();
  expect((JSON.parse(await pro.exchange()) as { tickets: unknown[] }).tickets).toHaveLength(1);
  pro.revoke();
  expect((JSON.parse(await pro.exchange()) as { tickets: unknown[] }).tickets).toHaveLength(0);
  pro.restart();
  expect((JSON.parse(await pro.exchange()) as { tickets: unknown[] }).tickets).toHaveLength(0);
});
it("rejects pre-pairing tickets after unpair and re-pair", async () => {
  const pro = fixture("MacBook Pro"),
    air = fixture("MacBook Air");
  await pair(pro, air);
  await pro.share();
  const oldFrame = await pro.exchange();
  await air.run({ action: "unpair", id: (await air.status()).peers[0]!.id });
  air.advance(120_000);
  pro.advance(120_000);
  await air.run({ action: "start" });
  await pro.run({ action: "start" });
  await air.exchange(await pro.exchange());
  const offer = (await air.status()).offers.at(-1)!;
  await air.run({ action: "trust", id: offer.id, code: offer.code });
  await air.exchange(oldFrame);
  expect(air.writes()).toBe(0);
});
it("keeps applying valid sibling tickets when one component is locally revoked", async () => {
  const phone = fixture("iPhone"),
    linux = fixture("Linux");
  await pair(phone, linux);
  await phone.share(0);
  await phone.share(1);
  const frame = await phone.exchange();
  linux.revoke(); // revokes inference-release only
  await linux.exchange(frame);
  expect(linux.writes()).toBe(1);
  expect(linux.entries().find((d) => d.component === "vm-firmware")?.version).toBe("101");
  expect(linux.entries().find((d) => d.component === "inference-release")?.action).toBe("revoke");
});
it("rejects altered, expired, wrong-policy or wrong-recipient delivery and changed evidence", async () => {
  for (const failure of [
    "expired",
    "policy",
    "signature",
    "recipient",
    "revoked",
    "evidence",
    "cancel",
  ]) {
    const a = fixture("Linux"),
      b = fixture("Android");
    await pair(a, b);
    if (failure === "cancel") {
      a.cancel();
      await expect(a.share()).rejects.toThrow();
      expect(a.writes()).toBe(0);
      continue;
    }
    await a.share();
    let wire = await a.exchange();
    if (failure === "expired") b.expire();
    if (failure === "policy") wire = wire.replace(/"scope":"[a-f0-9]+"/, '"scope":"wrong"');
    if (failure === "signature")
      wire = wire.replace(/"signature":"[^"]+"/, '"signature":"' + "A".repeat(96) + '"');
    if (failure === "revoked") b.revoke();
    if (failure === "evidence") b.change();
    if (failure === "recipient") {
      const c = fixture("iPhone");
      await pair(a, c);
      await c.exchange(wire);
      expect(c.writes()).toBe(0);
      continue;
    }
    await b.exchange(wire);
    expect(b.writes()).toBe(0);
  }
});
it("retries a synced approval ticket after a transient save failure instead of marking it consumed", async () => {
  const pro = fixture("MacBook Pro"),
    air = fixture("MacBook Air");
  await pair(pro, air);
  await pro.share();
  const frame = await pro.exchange();
  const parsed = JSON.parse(frame) as {
    scope: string;
    key: string;
    label: string;
    tickets: Array<{ body: string; signature: string }>;
  };
  const cachedFrame = JSON.stringify({
    scope: parsed.scope,
    key: parsed.key,
    label: parsed.label,
    discover: false,
    requests: [],
    tickets: parsed.tickets,
  });

  // First offline delivery fails transiently during local write.
  air.advance(60_000);
  air.failNextWriteOnce();
  await air.exchange(cachedFrame);
  expect(air.writes()).toBe(0);

  // After the mismatch cooldown elapses, the same ticket is still eligible and applies cleanly.
  air.advance(61_000);
  await air.exchange(cachedFrame);
  expect(air.writes()).toBe(1);
  expect(air.entries()[0]?.version).toBe("v0.0.199");
});

it("does not advertise a device before opt-in or to the wrong server", async () => {
  const d = fixture("iPad");
  expect(await d.exchange()).toBeUndefined();
  await d.run({ action: "start" });
  expect(
    (await d.run({ action: "exchange", origin: "https://else.example", frames: [] })).outgoing,
  ).toBeUndefined();
});

it("pairs and syncs approvals across alternate allowed HTTPS origins on the same VM host", async () => {
  const port8446 = "https://vm.example:8446";
  const port443 = "https://vm.example";
  const pro = fixture("MacBook Pro");
  const air = fixture("MacBook Air");

  // Pro connects via :443 while Air connects via :8446 (same VM, same canonical scope).
  await pro.run({ action: "start" });
  await air.run({ action: "start" });
  const proOfferFrame = await pro.exchangeAt(port443);
  const airOfferFrame = await air.exchangeAt(port8446);
  expect(proOfferFrame).toBeDefined();
  expect(airOfferFrame).toBeDefined();
  await pro.exchangeAt(port443, airOfferFrame!);
  await air.exchangeAt(port8446, proOfferFrame!);

  const proOffer = (await pro.status()).offers.at(-1)!;
  const airOffer = (await air.status()).offers.at(-1)!;
  expect(proOffer.code).toEqual(airOffer.code);
  await pro.run({ action: "trust", id: proOffer.id, code: proOffer.code });
  await air.run({ action: "trust", id: airOffer.id, code: airOffer.code });
  await pro.exchangeAt(port443, (await air.exchangeAt(port8446))!);
  await air.exchangeAt(port8446, (await pro.exchangeAt(port443))!);
  expect((await pro.status()).peers[0]?.ready).toBe(true);
  expect((await air.status()).peers[0]?.ready).toBe(true);

  // Approve a version reviewed on :443 and deliver it to the peer connected on :8446.
  await air.share(1, port443);
  const approvalFrame = await air.exchangeAt(port443);
  expect(approvalFrame).toBeDefined();
  await pro.exchangeAt(port443, approvalFrame!);
  expect(pro.writes()).toBe(1);
  expect(pro.entries()[0]?.version).toBe("v0.0.199");

  // Unlisted origins are still refused.
  expect(await air.exchangeAt("https://other-mac.example")).toBeUndefined();
});

it("recovers cleanly when the verification policy scope changes and allows re-pairing without losing fail-closed checks", async () => {
  const oldPolicy: SharingPolicy = {
    origin: "https://turing-cloud.example:8446",
    origins: ["https://turing-cloud.example:8446"],
    modelOrigin: "https://turing-cloud.example:8447",
    tlsSpkiSha256: "b".repeat(64),
    inferenceOrigin: "https://inference.tinfoil.sh",
  };
  const newPolicy: SharingPolicy = {
    origin: "https://heisenberg.example:8446",
    origins: ["https://heisenberg.example:8446", "https://heisenberg.example"],
    modelOrigin: "https://heisenberg.example:8447",
    tlsSpkiSha256: "c".repeat(64),
    inferenceOrigin: "https://inference.tinfoil.sh",
  };
  const pro = fixture("MacBook Pro", oldPolicy);
  const air = fixture("MacBook Air", oldPolicy);
  await pair(pro, air);
  await air.share();
  const oldApprovalFrame = await air.exchange();
  expect(air.slots().has("out-inference-release")).toBe(true);

  // Both devices migrate to the new VM hostname and TLS SPKI.
  pro.setPolicy(newPolicy);
  air.setPolicy(newPolicy);
  pro.restart();
  air.restart();

  // Status never throws "Pairing policy changed."; instead it reports unpaired + policyChanged.
  const proStatus = await pro.status();
  expect(proStatus.peers).toEqual([]);
  expect(proStatus.policyChanged).toBe(true);
  expect((await air.status()).policyChanged).toBe(true);
  // Stale outgoing ticket from the old scope is purged on hydration and never sent.
  expect(air.slots().has("out-inference-release")).toBe(false);
  expect(await pro.exchangeAt("https://heisenberg.example", oldApprovalFrame)).toBeUndefined();
  expect(pro.writes()).toBe(0);

  // Re-pairing under the new policy succeeds over the :443 alias and clears policyChanged.
  await pro.run({ action: "start" });
  await air.run({ action: "start" });
  const pFrame = await pro.exchangeAt("https://heisenberg.example");
  const aFrame = await air.exchangeAt("https://heisenberg.example");
  await pro.exchangeAt("https://heisenberg.example", aFrame!);
  await air.exchangeAt("https://heisenberg.example", pFrame!);
  const pOffer = (await pro.status()).offers.at(-1)!;
  const aOffer = (await air.status()).offers.at(-1)!;
  expect(pOffer.code).toEqual(aOffer.code);
  await pro.run({ action: "trust", id: pOffer.id, code: pOffer.code });
  await air.run({ action: "trust", id: aOffer.id, code: aOffer.code });
  expect((await pro.status()).policyChanged).toBeUndefined();
  expect((await air.status()).policyChanged).toBeUndefined();

  await pro.exchangeAt(
    "https://heisenberg.example",
    (await air.exchangeAt("https://heisenberg.example"))!,
  );
  await air.exchangeAt(
    "https://heisenberg.example",
    (await pro.exchangeAt("https://heisenberg.example"))!,
  );
  air.setRelease("200", true);
  pro.setRelease("200", true);
  await air.share();
  const newApprovalFrame = await air.exchangeAt("https://heisenberg.example");
  await pro.exchangeAt("https://heisenberg.example", newApprovalFrame!);
  expect(pro.writes()).toBe(1);
  expect(pro.entries()[0]?.version).toBe("v0.0.200");

  // A contacts file whose local device identity does not match still fails closed.
  const tampered = fixture("MacBook Pro", newPolicy);
  tampered.setDevices(JSON.stringify({ scope: "0".repeat(64), local: "wrong-local", peers: [] }));
  await expect(tampered.status()).rejects.toThrow("Pairing policy changed.");
});
