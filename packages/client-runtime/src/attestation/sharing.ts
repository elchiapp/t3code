import type {
  ApprovalLabel,
  ApprovalPeer,
  AttestationVersionReview as Review,
  DeviceVersionDecisionRecord as Decision,
  DeviceSharing,
  DeviceSharingStatus,
} from "@t3tools/contracts";
import { sameReviewedVersion } from "./versions.ts";

export interface SharingPolicy {
  readonly origin: string;
  readonly modelOrigin: string;
  readonly tlsSpkiSha256: string;
  readonly inferenceOrigin?: string | undefined;
}

export interface DeviceKeys {
  readonly label: ApprovalLabel;
  readonly publicKey: (create: boolean) => Promise<string | null>;
  readonly hash: (text: string) => Promise<string>;
  readonly random: () => string;
  readonly sign: (text: string, reason: string) => Promise<string>;
  readonly verify: (key: string, text: string, signature: string) => Promise<boolean>;
  readonly load: () => Promise<string | null>;
  readonly save: (data: string) => Promise<void>;
}
export interface SharingOperations {
  readonly policy: () => Promise<SharingPolicy>;
  readonly keys: DeviceKeys;
  readonly take: (reviewId: string) => Review;
  readonly review: (origin: string) => Promise<ReadonlyArray<Review>>;
  readonly read: () => Promise<ReadonlyArray<Decision>>;
  readonly write: (records: ReadonlyArray<Decision>) => Promise<void>;
  readonly invalidate: () => void;
  readonly now: () => number;
}
type Contact = { key: string; label: ApprovalLabel; id: string };
type Trusted = Contact & { proof: string };
type Nonces = Record<Review["component"], string>;
type Request = { to: string; nonce: Nonces; proof: string };
type Ticket = { body: string; signature: string };
type Frame = {
  scope: string;
  key: string;
  label: ApprovalLabel;
  discover: boolean;
  requests: Request[];
  tickets: Ticket[];
};
type Remote = { device: Contact; seen: number; nonce: Nonces | null };
const labels = new Set(["MacBook Pro", "MacBook Air", "Mac", "iPhone", "iPad", "Android", "Linux"]);
const lifetime = 300_000;
const maxPeers = 6;
const prefix = "T3 paired approvals v2";
const validKey = (key: unknown): key is string =>
  typeof key === "string" && /^B[A-Za-z0-9+/]{86}=$/.test(key);
const validSignature = (sig: unknown): sig is string =>
  typeof sig === "string" && /^[A-Za-z0-9+/]{80,100}={0,2}$/.test(sig);
function requireThat(value: unknown, reason: string): asserts value {
  if (!value) throw new Error(reason);
}
const scopeOf = (a: SharingPolicy) =>
  JSON.stringify([prefix, a.origin, a.modelOrigin, a.tlsSpkiSha256, a.inferenceOrigin ?? ""]);
const trustText = (scope: string, local: string, other: string) =>
  JSON.stringify([prefix, "trust", scope, local, other]);
const build = (v: Review) => [v.component, v.targetOrigin, v.binding, v.version, v.fingerprint];
const sameScope = (a: Decision, b: Review) =>
  a.component === b.component && a.targetOrigin === b.targetOrigin && a.binding === b.binding;
function eligible(v: Review, p: SharingPolicy, now: number) {
  requireThat(
    v.origin === p.origin &&
      v.eligible &&
      v.expiresAt > now &&
      (v.approvalState === "required" || v.approvalState === "approved") &&
      /^[A-Za-z0-9][A-Za-z0-9._+-]{0,63}$/.test(v.version) &&
      (v.component === "vm-firmware"
        ? v.vendor === "Google" &&
          v.targetOrigin === p.modelOrigin &&
          v.binding === p.tlsSpkiSha256 &&
          /^[0-9a-f]{96}$/.test(v.fingerprint)
        : v.component === "inference-release" &&
          v.vendor === "Tinfoil" &&
          v.targetOrigin === p.inferenceOrigin &&
          v.binding === "tinfoilsh/confidential-model-router" &&
          /^[0-9a-f]{64}$/.test(v.fingerprint)),
    "The selected release no longer passes local verification.",
  );
}
function parseFrame(data: string, scope: string): Frame | null {
  try {
    if (data.length > 8192) return null;
    const f = JSON.parse(data) as Frame;
    if (
      f.scope !== scope ||
      !validKey(f.key) ||
      !labels.has(f.label) ||
      typeof f.discover !== "boolean" ||
      !Array.isArray(f.requests) ||
      f.requests.length > maxPeers ||
      !Array.isArray(f.tickets) ||
      f.tickets.length > 2
    )
      return null;
    if (
      !f.requests.every(
        (r) =>
          typeof r?.to === "string" &&
          typeof r.nonce === "object" &&
          r.nonce !== null &&
          [r.nonce["vm-firmware"], r.nonce["inference-release"]].every(
            (n) => typeof n === "string" && /^[a-zA-Z0-9-]{32,64}$/.test(n),
          ) &&
          validSignature(r.proof),
      ) ||
      !f.tickets.every(
        (t) => typeof t?.body === "string" && t.body.length <= 2048 && validSignature(t.signature),
      )
    )
      return null;
    return f;
  } catch {
    return null;
  }
}

// Local decisions, incoming proofs and pairing changes share one queue. Transport never holds the lock.
export function createDeviceSharing(ops: SharingOperations) {
  const { keys, now } = ops;
  let queue = Promise.resolve();
  function exclusive<T>(run: () => Promise<T>) {
    const next = queue.then(run);
    queue = next.then(
      () => undefined,
      () => undefined,
    );
    return next;
  }
  let searchingUntil = 0;
  let connectedUntil = 0;
  let previousScope = "";
  let currentKey = "";
  let closed = false;
  const remotes = new Map<string, Remote>();
  const challenges = new Map<string, { nonce: string; until: number; prior: string }>();
  let outgoing: Array<Ticket & { issued: number }> = [];
  const reset = () => {
    remotes.clear();
    challenges.clear();
    outgoing = [];
    connectedUntil = 0;
    searchingUntil = 0;
  };
  async function identify(key: string, label: ApprovalLabel): Promise<Contact> {
    requireThat(validKey(key) && labels.has(label), "Invalid device identity.");
    return { key, label, id: await keys.hash(JSON.stringify([prefix, label, key])) };
  }
  async function comparison(scope: string, a: string, b: string) {
    const hash = await keys.hash(JSON.stringify([prefix, scope, ...[a, b].sort()]));
    return hash.slice(0, 32).toUpperCase().match(/.{4}/g)!.join(" ");
  }
  function ensureActive() {
    requireThat(!closed, "The local verifier stopped.");
  }
  async function fresh(p: SharingPolicy, component: unknown) {
    const items = (await ops.review(p.origin)).filter((v) => v.component === component);
    requireThat(items.length === 1, "The reviewed version changed.");
    const v = items[0]!;
    eligible(v, p, now());
    ensureActive();
    return v;
  }
  const priorFor = (items: ReadonlyArray<Decision>, c: Review["component"]) =>
    JSON.stringify(items.filter((d) => d.component === c));
  async function saveDecision(v: Review, p: SharingPolicy, prior: string) {
    const records = await ops.read();
    requireThat(
      prior === priorFor(records, v.component) && scopeOf(await ops.policy()) === scopeOf(p),
      "Local policy or decision changed.",
    );
    const old = records.find((d) => sameScope(d, v));
    requireThat(old?.action !== "revoke", "Local revocation takes priority.");
    eligible(v, p, now());
    ensureActive();
    if (old?.version === v.version && old.fingerprint === v.fingerprint) return;
    const next = records.filter((d) => !sameScope(d, v));
    requireThat(next.length < 32, "Too many saved decisions.");
    await ops.write([
      ...next,
      {
        component: v.component,
        targetOrigin: v.targetOrigin,
        binding: v.binding,
        version: v.version,
        fingerprint: v.fingerprint,
        action: "approve",
        decidedAt: now(),
      },
    ]);
    for (const id of challenges.keys()) if (id.endsWith(v.component)) challenges.delete(id);
    ops.invalidate();
  }

  const run: DeviceSharing = (command) =>
    exclusive(async () => {
      ensureActive();
      const empty: DeviceSharingStatus = { pairing: false, online: false, peers: [], offers: [] };
      const p = await ops.policy();
      if (command.action === "exchange" && command.origin !== p.origin) return empty;
      requireThat(
        p.origin.startsWith("https://") &&
          p.modelOrigin.startsWith("https://") &&
          /^[0-9a-f]{64}$/.test(p.tlsSpkiSha256),
        "Invalid approval policy.",
      );
      const scope = await keys.hash(scopeOf(p));
      if (scope !== previousScope) {
        reset();
        previousScope = scope;
      }
      const stored = await keys.load();
      if (command.action === "start") searchingUntil = now() + lifetime;
      if (command.action === "stop") searchingUntil = 0;
      const pairing = () => now() < searchingUntil;
      if (!stored && !pairing()) return empty;
      const key = await keys.publicKey(command.action === "start");
      requireThat(key, "Start pairing on this device.");
      if (currentKey && key !== currentKey) {
        reset();
        throw new Error("Device key changed.");
      }
      currentKey = key;
      const me = await identify(key, keys.label);
      const saved = stored
        ? (JSON.parse(stored) as { scope: string; local: string; peers: Trusted[] })
        : null;
      const peers = saved?.peers ?? [];
      requireThat(
        !saved ||
          (saved.scope === scope &&
            saved.local === me.id &&
            Array.isArray(peers) &&
            peers.length <= maxPeers),
        "Pairing policy changed.",
      );
      for (const peer of peers) {
        const identity = await identify(peer.key, peer.label);
        requireThat(
          identity.id === peer.id &&
            peer.key !== key &&
            (await keys.verify(key, trustText(scope, me.id, peer.id), peer.proof)),
          "Invalid device enrollment.",
        );
      }
      const persist = async () => {
        ensureActive();
        await keys.save(JSON.stringify({ scope, local: me.id, peers }));
      };
      for (const [id, r] of remotes) if (r.seen + 45_000 <= now()) remotes.delete(id);
      outgoing = outgoing.filter((t) => t.issued > now() - lifetime);
      if (command.action === "unpair") {
        requireThat(
          peers.some((d) => d.id === command.id),
          "Unknown device.",
        );
        peers.splice(
          peers.findIndex((d) => d.id === command.id),
          1,
        );
        await persist();
        for (const c of ["vm-firmware", "inference-release"]) challenges.delete(command.id + c);
        remotes.delete(command.id);
        outgoing = [];
      }
      if (command.action === "trust") {
        const offer = remotes.get(command.id);
        requireThat(
          pairing() &&
            offer &&
            peers.length < maxPeers &&
            !peers.some((d) => d.id === command.id) &&
            command.code === (await comparison(scope, me.id, command.id)),
          "Compare the current codes on both devices.",
        );
        const text = trustText(scope, me.id, command.id);
        const proof = await keys.sign(
          text,
          "Trust " + offer.device.label + " for T3 approvals · " + command.code,
        );
        requireThat(
          pairing() && (await keys.verify(key, text, proof)),
          "Device authentication failed.",
        );
        peers.push({ ...offer.device, proof });
        await persist();
        // Keep advertising briefly so the other owner can finish the comparison.
      }
      if (command.action === "share") {
        const selected = ops.take(command.reviewId);
        eligible(selected, p, now());
        const prior = priorFor(await ops.read(), selected.component);
        const ready = peers.filter((d) => remotes.get(d.id)?.nonce);
        requireThat(
          ready.length > 0 &&
            JSON.stringify(ready.map((d) => d.id).sort()) ===
              JSON.stringify([...command.targets].sort()),
          "The device list changed. Review it again.",
        );
        const targets = ready.map((d) => [d.id, remotes.get(d.id)!.nonce![selected.component]]);
        const first = await fresh(p, selected.component);
        requireThat(sameReviewedVersion(first, selected), "The reviewed version changed.");
        const issued = now();
        const body = JSON.stringify([
          prefix,
          "approve",
          scope,
          me.id,
          targets,
          issued,
          build(first),
        ]);
        const reason =
          "Approve " +
          first.vendor +
          " " +
          first.version +
          " (" +
          first.fingerprint.slice(0, 12) +
          ") here and on " +
          ready.map((d) => d.label + " " + d.id.slice(0, 6)).join(", ");
        const signature = await keys.sign(body, reason);
        requireThat(await keys.verify(key, body, signature), "Invalid approval signature.");
        const final = await fresh(p, first.component);
        requireThat(
          issued > now() - lifetime &&
            selected.expiresAt > now() &&
            sameReviewedVersion(selected, final),
          "Review expired or changed.",
        );
        await saveDecision(final, p, prior);
        outgoing = [...outgoing.slice(-1), { body, signature, issued }];
      }

      if (command.action === "exchange") {
        const frames = command.frames.map((s) => parseFrame(s, scope));
        for (const f of frames) {
          if (!f || f.key === key) continue;
          const remote = await identify(f.key, f.label);
          const known = peers.find((d) => d.id === remote.id);
          if (!known && (!pairing() || !f.discover)) continue;
          const req = f.requests.find((r) => r.to === me.id);
          const nonce =
            known &&
            req &&
            (await keys.verify(known.key, trustText(scope, remote.id, me.id), req.proof))
              ? req.nonce
              : null;
          if (!known && remotes.size >= 16 && !remotes.has(remote.id)) continue;
          remotes.set(remote.id, { device: remote, nonce, seen: now() });
          if (!known) continue;
          for (const t of f.tickets) {
            let parts: unknown;
            try {
              parts = JSON.parse(t.body);
            } catch {
              continue;
            }
            if (!Array.isArray(parts) || parts.length !== 7) continue;
            const [name, verb, room, sender, targets, issued, fields] = parts;
            if (!Array.isArray(fields) || !["inference-release", "vm-firmware"].includes(fields[0]))
              continue;
            const challenge = challenges.get(known.id + fields[0]);
            if (!challenge || challenge.until <= now()) continue;
            if (
              name !== prefix ||
              verb !== "approve" ||
              room !== scope ||
              sender !== known.id ||
              !Array.isArray(targets) ||
              !targets.some(
                (r) => Array.isArray(r) && r[0] === me.id && r[1] === challenge.nonce,
              ) ||
              !Number.isSafeInteger(issued) ||
              issued <= now() - lifetime ||
              issued > now() + 30000 ||
              !Array.isArray(fields) ||
              !(await keys.verify(known.key, t.body, t.signature))
            )
              continue;
            const reviewed = await fresh(p, fields[0]);
            requireThat(
              JSON.stringify(build(reviewed)) === JSON.stringify(fields) &&
                issued > now() - lifetime &&
                challenge.until > now(),
              "Remote release does not match local verification.",
            );
            challenges.delete(known.id + fields[0]);
            await saveDecision(reviewed, p, challenge.prior);
          }
        }
      }
      const offers: ApprovalPeer[] = [];
      if (pairing())
        for (const { device } of remotes.values()) {
          if (!peers.some((d) => d.id === device.id))
            offers.push({
              id: device.id,
              label: device.label,
              code: await comparison(scope, me.id, device.id),
              ready: false,
            });
        }
      const state: DeviceSharingStatus = {
        pairing: pairing(),
        online: connectedUntil > now(),
        offers,
        peers: peers.map((d) => ({
          label: d.label,
          id: d.id,
          code: "",
          ready: !!remotes.get(d.id)?.nonce,
        })),
      };
      if (command.action !== "exchange" || (!pairing() && !peers.length)) return state;
      const records = await ops.read();
      function requestFor(id: string, component: Review["component"]) {
        const prior = priorFor(records, component);
        const index = id + component;
        let c = challenges.get(index);
        if (!c || c.until <= now() || c.prior !== prior) {
          c = { nonce: keys.random(), until: now() + 30 * 60_000, prior };
          challenges.set(index, c);
        }
        return c.nonce;
      }
      const requests = peers.map((d) => ({
        to: d.id,
        proof: d.proof,
        nonce: {
          "vm-firmware": requestFor(d.id, "vm-firmware"),
          "inference-release": requestFor(d.id, "inference-release"),
        },
      }));
      const frame: Frame = {
        scope,
        key,
        label: keys.label,
        discover: pairing(),
        requests,
        tickets: outgoing.map(({ body, signature }) => ({ body, signature })),
      };
      if (command.frames.length) connectedUntil = now() + 45000;
      return { ...state, outgoing: JSON.stringify(frame) };
    });
  return {
    run,
    exclusive,
    stop: () => {
      closed = true;
      reset();
    },
  };
}
