// oxlint-disable effecttsgo/node-builtin-import -- Synthetic signing keys exercise the native P-256 wire format with no device enrollment.
import * as NodeCrypto from "node:crypto";
import { expect, it } from "vite-plus/test";
import type {
  ApprovalLabel,
  AttestationVersionReview as Review,
  DeviceVersionDecisionRecord as Decision,
} from "@t3tools/contracts";
import { createDeviceSharing } from "./sharing.ts";
import { createDeviceApprovalController } from "./approvals.ts";

const p = {
  origin: "https://vm.example:8446",
  modelOrigin: "https://vm.example:8447",
  tlsSpkiSha256: "b".repeat(64),
  inferenceOrigin: "https://inference.tinfoil.sh",
};
function fixture(label: ApprovalLabel) {
  const key = NodeCrypto.generateKeyPairSync("ec", { namedCurve: "prime256v1" });
  const pub = key.publicKey
    .export({ format: "der", type: "spki" })
    .subarray(-65)
    .toString("base64");
  let devices: string | null = null;
  let entries: readonly Decision[] = [];
  let writes = 0,
    ms = 1_000_000;
  let different = false,
    deny = false;
  function review(component: Review["component"]): Review {
    const vm = component === "vm-firmware";
    return {
      id: "",
      origin: p.origin,
      component,
      targetOrigin: vm ? p.modelOrigin : p.inferenceOrigin,
      binding: vm ? p.tlsSpkiSha256 : "tinfoilsh/confidential-model-router",
      vendor: vm ? "Google" : "Tinfoil",
      title: "Test",
      version: vm ? "101" : "v0.0.199",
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
      entries = v;
      writes++;
    },
    review: async () => [review("vm-firmware"), review("inference-release")],
    authenticate: async () => true,
    invalidate: () => {},
  };
  const now = () => ms;
  const approvals = createDeviceApprovalController(ops, now, () => NodeCrypto.randomUUID());
  const device = createDeviceSharing({
    ...ops,
    policy: async () => p,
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
  const status = () => device.run({ action: "status" });
  return {
    run: device.run,
    status,
    writes: () => writes,
    entries: () => entries,
    exchange: async (...frames: string[]) =>
      (await device.run({ action: "exchange", origin: p.origin, frames })).outgoing!,
    share: async (index = 1) =>
      device.run({
        action: "share",
        reviewId: (await approvals.review(p.origin))[index]!.id,
        targets: (await status()).peers.filter((d) => d.ready).map((d) => d.id),
      }),
    change: () => {
      different = true;
    },
    cancel: () => {
      deny = true;
    },
    expire: () => {
      ms += 300001;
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
    if (failure === "revoked" || failure === "evidence")
      await expect(b.exchange(wire)).rejects.toThrow();
    else await b.exchange(wire);
    expect(b.writes()).toBe(0);
  }
});
it("does not advertise a device before opt-in or to the wrong server", async () => {
  const d = fixture("iPad");
  expect(await d.exchange()).toBeUndefined();
  await d.run({ action: "start" });
  expect(
    (await d.run({ action: "exchange", origin: "https://else.example", frames: [] })).outgoing,
  ).toBeUndefined();
});
