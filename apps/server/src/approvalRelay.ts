// oxlint-disable effecttsgo/node-builtin-import -- Bounded store-and-forward cache of public client-signed approval envelopes.
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

const MAX_SLOTS = 16;
const MAX_FRAME_BYTES = 8192;
const LIVE_TTL_MS = 45_000;
const DEFAULT_TICKET_TTL_MS = 30 * 24 * 60 * 60 * 1000;

interface ParsedTicketEnvelope {
  readonly deviceKey: string;
  readonly ticketFrame: string | null;
}

function parseTicketEnvelope(frame: string): ParsedTicketEnvelope | null {
  try {
    const parsed = JSON.parse(frame) as {
      scope?: unknown;
      key?: unknown;
      label?: unknown;
      tickets?: unknown;
    };
    if (
      typeof parsed?.scope !== "string" ||
      parsed.scope.length === 0 ||
      parsed.scope.length > 128 ||
      typeof parsed.key !== "string" ||
      parsed.key.length === 0 ||
      parsed.key.length > 128 ||
      typeof parsed.label !== "string" ||
      parsed.label.length === 0 ||
      parsed.label.length > 32 ||
      !Array.isArray(parsed.tickets) ||
      parsed.tickets.length > 2
    ) {
      return null;
    }
    const tickets: Array<{ body: string; signature: string }> = [];
    for (const item of parsed.tickets) {
      if (
        !item ||
        typeof item !== "object" ||
        typeof (item as { body?: unknown }).body !== "string" ||
        (item as { body: string }).body.length > 2048 ||
        typeof (item as { signature?: unknown }).signature !== "string" ||
        (item as { signature: string }).signature.length > 128
      ) {
        return null;
      }
      tickets.push({
        body: (item as { body: string }).body,
        signature: (item as { signature: string }).signature,
      });
    }
    const deviceKey = `${parsed.scope}:${parsed.key}`;
    if (tickets.length === 0) return { deviceKey, ticketFrame: null };
    const ticketFrame = JSON.stringify({
      scope: parsed.scope,
      key: parsed.key,
      label: parsed.label,
      discover: false,
      requests: [],
      tickets,
    });
    if (ticketFrame.length > MAX_FRAME_BYTES) return null;
    return { deviceKey, ticketFrame };
  } catch {
    return null;
  }
}

export interface ApprovalRelayOptions {
  readonly cachePath?: string;
  readonly ticketTtlMs?: number;
}

// No authorization authority or secrets. Each authenticated session gets one bounded live slot,
// and public client-signed ticket envelopes are cached store-and-forward so offline paired
// devices can independently verify and apply approvals when they reconnect.
export function createApprovalRelay(options: ApprovalRelayOptions = {}) {
  const ticketTtlMs = options.ticketTtlMs ?? DEFAULT_TICKET_TTL_MS;
  const cachePath = options.cachePath;
  const slots = new Map<string, { frame: string; expires: number; deviceKey?: string }>();
  const cachedTickets = new Map<string, { frame: string; expires: number }>();
  let loaded = !cachePath;

  function loadCache(now: number) {
    if (loaded || !cachePath) return;
    loaded = true;
    try {
      const stat = NodeFS.lstatSync(cachePath);
      if (!stat.isFile() || stat.isSymbolicLink() || stat.size > MAX_SLOTS * MAX_FRAME_BYTES * 2) {
        return;
      }
      const parsed = JSON.parse(NodeFS.readFileSync(cachePath, "utf8")) as {
        version?: unknown;
        entries?: unknown;
      };
      if (parsed?.version !== 1 || !Array.isArray(parsed.entries)) return;
      for (const entry of parsed.entries) {
        if (cachedTickets.size >= MAX_SLOTS) break;
        if (
          !entry ||
          typeof entry !== "object" ||
          typeof (entry as { frame?: unknown }).frame !== "string" ||
          (entry as { frame: string }).frame.length > MAX_FRAME_BYTES ||
          typeof (entry as { expires?: unknown }).expires !== "number" ||
          !Number.isSafeInteger((entry as { expires: number }).expires) ||
          (entry as { expires: number }).expires <= now
        ) {
          continue;
        }
        const envelope = parseTicketEnvelope((entry as { frame: string }).frame);
        if (!envelope?.ticketFrame) continue;
        cachedTickets.set(envelope.deviceKey, {
          frame: envelope.ticketFrame,
          expires: Math.min((entry as { expires: number }).expires, now + ticketTtlMs),
        });
      }
    } catch {
      // Missing or unreadable cache never blocks live approval exchange.
    }
  }

  function saveCache() {
    if (!cachePath) return;
    try {
      const dir = NodePath.dirname(cachePath);
      NodeFS.mkdirSync(dir, { recursive: true, mode: 0o700 });
      const entries = Array.from(cachedTickets.values());
      const temp = `${cachePath}.${NodeCrypto.randomBytes(8).toString("hex")}.tmp`;
      NodeFS.writeFileSync(temp, JSON.stringify({ version: 1, entries }) + "\n", {
        mode: 0o600,
        flag: "wx",
      });
      NodeFS.renameSync(temp, cachePath);
    } catch {
      // Best-effort persistence: live relay continues even if disk write fails.
    }
  }

  return (session: string, frame: string, now: number) => {
    loadCache(now);
    for (const [id, value] of slots) if (value.expires <= now) slots.delete(id);
    let cacheDirty = false;
    for (const [deviceKey, value] of cachedTickets) {
      if (value.expires <= now) {
        cachedTickets.delete(deviceKey);
        cacheDirty = true;
      }
    }
    if (frame.length > MAX_FRAME_BYTES) {
      if (cacheDirty) saveCache();
      return [];
    }
    let callerDeviceKey: string | undefined;
    if (!frame) {
      slots.delete(session);
    } else {
      const envelope = parseTicketEnvelope(frame);
      callerDeviceKey = envelope?.deviceKey;
      if (slots.has(session) || slots.size < MAX_SLOTS) {
        slots.set(session, {
          frame,
          expires: now + LIVE_TTL_MS,
          ...(callerDeviceKey ? { deviceKey: callerDeviceKey } : {}),
        });
      }
      if (envelope) {
        if (envelope.ticketFrame) {
          const existing = cachedTickets.get(envelope.deviceKey);
          if (existing || cachedTickets.size < MAX_SLOTS) {
            const changed = existing?.frame !== envelope.ticketFrame;
            cachedTickets.set(envelope.deviceKey, {
              frame: envelope.ticketFrame,
              expires: now + ticketTtlMs,
            });
            if (changed) cacheDirty = true;
          }
        } else if (cachedTickets.delete(envelope.deviceKey)) {
          cacheDirty = true;
        }
      }
    }
    if (cacheDirty) saveCache();

    const result: string[] = [];
    const seenDevices = new Set<string>();
    if (callerDeviceKey) seenDevices.add(callerDeviceKey);
    for (const [id, value] of slots) {
      if (id === session) continue;
      if (value.deviceKey && seenDevices.has(value.deviceKey)) continue;
      result.push(value.frame);
      if (value.deviceKey) seenDevices.add(value.deviceKey);
      if (result.length >= MAX_SLOTS) return result;
    }
    for (const [deviceKey, value] of cachedTickets) {
      if (seenDevices.has(deviceKey)) continue;
      result.push(value.frame);
      seenDevices.add(deviceKey);
      if (result.length >= MAX_SLOTS) break;
    }
    return result;
  };
}

const defaultRelay = createApprovalRelay();
const relaysByStateDir = new Map<string, ReturnType<typeof createApprovalRelay>>();

export function exchangeApprovalFrames(
  session: string,
  frame: string,
  now: number,
  stateDir?: string,
) {
  if (!stateDir) return defaultRelay(session, frame, now);
  let relay = relaysByStateDir.get(stateDir);
  if (!relay) {
    relay = createApprovalRelay({
      cachePath: NodePath.join(stateDir, "approval-relay-cache.json"),
    });
    relaysByStateDir.set(stateDir, relay);
  }
  return relay(session, frame, now);
}
