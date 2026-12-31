import type {
  ApprovalLabel,
  ApprovalPeer,
  AttestationVersionReview as Review,
  DeviceVersionDecisionRecord as Decision,
  DeviceSharing,
  DeviceSharingStatus,
} from "@t3tools/contracts/attestation";
import { sameReviewedVersion } from "./versions.ts";

export interface SharingPolicy {
  readonly origin: string;
  readonly origins?: ReadonlyArray<string> | undefined;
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
  readonly loadState?: (slot: string) => Promise<string | null>;
  readonly saveState?: (slot: string, data: string | null) => Promise<void>;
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
type Trusted = Contact & { proof: string; pairedAt?: number };
type Nonces = Record<Review["component"], string>;
type Request = { to: string; nonce: Nonces; proof: string };
type Ticket = { body: string; signature: string };
type StoredTicket = Ticket & { issued: number; component: Review["component"] };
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
const components: readonly Review["component"][] = ["vm-firmware", "inference-release"];
const lifetime = 300_000;
const ticketLifetime = 30 * 24 * 60 * 60 * 1000;
const skewTolerance = 60_000;
const mismatchCooldown = 60_000;
const maxPeers = 6;
const maxConsumed = 16;
const prefix = "T3 paired approvals v2";
const validKey = (key: unknown): key is string =>
  typeof key === "string" && /^B[A-Za-z0-9+/]{86}=$/.test(key);
const validSignature = (sig: unknown): sig is string =>
  typeof sig === "string" && /^[A-Za-z0-9+/]{80,100}={0,2}$/.test(sig);
const validComponent = (value: unknown): value is Review["component"] =>
  value === "vm-firmware" || value === "inference-release";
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
const sameBuild = (
  a: Pick<Decision, "component" | "targetOrigin" | "binding" | "version" | "fingerprint">,
  fields: readonly unknown[],
) =>
  a.component === fields[0] &&
  a.targetOrigin === fields[1] &&
  a.binding === fields[2] &&
  a.version === fields[3] &&
  a.fingerprint === fields[4];
function policyOrigins(p: SharingPolicy): ReadonlyArray<string> {
  const list = p.origins && p.origins.length > 0 ? p.origins : [p.origin];
  return Array.from(new Set(list));
}
function eligible(v: Review, p: SharingPolicy, now: number) {
  requireThat(
    policyOrigins(p).includes(v.origin) &&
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
  let stateLoadedFor = "";
  let currentKey = "";
  let closed = false;
  const remotes = new Map<string, Remote>();
  const challenges = new Map<string, { nonce: string; until: number; prior: string }>();
  const outgoing = new Map<Review["component"], StoredTicket>();
  const mismatchUntil = new Map<string, number>();
  let consumed: string[] = [];
  const reset = () => {
    remotes.clear();
    challenges.clear();
    outgoing.clear();
    mismatchUntil.clear();
    consumed = [];
    stateLoadedFor = "";
    connectedUntil = 0;
    searchingUntil = 0;
  };
  function recordMismatch(ticketId: string, until: number) {
    if (mismatchUntil.size >= 32 && !mismatchUntil.has(ticketId)) {
      const oldest = mismatchUntil.keys().next().value;
      if (oldest !== undefined) mismatchUntil.delete(oldest);
    }
    mismatchUntil.set(ticketId, until);
  }
  async function persistConsumed(scope: string) {
    if (!keys.saveState) return;
    ensureActive();
    await keys.saveState("consumed", JSON.stringify({ scope, ids: consumed.slice(-maxConsumed) }));
  }
  async function persistOutgoing(scope: string, component: Review["component"]) {
    if (!keys.saveState) return;
    ensureActive();
    const ticket = outgoing.get(component);
    await keys.saveState(
      "out-" + component,
      ticket
        ? JSON.stringify({
            scope,
            body: ticket.body,
            signature: ticket.signature,
            issued: ticket.issued,
          })
        : null,
    );
  }
  async function clearAllOutgoing(scope: string) {
    outgoing.clear();
    for (const component of components) await persistOutgoing(scope, component);
  }
  async function hydrateState(scope: string, meId: string, key: string) {
    if (stateLoadedFor === scope) return;
    stateLoadedFor = scope;
    if (!keys.loadState) return;
    try {
      const rawConsumed = await keys.loadState("consumed");
      if (rawConsumed) {
        const parsed = JSON.parse(rawConsumed) as { scope?: unknown; ids?: unknown };
        if (
          parsed.scope === scope &&
          Array.isArray(parsed.ids) &&
          parsed.ids.every((id) => typeof id === "string" && /^[0-9a-f]{32}$/.test(id))
        ) {
          consumed = parsed.ids.slice(-maxConsumed);
        }
      }
    } catch {
      consumed = [];
    }
    for (const component of components) {
      try {
        const raw = await keys.loadState("out-" + component);
        if (!raw) continue;
        const parsed = JSON.parse(raw) as {
          scope?: unknown;
          body?: unknown;
          signature?: unknown;
          issued?: unknown;
        };
        if (
          parsed.scope !== scope ||
          typeof parsed.body !== "string" ||
          parsed.body.length > 2048 ||
          !validSignature(parsed.signature) ||
          !Number.isSafeInteger(parsed.issued) ||
          (parsed.issued as number) <= now() - ticketLifetime ||
          (parsed.issued as number) > now() + skewTolerance
        ) {
          await keys.saveState?.("out-" + component, null);
          continue;
        }
        const parts = JSON.parse(parsed.body) as unknown;
        if (
          !Array.isArray(parts) ||
          parts.length !== 7 ||
          parts[0] !== prefix ||
          parts[1] !== "approve" ||
          parts[2] !== scope ||
          parts[3] !== meId ||
          parts[5] !== parsed.issued ||
          !Array.isArray(parts[6]) ||
          parts[6][0] !== component ||
          !(await keys.verify(key, parsed.body, parsed.signature))
        ) {
          await keys.saveState?.("out-" + component, null);
          continue;
        }
        outgoing.set(component, {
          component,
          body: parsed.body,
          signature: parsed.signature,
          issued: parsed.issued as number,
        });
      } catch {
        await keys.saveState?.("out-" + component, null);
      }
    }
  }
  async function pruneOutgoing(scope: string, records: ReadonlyArray<Decision>) {
    for (const [component, ticket] of Array.from(outgoing.entries())) {
      let keep = ticket.issued > now() - ticketLifetime && ticket.issued <= now() + skewTolerance;
      if (keep) {
        try {
          const parts = JSON.parse(ticket.body) as unknown;
          const fields = Array.isArray(parts) ? parts[6] : null;
          keep =
            Array.isArray(fields) &&
            records.some((d) => d.action === "approve" && sameBuild(d, fields));
        } catch {
          keep = false;
        }
      }
      if (!keep) {
        outgoing.delete(component);
        await persistOutgoing(scope, component);
      }
    }
  }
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
  async function fresh(p: SharingPolicy, component: unknown, reviewOrigin = p.origin) {
    const items = (await ops.review(reviewOrigin)).filter((v) => v.component === component);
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
      const allowedOrigins = policyOrigins(p);
      if (command.action === "exchange" && !allowedOrigins.includes(command.origin)) return empty;
      requireThat(
        p.origin.startsWith("https://") &&
          allowedOrigins.includes(p.origin) &&
          allowedOrigins.every((url) => url.startsWith("https://")) &&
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
        ? (JSON.parse(stored) as { scope?: unknown; local?: unknown; peers?: unknown })
        : null;
      requireThat(
        !saved ||
          (typeof saved.scope === "string" &&
            saved.local === me.id &&
            Array.isArray(saved.peers) &&
            saved.peers.length <= maxPeers),
        "Pairing policy changed.",
      );
      const scopeMismatch = Boolean(saved && saved.scope !== scope);
      let policyChanged = Boolean(
        scopeMismatch && Array.isArray(saved?.peers) && saved.peers.length > 0,
      );
      const peers: Trusted[] = scopeMismatch ? [] : ((saved?.peers as Trusted[] | undefined) ?? []);
      for (const peer of peers) {
        const identity = await identify(peer.key, peer.label);
        requireThat(
          identity.id === peer.id &&
            peer.key !== key &&
            (peer.pairedAt === undefined ||
              (Number.isSafeInteger(peer.pairedAt) && peer.pairedAt >= 0)) &&
            (await keys.verify(key, trustText(scope, me.id, peer.id), peer.proof)),
          "Invalid device enrollment.",
        );
      }
      await hydrateState(scope, me.id, key);
      const persist = async () => {
        ensureActive();
        await keys.save(JSON.stringify({ scope, local: me.id, peers }));
        policyChanged = false;
      };
      for (const [id, r] of remotes) if (r.seen + 45_000 <= now()) remotes.delete(id);
      for (const [id, until] of mismatchUntil) if (until <= now()) mismatchUntil.delete(id);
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
        for (const c of components) challenges.delete(command.id + c);
        remotes.delete(command.id);
        await clearAllOutgoing(scope);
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
        peers.push({ ...offer.device, proof, pairedAt: now() });
        await persist();
        // Keep advertising briefly so the other owner can finish the comparison.
      }
      if (command.action === "share") {
        const selected = ops.take(command.reviewId);
        eligible(selected, p, now());
        const prior = priorFor(await ops.read(), selected.component);
        requireThat(
          peers.length > 0 &&
            JSON.stringify(peers.map((d) => d.id).sort()) ===
              JSON.stringify([...command.targets].sort()),
          "The device list changed. Review it again.",
        );
        // Online peers receive their live challenge nonce (compatible with older clients);
        // offline peers are still included so they can verify and apply once they reconnect.
        const targets = peers.map((d) => [
          d.id,
          remotes.get(d.id)?.nonce?.[selected.component] ?? "",
        ]);
        const first = await fresh(p, selected.component, selected.origin);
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
          peers.map((d) => d.label + " " + d.id.slice(0, 6)).join(", ");
        const signature = await keys.sign(body, reason);
        requireThat(await keys.verify(key, body, signature), "Invalid approval signature.");
        const final = await fresh(p, first.component, selected.origin);
        requireThat(
          issued > now() - lifetime &&
            selected.expiresAt > now() &&
            sameReviewedVersion(selected, final),
          "Review expired or changed.",
        );
        await saveDecision(final, p, prior);
        outgoing.set(final.component, { component: final.component, body, signature, issued });
        await persistOutgoing(scope, final.component);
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
          // Do not let a ticket-only store-and-forward frame clobber an active peer's live nonce.
          if (nonce || f.discover || !remotes.has(remote.id)) {
            remotes.set(remote.id, { device: remote, nonce, seen: now() });
          }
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
            if (!Array.isArray(fields) || fields.length !== 5 || !validComponent(fields[0]))
              continue;
            const component = fields[0];
            if (
              name !== prefix ||
              verb !== "approve" ||
              room !== scope ||
              sender !== known.id ||
              !Array.isArray(targets) ||
              !targets.some((r) => Array.isArray(r) && r[0] === me.id) ||
              !Number.isSafeInteger(issued) ||
              issued <= now() - ticketLifetime ||
              issued > now() + skewTolerance
            )
              continue;
            const challenge = challenges.get(known.id + component);
            const liveMatch = Boolean(
              challenge &&
              challenge.until > now() &&
              targets.some((r) => Array.isArray(r) && r[0] === me.id && r[1] === challenge.nonce),
            );
            const ticketId = (await keys.hash(t.body)).slice(0, 32);
            if (!liveMatch) {
              if (issued < (known.pairedAt ?? 0) - skewTolerance) continue;
              if (consumed.includes(ticketId)) continue;
              if ((mismatchUntil.get(ticketId) ?? 0) > now()) continue;
            }
            const currentRecords = await ops.read();
            const existing = currentRecords.find(
              (d) =>
                d.component === component &&
                d.targetOrigin === fields[1] &&
                d.binding === fields[2],
            );
            if (existing?.action === "revoke") continue;
            if (existing && existing.action === "approve" && sameBuild(existing, fields)) {
              if (!consumed.includes(ticketId)) {
                consumed = [...consumed.slice(-(maxConsumed - 1)), ticketId];
                await persistConsumed(scope);
              }
              if (liveMatch) challenges.delete(known.id + component);
              continue;
            }
            if (!liveMatch && existing && existing.decidedAt > issued + skewTolerance) continue;
            if (!(await keys.verify(known.key, t.body, t.signature))) continue;
            let reviewed: Review;
            try {
              reviewed = await fresh(p, component);
            } catch {
              recordMismatch(ticketId, now() + mismatchCooldown);
              continue;
            }
            if (
              JSON.stringify(build(reviewed)) !== JSON.stringify(fields) ||
              issued <= now() - ticketLifetime ||
              (liveMatch && challenge!.until <= now())
            ) {
              recordMismatch(ticketId, now() + mismatchCooldown);
              continue;
            }
            try {
              await saveDecision(
                reviewed,
                p,
                liveMatch ? challenge!.prior : priorFor(currentRecords, component),
              );
              challenges.delete(known.id + component);
              if (!consumed.includes(ticketId)) {
                consumed = [...consumed.slice(-(maxConsumed - 1)), ticketId];
                await persistConsumed(scope);
              }
              mismatchUntil.delete(ticketId);
            } catch {
              recordMismatch(ticketId, now() + mismatchCooldown);
            }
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
        ...(policyChanged ? { policyChanged: true } : {}),
      };
      if (command.action !== "exchange" || (!pairing() && !peers.length)) return state;
      const records = await ops.read();
      await pruneOutgoing(scope, records);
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
        tickets: Array.from(outgoing.values()).map(({ body, signature }) => ({ body, signature })),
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
