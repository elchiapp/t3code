#!/usr/bin/env node
/**
 * Private self-hosted T3 Attested push relay (zero external dependencies).
 *
 * Implements the T3 Relay mobile & environment agent-activity endpoints so T3 servers
 * (Pro, Air, turing-cloud) publish thread state via standard AgentAwarenessRelay and
 * iOS T3 Attested receives APNs alerts + Live Activity updates without Clerk or cloud relays.
 */
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodeHttp from "node:http";
import * as NodeHttp2 from "node:http2";
import * as NodeHttps from "node:https";
import * as NodePath from "node:path";
import * as NodeURL from "node:url";

const RELAY_ACTIVITY_PUBLISH_TYP = "t3-env-activity+jwt";
const DPOP_TYP = "dpop+jwt";
const DPOP_GRANT_TYPE = "urn:ietf:params:oauth:grant-type:token-exchange";
const DPOP_SUBJECT_TOKEN_TYPE = "urn:ietf:params:oauth:token-type:jwt";
const DPOP_ACCESS_TOKEN_TYPE = "urn:ietf:params:oauth:token-type:access_token";
const MOBILE_REGISTRATION_SCOPE = "mobile:registration";

const MAX_BODY_BYTES = 256 * 1024;
const DPOP_CLOCK_SKEW_SECONDS = 300;
const PROOF_CLOCK_SKEW_SECONDS = 60;
const ACCESS_TOKEN_TTL_SECONDS = 3600;
const APNS_JWT_REFRESH_MS = 45 * 60 * 1000;
const APNS_TIMEOUT_MS = 10_000;
const LIVE_ACTIVITY_STALE_SECONDS = 600;
const LIVE_ACTIVITY_DISMISS_AFTER_DONE_SECONDS = 300;
const TERMINAL_RETENTION_MS = 10 * 60 * 1000;
const ACTIVE_STALE_RETENTION_MS = 12 * 60 * 60 * 1000;
const ALERT_HISTORY_RETENTION_MS = 7 * 24 * 60 * 60 * 1000;
const MAX_LIVE_ACTIVITY_PROPS_BYTES = 3400;

const ACTIVE_PHASES = new Set(["starting", "running", "waiting_for_approval", "waiting_for_input"]);
const ALERT_PHASES = new Set(["waiting_for_approval", "waiting_for_input", "completed", "failed"]);

function b64urlEncode(input) {
  return Buffer.from(input).toString("base64url");
}

function b64urlDecode(input) {
  return Buffer.from(input, "base64url");
}

function safeEqualString(a, b) {
  if (typeof a !== "string" || typeof b !== "string") return false;
  const bufA = Buffer.from(a, "utf8");
  const bufB = Buffer.from(b, "utf8");
  if (bufA.length !== bufB.length) return false;
  return NodeCrypto.timingSafeEqual(bufA, bufB);
}

function normalizeOrigin(url) {
  return String(url ?? "")
    .trim()
    .replace(/\/+$/u, "");
}

function normalizeHtu(rawUrl) {
  try {
    const parsed = new URL(rawUrl);
    return `${parsed.origin}${parsed.pathname}`;
  } catch {
    return null;
  }
}

function truncateText(value, maxChars) {
  const s = String(value ?? "").trim();
  if (s.length <= maxChars) return s;
  return `${s.slice(0, Math.max(1, maxChars - 1)).trimEnd()}…`;
}

function truncateUtf8Bytes(value, maxBytes) {
  const str = String(value ?? "");
  if (Buffer.byteLength(str, "utf8") <= maxBytes) return str;
  return NodeCrypto.createHash("sha256").update(str).digest("hex").slice(0, maxBytes);
}

export function normalizePemPrivateKey(rawInput) {
  let raw = String(rawInput ?? "").trim();
  if (!raw.includes("BEGIN")) {
    const decoded = Buffer.from(raw.replace(/\s+/g, ""), "base64").toString("latin1");
    if (decoded.includes("BEGIN PRIVATE KEY")) {
      raw = decoded;
    }
  }
  const body = raw.replace(/-----(BEGIN|END) PRIVATE KEY-----/g, "").replace(/\s+/g, "");
  if (!/^[A-Za-z0-9+/=]{80,}$/.test(body)) {
    throw new Error("Input does not look like a PKCS#8 .p8 private key.");
  }
  const lines = body.match(/.{1,64}/g) ?? [];
  const pem = `-----BEGIN PRIVATE KEY-----\n${lines.join("\n")}\n-----END PRIVATE KEY-----\n`;
  // Validate key parses as EC P-256 for APNs ES256.
  const keyObj = NodeCrypto.createPrivateKey(pem);
  if (
    keyObj.asymmetricKeyType !== "ec" ||
    keyObj.asymmetricKeyDetails?.namedCurve !== "prime256v1"
  ) {
    throw new Error("APNs key must be an EC P-256 (prime256v1) private key.");
  }
  return pem;
}

export function computeDpopJwkThumbprint(jwk) {
  const canonical = JSON.stringify({
    crv: jwk.crv,
    kty: jwk.kty,
    x: jwk.x,
    y: jwk.y,
  });
  return NodeCrypto.createHash("sha256").update(canonical).digest("base64url");
}

export function computeAccessTokenHash(accessToken) {
  return NodeCrypto.createHash("sha256").update(accessToken, "utf8").digest("base64url");
}

export function verifyDpopProof({
  proof,
  method,
  expectedUrl,
  nowEpochSeconds,
  expectedThumbprint,
  expectedAccessToken,
}) {
  if (!proof || typeof proof !== "string" || !proof.trim()) {
    return { ok: false, reason: "Missing DPoP proof." };
  }
  const parts = proof.trim().split(".");
  if (parts.length !== 3 || !parts[0] || !parts[1] || !parts[2]) {
    return { ok: false, reason: "Malformed DPoP JWT." };
  }
  try {
    const header = JSON.parse(b64urlDecode(parts[0]).toString("utf8"));
    const payload = JSON.parse(b64urlDecode(parts[1]).toString("utf8"));
    if (header.typ !== DPOP_TYP || header.alg !== "ES256" || !header.jwk || header.jwk.d) {
      return { ok: false, reason: "Invalid DPoP JWT header." };
    }
    const { jwk } = header;
    if (jwk.kty !== "EC" || jwk.crv !== "P-256" || !jwk.x || !jwk.y) {
      return { ok: false, reason: "Unsupported DPoP JWK." };
    }
    const thumbprint = computeDpopJwkThumbprint(jwk);
    if (expectedThumbprint && thumbprint !== expectedThumbprint) {
      return { ok: false, reason: "DPoP key thumbprint mismatch." };
    }
    if (String(payload.htm ?? "").toUpperCase() !== method.toUpperCase()) {
      return { ok: false, reason: "DPoP method mismatch." };
    }
    const normalizedExpected = normalizeHtu(expectedUrl);
    if (!normalizedExpected || payload.htu !== normalizedExpected) {
      return { ok: false, reason: `DPoP URL mismatch (${payload.htu} != ${normalizedExpected}).` };
    }
    if (expectedAccessToken) {
      const expectedAth = computeAccessTokenHash(expectedAccessToken);
      if (payload.ath !== expectedAth) {
        return { ok: false, reason: "DPoP access token hash mismatch." };
      }
    }
    if (
      typeof payload.iat !== "number" ||
      Math.abs(nowEpochSeconds - payload.iat) > DPOP_CLOCK_SKEW_SECONDS
    ) {
      return { ok: false, reason: "DPoP proof outside allowed clock skew window." };
    }
    const publicKey = NodeCrypto.createPublicKey({
      key: { kty: "EC", crv: "P-256", x: jwk.x, y: jwk.y },
      format: "jwk",
    });
    const sig = b64urlDecode(parts[2]);
    const valid = NodeCrypto.verify(
      "sha256",
      Buffer.from(`${parts[0]}.${parts[1]}`, "utf8"),
      { key: publicKey, dsaEncoding: "ieee-p1363" },
      sig,
    );
    if (!valid) {
      return { ok: false, reason: "Invalid DPoP signature." };
    }
    return { ok: true, thumbprint, jti: String(payload.jti ?? ""), iat: payload.iat };
  } catch (err) {
    return { ok: false, reason: `Invalid DPoP proof: ${err.message}` };
  }
}

function signAccessToken({ secret, sub, jkt, scope, nowEpochSeconds }) {
  const header = b64urlEncode(JSON.stringify({ alg: "HS256", typ: "at+jwt" }));
  const payload = b64urlEncode(
    JSON.stringify({
      sub,
      cnf: { jkt },
      scope,
      iat: nowEpochSeconds,
      exp: nowEpochSeconds + ACCESS_TOKEN_TTL_SECONDS,
      jti: NodeCrypto.randomUUID(),
    }),
  );
  const sig = NodeCrypto.createHmac("sha256", Buffer.from(secret, "utf8"))
    .update(`${header}.${payload}`)
    .digest("base64url");
  return `${header}.${payload}.${sig}`;
}

function verifyAccessToken({ token, secret, nowEpochSeconds }) {
  const parts = String(token ?? "").split(".");
  if (parts.length !== 3) return { ok: false, reason: "Malformed access token." };
  const expectedSig = NodeCrypto.createHmac("sha256", Buffer.from(secret, "utf8"))
    .update(`${parts[0]}.${parts[1]}`)
    .digest("base64url");
  if (!safeEqualString(parts[2], expectedSig)) {
    return { ok: false, reason: "Invalid access token signature." };
  }
  try {
    const payload = JSON.parse(b64urlDecode(parts[1]).toString("utf8"));
    if (typeof payload.exp !== "number" || nowEpochSeconds >= payload.exp) {
      return { ok: false, reason: "Access token expired." };
    }
    return { ok: true, payload };
  } catch {
    return { ok: false, reason: "Invalid access token payload." };
  }
}

function deepEqualJson(a, b) {
  if (a === b) return true;
  if (a === null || b === null || typeof a !== "object" || typeof b !== "object") return false;
  if (Array.isArray(a) !== Array.isArray(b)) return false;
  if (Array.isArray(a)) {
    if (a.length !== b.length) return false;
    for (let i = 0; i < a.length; i += 1) {
      if (!deepEqualJson(a[i], b[i])) return false;
    }
    return true;
  }
  const keysA = Object.keys(a).filter((k) => a[k] !== undefined);
  const keysB = Object.keys(b).filter((k) => b[k] !== undefined);
  if (keysA.length !== keysB.length) return false;
  for (const k of keysA) {
    if (!Object.prototype.hasOwnProperty.call(b, k)) return false;
    if (!deepEqualJson(a[k], b[k])) return false;
  }
  return true;
}

export function verifyActivityPublishProof({
  proof,
  publicKeyPem,
  expectedEnvironmentId,
  expectedThreadId,
  expectedAudience,
  expectedState,
  nowEpochSeconds,
}) {
  const parts = String(proof ?? "").split(".");
  if (parts.length !== 3 || !parts[0] || !parts[1] || !parts[2]) {
    return { ok: false, reason: "Malformed publish proof JWT." };
  }
  try {
    const header = JSON.parse(b64urlDecode(parts[0]).toString("utf8"));
    const payload = JSON.parse(b64urlDecode(parts[1]).toString("utf8"));
    if (header.alg !== "EdDSA" || header.typ !== RELAY_ACTIVITY_PUBLISH_TYP) {
      return { ok: false, reason: "Unexpected publish proof header." };
    }
    const pubKey = NodeCrypto.createPublicKey(publicKeyPem);
    const sig = b64urlDecode(parts[2]);
    const valid = NodeCrypto.verify(
      null,
      Buffer.from(`${parts[0]}.${parts[1]}`, "utf8"),
      pubKey,
      sig,
    );
    if (!valid) {
      return { ok: false, reason: "Invalid publish proof Ed25519 signature." };
    }
    if (
      payload.iss !== `t3-env:${expectedEnvironmentId}` ||
      payload.sub !== expectedEnvironmentId
    ) {
      return { ok: false, reason: "Publish proof issuer/subject mismatch." };
    }
    if (normalizeOrigin(payload.aud) !== normalizeOrigin(expectedAudience)) {
      return { ok: false, reason: "Publish proof audience mismatch." };
    }
    if (payload.environmentId !== expectedEnvironmentId || payload.threadId !== expectedThreadId) {
      return { ok: false, reason: "Publish proof environment/thread mismatch." };
    }
    if (
      typeof payload.exp !== "number" ||
      nowEpochSeconds > payload.exp + PROOF_CLOCK_SKEW_SECONDS ||
      (typeof payload.iat === "number" && payload.iat > nowEpochSeconds + PROOF_CLOCK_SKEW_SECONDS)
    ) {
      return { ok: false, reason: "Publish proof expired or not yet valid." };
    }
    if (!deepEqualJson(payload.state ?? null, expectedState ?? null)) {
      return { ok: false, reason: "Publish proof state does not match request body." };
    }
    return { ok: true, payload };
  } catch (err) {
    return { ok: false, reason: `Publish proof verification error: ${err.message}` };
  }
}

export class ApnsHttp2Client {
  constructor({ teamId, keyId, privateKeyPem }) {
    this.teamId = teamId;
    this.keyId = keyId;
    this.privateKey = NodeCrypto.createPrivateKey(privateKeyPem);
    this.cachedJwt = null;
    this.cachedJwtCreatedAtMs = 0;
    this.sessions = new Map();
  }

  getProviderJwt(nowMs = Date.now()) {
    if (this.cachedJwt && nowMs - this.cachedJwtCreatedAtMs < APNS_JWT_REFRESH_MS) {
      return this.cachedJwt;
    }
    const iat = Math.floor(nowMs / 1000);
    const header = b64urlEncode(JSON.stringify({ alg: "ES256", kid: this.keyId }));
    const payload = b64urlEncode(JSON.stringify({ iss: this.teamId, iat }));
    const sig = NodeCrypto.sign("sha256", Buffer.from(`${header}.${payload}`, "utf8"), {
      key: this.privateKey,
      dsaEncoding: "ieee-p1363",
    }).toString("base64url");
    this.cachedJwt = `${header}.${payload}.${sig}`;
    this.cachedJwtCreatedAtMs = nowMs;
    return this.cachedJwt;
  }

  getSession(apsEnvironment) {
    const authority =
      apsEnvironment === "sandbox"
        ? "https://api.sandbox.push.apple.com"
        : "https://api.push.apple.com";
    const existing = this.sessions.get(authority);
    if (existing && !existing.closed && !existing.destroyed) {
      return existing;
    }
    const session = NodeHttp2.connect(authority);
    session.on("error", () => {
      if (this.sessions.get(authority) === session) this.sessions.delete(authority);
    });
    session.on("close", () => {
      if (this.sessions.get(authority) === session) this.sessions.delete(authority);
    });
    session.on("goaway", () => {
      if (this.sessions.get(authority) === session) this.sessions.delete(authority);
      session.close();
    });
    this.sessions.set(authority, session);
    return session;
  }

  async send({ apsEnvironment, deviceToken, pushType, topic, priority = 10, collapseId, payload }) {
    const session = this.getSession(apsEnvironment);
    const jwt = this.getProviderJwt();
    const body = Buffer.from(JSON.stringify(payload), "utf8");
    const headers = {
      ":method": "POST",
      ":path": `/3/device/${encodeURIComponent(deviceToken)}`,
      authorization: `bearer ${jwt}`,
      "apns-push-type": pushType,
      "apns-topic": topic,
      "apns-priority": String(priority),
      "content-type": "application/json",
      "content-length": String(body.length),
    };
    if (collapseId) {
      headers["apns-collapse-id"] = truncateUtf8Bytes(collapseId, 64);
    }

    return new Promise((resolve) => {
      let settled = false;
      const done = (result) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve(result);
      };
      const req = session.request(headers);
      const timer = setTimeout(() => {
        req.close();
        done({ ok: false, apnsStatus: null, apnsReason: "Timeout", apnsId: null });
      }, APNS_TIMEOUT_MS);

      let status = null;
      let apnsId = null;
      const chunks = [];
      req.on("response", (resHeaders) => {
        status = Number(resHeaders[":status"]) || null;
        apnsId = typeof resHeaders["apns-id"] === "string" ? resHeaders["apns-id"] : null;
      });
      req.on("data", (chunk) => chunks.push(chunk));
      req.on("end", () => {
        let reason = null;
        if (chunks.length > 0) {
          try {
            const parsed = JSON.parse(Buffer.concat(chunks).toString("utf8"));
            if (typeof parsed.reason === "string") reason = parsed.reason;
          } catch {
            // ignore non-json
          }
        }
        done({
          ok: status === 200,
          apnsStatus: status,
          apnsReason: reason,
          apnsId,
        });
      });
      req.on("error", (err) => {
        done({
          ok: false,
          apnsStatus: null,
          apnsReason: err.message || "TransportError",
          apnsId: null,
        });
      });
      req.end(body);
    });
  }

  close() {
    for (const session of this.sessions.values()) {
      try {
        session.close();
      } catch {
        // ignore
      }
    }
    this.sessions.clear();
  }
}

function phasePriority(phase) {
  if (phase === "waiting_for_approval" || phase === "waiting_for_input") return 0;
  if (phase === "failed") return 1;
  if (phase === "running" || phase === "starting") return 2;
  return 3;
}

function statusBadgeForPhase(phase) {
  switch (phase) {
    case "waiting_for_approval":
      return "Approval";
    case "waiting_for_input":
      return "Input";
    case "starting":
      return "Starting";
    case "running":
      return "Working";
    case "completed":
      return "Done";
    case "failed":
      return "Failed";
    case "stale":
      return "Out of date";
    default:
      return "Working";
  }
}

function isDeadApnsToken(result) {
  if (result.apnsStatus === 410) return true;
  if (
    result.apnsStatus === 400 &&
    (result.apnsReason === "BadDeviceToken" ||
      result.apnsReason === "Unregistered" ||
      result.apnsReason === "DeviceTokenNotForTopic")
  ) {
    return true;
  }
  return false;
}

function atomicWriteJson(filePath, value, mode = 0o600) {
  const dir = NodePath.dirname(filePath);
  NodeFS.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const tmpPath = `${filePath}.${NodeCrypto.randomUUID()}.tmp`;
  NodeFS.writeFileSync(tmpPath, `${JSON.stringify(value, null, 2)}\n`, { mode });
  NodeFS.chmodSync(tmpPath, mode);
  NodeFS.renameSync(tmpPath, filePath);
  NodeFS.chmodSync(filePath, mode);
}

function readJsonIfExists(filePath, fallback) {
  try {
    return JSON.parse(NodeFS.readFileSync(filePath, "utf8"));
  } catch (err) {
    if (err && err.code === "ENOENT") return fallback;
    throw err;
  }
}

function readRequestBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    req.on("data", (chunk) => {
      total += chunk.length;
      if (total > MAX_BODY_BYTES) {
        reject(Object.assign(new Error("Request body too large."), { statusCode: 413 }));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
    req.on("error", reject);
  });
}

function sendJson(res, statusCode, body) {
  const payload = JSON.stringify(body);
  res.writeHead(statusCode, {
    "content-type": "application/json; charset=utf-8",
    "content-length": Buffer.byteLength(payload),
    "cache-control": "no-store",
  });
  res.end(payload);
}

function buildAlertCopy(state, envLabel) {
  const threadTitle = truncateText(state.threadTitle || "Thread", 80);
  const projectTitle = truncateText(state.projectTitle || "T3 Attested", 40);
  const modelTitle = truncateText(state.modelTitle || "", 40);
  const subtitle = envLabel ? `${truncateText(envLabel, 28)} · ${projectTitle}` : projectTitle;

  switch (state.phase) {
    case "waiting_for_approval":
      return {
        title: `Approval needed · ${threadTitle}`,
        subtitle,
        body: "Tap to review and approve.",
      };
    case "waiting_for_input":
      return {
        title: `Input needed · ${threadTitle}`,
        subtitle,
        body: "Agent is waiting for your reply.",
      };
    case "failed":
      return {
        title: `Failed · ${threadTitle}`,
        subtitle,
        body: modelTitle ? `Run failed (${modelTitle}).` : "The agent run failed.",
      };
    case "completed":
    default:
      return {
        title: threadTitle,
        subtitle,
        body: modelTitle ? `Finished (${modelTitle})` : "Agent finished.",
      };
  }
}

export function buildAggregateState(threadsMap, nowMs = Date.now()) {
  const entries = Object.values(threadsMap).filter((entry) => {
    if (!entry?.state) return false;
    const ageMs = nowMs - (entry.receivedAtMs ?? nowMs);
    if (ACTIVE_PHASES.has(entry.state.phase)) {
      return ageMs <= ACTIVE_STALE_RETENTION_MS;
    }
    return ageMs <= TERMINAL_RETENTION_MS;
  });

  if (entries.length === 0) return null;

  const activeEntries = entries.filter((e) => ACTIVE_PHASES.has(e.state.phase));
  const activeCount = activeEntries.length;

  // When agents are active, prioritize active + waiting rows; if none active, keep recent terminal rows.
  const displayEntries = (activeCount > 0 ? entries : entries).slice().sort((a, b) => {
    const pDiff = phasePriority(a.state.phase) - phasePriority(b.state.phase);
    if (pDiff !== 0) return pDiff;
    return String(b.state.updatedAt ?? "").localeCompare(String(a.state.updatedAt ?? ""));
  });

  const makeRow = (entry, titleMax, projMax) => ({
    environmentId: entry.state.environmentId,
    threadId: entry.state.threadId,
    projectTitle: truncateText(entry.state.projectTitle || "Project", projMax),
    threadTitle: truncateText(entry.state.threadTitle || "Thread", titleMax),
    modelTitle: truncateText(entry.state.modelTitle || "Model", 28),
    phase: entry.state.phase,
    status: statusBadgeForPhase(entry.state.phase),
    updatedAt: entry.state.updatedAt || new Date(nowMs).toISOString(),
    deepLink:
      entry.state.deepLink ||
      `/threads/${encodeURIComponent(entry.state.environmentId)}/${encodeURIComponent(entry.state.threadId)}`,
  });

  const attentionCount = displayEntries.filter(
    (e) => e.state.phase === "waiting_for_approval" || e.state.phase === "waiting_for_input",
  ).length;
  const hasFailed = displayEntries.some((e) => e.state.phase === "failed");

  let subtitle;
  if (activeCount === 0) {
    subtitle = hasFailed ? "Agent work failed" : "Agent work completed";
  } else if (attentionCount > 0) {
    subtitle = `${attentionCount} need${attentionCount === 1 ? "s" : ""} attention`;
  } else {
    subtitle = `${activeCount} active agent${activeCount === 1 ? "" : "s"}`;
  }

  const latestUpdatedAt =
    displayEntries
      .map((e) => e.state.updatedAt)
      .filter(Boolean)
      .sort()
      .at(-1) ?? new Date(nowMs).toISOString();

  // Fit inside APNs 4 KB Live Activity payload budget.
  for (const [maxRows, titleMax, projMax] of [
    [5, 56, 28],
    [4, 42, 24],
    [3, 36, 20],
    [2, 30, 18],
    [1, 30, 18],
  ]) {
    const aggregate = {
      title: "T3 Attested",
      subtitle,
      activeCount,
      updatedAt: latestUpdatedAt,
      activities: displayEntries.slice(0, maxRows).map((e) => makeRow(e, titleMax, projMax)),
    };
    if (Buffer.byteLength(JSON.stringify(aggregate), "utf8") <= MAX_LIVE_ACTIVITY_PROPS_BYTES) {
      return aggregate;
    }
  }

  return {
    title: "T3 Attested",
    subtitle,
    activeCount,
    updatedAt: latestUpdatedAt,
    activities: displayEntries.slice(0, 1).map((e) => makeRow(e, 24, 16)),
  };
}

export function createRelayApp({
  dataDir,
  apnsSenderOverride = null,
  tlsCertPath = null,
  tlsKeyPath = null,
  clock = () => Date.now(),
  logger = console,
}) {
  const configPath = NodePath.join(dataDir, "config.json");
  const statePath = NodePath.join(dataDir, "state.json");
  const apnsKeyPath = NodePath.join(dataDir, "apns.p8");

  let config = readJsonIfExists(configPath, null);
  if (!config) {
    throw new Error(`Missing relay config at ${configPath}`);
  }
  config.environments ??= {};

  const state = readJsonIfExists(statePath, {
    devices: {},
    liveActivities: {},
    threads: {},
    alertHistory: {},
  });
  state.devices ??= {};
  state.liveActivities ??= {};
  state.threads ??= {};
  state.alertHistory ??= {};

  let apnsClient = null;
  function loadApnsClient() {
    if (apnsSenderOverride) return apnsSenderOverride;
    if (apnsClient) return apnsClient;
    if (!config.apns?.keyId || !config.apns?.teamId) return null;
    if (!NodeFS.existsSync(apnsKeyPath)) return null;
    const pem = NodeFS.readFileSync(apnsKeyPath, "utf8");
    apnsClient = new ApnsHttp2Client({
      teamId: config.apns.teamId,
      keyId: config.apns.keyId,
      privateKeyPem: pem,
    });
    return apnsClient;
  }

  function saveState() {
    atomicWriteJson(statePath, state, 0o600);
  }

  function saveConfig() {
    atomicWriteJson(configPath, config, 0o600);
  }

  function pruneStaleState() {
    const nowMs = clock();
    let changed = false;
    for (const [key, entry] of Object.entries(state.threads)) {
      const ageMs = nowMs - (entry.receivedAtMs ?? nowMs);
      const limit = ACTIVE_PHASES.has(entry.state?.phase)
        ? ACTIVE_STALE_RETENTION_MS
        : TERMINAL_RETENTION_MS;
      if (ageMs > limit) {
        delete state.threads[key];
        changed = true;
      }
    }
    for (const [key, entry] of Object.entries(state.alertHistory)) {
      if (nowMs - (entry.alertedAtMs ?? 0) > ALERT_HISTORY_RETENTION_MS) {
        delete state.alertHistory[key];
        changed = true;
      }
    }
    if (changed) saveState();
  }

  function shouldNotifyDeviceForPhase(device, phase) {
    if (!device?.pushToken || device.platform !== "ios") return false;
    const prefs = device.preferences ?? {};
    if (prefs.notificationsEnabled === false) return false;
    switch (phase) {
      case "waiting_for_approval":
        return prefs.notifyOnApproval !== false;
      case "waiting_for_input":
        return prefs.notifyOnInput !== false;
      case "completed":
        return prefs.notifyOnCompletion !== false;
      case "failed":
        return prefs.notifyOnFailure !== false;
      default:
        return false;
    }
  }

  async function deliverLiveActivityUpdate(device, activityPushToken, aggregate) {
    const sender = loadApnsClient();
    if (!sender) {
      return {
        deviceId: device.deviceId,
        kind: aggregate && aggregate.activeCount > 0 ? "live_activity_update" : "live_activity_end",
        ok: false,
        apnsStatus: null,
        apnsReason: "ApnsNotConfigured",
        apnsId: null,
      };
    }

    const nowSec = Math.floor(clock() / 1000);
    const topicBase = device.bundleId || config.apns?.defaultTopic || "io.elchiapp.t3attested";
    const isActive = Boolean(aggregate && aggregate.activeCount > 0);
    const event = isActive ? "update" : "end";
    const kind = isActive ? "live_activity_update" : "live_activity_end";

    const propsObject = aggregate ?? {
      title: "T3 Attested",
      subtitle: "Agent work completed",
      activeCount: 0,
      updatedAt: new Date(clock()).toISOString(),
      activities: [],
    };
    const aps = {
      timestamp: nowSec,
      event,
      "content-state": {
        name: "AgentActivity",
        props: JSON.stringify(propsObject),
      },
    };
    if (isActive) {
      aps["stale-date"] = nowSec + LIVE_ACTIVITY_STALE_SECONDS;
    } else {
      aps["dismissal-date"] =
        aggregate && aggregate.activities.length > 0
          ? nowSec + LIVE_ACTIVITY_DISMISS_AFTER_DONE_SECONDS
          : nowSec;
    }

    const result = await sender.send({
      apsEnvironment: device.apsEnvironment === "sandbox" ? "sandbox" : "production",
      deviceToken: activityPushToken,
      pushType: "liveactivity",
      topic: `${topicBase}.push-type.liveactivity`,
      priority: 10,
      payload: { aps },
    });

    if (isDeadApnsToken(result) || event === "end") {
      if (state.liveActivities[device.deviceId]?.activityPushToken === activityPushToken) {
        delete state.liveActivities[device.deviceId];
      }
    }

    return {
      deviceId: device.deviceId,
      kind,
      ok: result.ok,
      apnsStatus: result.apnsStatus,
      apnsReason: result.apnsReason,
      apnsId: result.apnsId,
    };
  }

  async function deliverAlertNotification(device, activityState, envLabel) {
    const sender = loadApnsClient();
    if (!sender) {
      return {
        deviceId: device.deviceId,
        kind: "push_notification",
        ok: false,
        apnsStatus: null,
        apnsReason: "ApnsNotConfigured",
        apnsId: null,
      };
    }

    const topic = device.bundleId || config.apns?.defaultTopic || "io.elchiapp.t3attested";
    const alert = buildAlertCopy(activityState, envLabel);
    const deepLink =
      activityState.deepLink ||
      `/threads/${encodeURIComponent(activityState.environmentId)}/${encodeURIComponent(activityState.threadId)}`;
    const customData = {
      deepLink,
      environmentId: activityState.environmentId,
      threadId: activityState.threadId,
      phase: activityState.phase,
    };

    const result = await sender.send({
      apsEnvironment: device.apsEnvironment === "sandbox" ? "sandbox" : "production",
      deviceToken: device.pushToken,
      pushType: "alert",
      topic,
      priority: 10,
      collapseId: `${activityState.environmentId}:${activityState.threadId}`,
      payload: {
        aps: {
          alert,
          sound: "default",
          "thread-id": `${activityState.environmentId}:${activityState.threadId}`,
          "interruption-level": "active",
        },
        // expo-notifications reads UNNotificationContent.userInfo["body"] for remote pushes on iOS.
        body: customData,
        ...customData,
      },
    });

    if (isDeadApnsToken(result)) {
      if (state.devices[device.deviceId]) {
        delete state.devices[device.deviceId].pushToken;
      }
    }

    return {
      deviceId: device.deviceId,
      kind: "push_notification",
      ok: result.ok,
      apnsStatus: result.apnsStatus,
      apnsReason: result.apnsReason,
      apnsId: result.apnsId,
    };
  }

  function authenticateMobileDpop(req, pathname) {
    const authHeader = String(req.headers.authorization ?? "").trim();
    if (!authHeader.startsWith("DPoP ")) {
      return { ok: false, status: 401, reason: "Missing DPoP authorization header." };
    }
    const accessToken = authHeader.slice("DPoP ".length).trim();
    const nowSec = Math.floor(clock() / 1000);
    const verifiedToken = verifyAccessToken({
      token: accessToken,
      secret: config.accessTokenSecret,
      nowEpochSeconds: nowSec,
    });
    if (!verifiedToken.ok) {
      return { ok: false, status: 401, reason: verifiedToken.reason };
    }
    const scopes = String(verifiedToken.payload.scope ?? "")
      .split(/\s+/)
      .filter(Boolean);
    if (!scopes.includes(MOBILE_REGISTRATION_SCOPE)) {
      return { ok: false, status: 403, reason: "Insufficient scope." };
    }
    const expectedUrl = `${normalizeOrigin(config.publicOrigin)}${pathname}`;
    const dpop = verifyDpopProof({
      proof: req.headers.dpop,
      method: req.method || "GET",
      expectedUrl,
      nowEpochSeconds: nowSec,
      expectedThumbprint: verifiedToken.payload.cnf?.jkt,
      expectedAccessToken: accessToken,
    });
    if (!dpop.ok) {
      return { ok: false, status: 401, reason: dpop.reason };
    }
    return { ok: true, principal: verifiedToken.payload };
  }

  function authenticateAdmin(req, tokenField) {
    const expected = config[tokenField];
    if (!expected) return false;
    const authHeader = String(req.headers.authorization ?? "").trim();
    if (!authHeader.startsWith("Bearer ")) return false;
    return safeEqualString(authHeader.slice("Bearer ".length).trim(), expected);
  }

  async function handleRequest(req, res) {
    const parsedUrl = new URL(req.url || "/", "http://127.0.0.1");
    const pathname = parsedUrl.pathname;
    const method = (req.method || "GET").toUpperCase();

    try {
      // 1. Health check
      if (method === "GET" && pathname === "/health") {
        return sendJson(res, 200, { ok: true, service: "relay" });
      }

      // 2. OAuth token exchange -> DPoP access token
      if (method === "POST" && pathname === "/v1/client/dpop-token") {
        const rawBody = await readRequestBody(req);
        const params = new URLSearchParams(rawBody);
        const grantType = params.get("grant_type");
        const subjectToken = params.get("subject_token");
        const subjectTokenType = params.get("subject_token_type");
        const requestedTokenType = params.get("requested_token_type");
        const scope = params.get("scope") || "";
        const clientId = params.get("client_id");

        if (
          grantType !== DPOP_GRANT_TYPE ||
          subjectTokenType !== DPOP_SUBJECT_TOKEN_TYPE ||
          requestedTokenType !== DPOP_ACCESS_TOKEN_TYPE ||
          (clientId !== "t3-mobile" && clientId !== "t3-web")
        ) {
          return sendJson(res, 400, { message: "Invalid token exchange parameters." });
        }
        if (
          !config.clientSubjectToken ||
          !safeEqualString(subjectToken, config.clientSubjectToken)
        ) {
          return sendJson(res, 401, { message: "Unauthorized client subject token." });
        }
        const scopes = scope.split(/\s+/).filter(Boolean);
        if (!scopes.includes(MOBILE_REGISTRATION_SCOPE)) {
          return sendJson(res, 400, { message: "Unsupported scope." });
        }
        const nowSec = Math.floor(clock() / 1000);
        const expectedUrl = `${normalizeOrigin(config.publicOrigin)}${pathname}`;
        const dpop = verifyDpopProof({
          proof: req.headers.dpop,
          method: "POST",
          expectedUrl,
          nowEpochSeconds: nowSec,
        });
        if (!dpop.ok) {
          return sendJson(res, 401, { message: dpop.reason });
        }
        const accessToken = signAccessToken({
          secret: config.accessTokenSecret,
          sub: "t3-private-push",
          jkt: dpop.thumbprint,
          scope: MOBILE_REGISTRATION_SCOPE,
          nowEpochSeconds: nowSec,
        });
        return sendJson(res, 200, {
          access_token: accessToken,
          issued_token_type: DPOP_ACCESS_TOKEN_TYPE,
          token_type: "DPoP",
          expires_in: ACCESS_TOKEN_TTL_SECONDS,
          scope: MOBILE_REGISTRATION_SCOPE,
        });
      }

      // 3. Mobile device registration
      if (method === "POST" && pathname === "/v1/mobile/devices") {
        const auth = authenticateMobileDpop(req, pathname);
        if (!auth.ok) return sendJson(res, auth.status, { message: auth.reason });
        const body = JSON.parse((await readRequestBody(req)) || "{}");
        if (!body.deviceId || typeof body.deviceId !== "string") {
          return sendJson(res, 400, { message: "deviceId is required." });
        }
        const existing = state.devices[body.deviceId] ?? {};
        state.devices[body.deviceId] = {
          deviceId: body.deviceId,
          label: body.label || existing.label || "iOS device",
          platform: body.platform || existing.platform || "ios",
          iosMajorVersion: body.iosMajorVersion ?? existing.iosMajorVersion ?? null,
          appVersion: body.appVersion ?? existing.appVersion ?? null,
          bundleId:
            body.bundleId ||
            existing.bundleId ||
            config.apns?.defaultTopic ||
            "io.elchiapp.t3attested",
          apsEnvironment: body.apsEnvironment || existing.apsEnvironment || "production",
          pushToken: body.pushToken ?? existing.pushToken ?? undefined,
          preferences: {
            liveActivitiesEnabled: body.preferences?.liveActivitiesEnabled ?? true,
            notificationsEnabled: body.preferences?.notificationsEnabled ?? true,
            notifyOnApproval: body.preferences?.notifyOnApproval ?? true,
            notifyOnInput: body.preferences?.notifyOnInput ?? true,
            notifyOnCompletion: body.preferences?.notifyOnCompletion ?? true,
            notifyOnFailure: body.preferences?.notifyOnFailure ?? true,
          },
          updatedAt: new Date(clock()).toISOString(),
        };
        saveState();
        logger.info(
          `[push-relay] registered device ${body.deviceId} (${body.platform}, hasPushToken=${Boolean(state.devices[body.deviceId].pushToken)}, env=${state.devices[body.deviceId].apsEnvironment})`,
        );
        return sendJson(res, 200, { ok: true });
      }

      // 4. Mobile device unregistration
      const unregisterMatch = /^\/v1\/mobile\/devices\/([^/]+)$/.exec(pathname);
      if (method === "DELETE" && unregisterMatch) {
        const auth = authenticateMobileDpop(req, pathname);
        if (!auth.ok) return sendJson(res, auth.status, { message: auth.reason });
        const deviceId = decodeURIComponent(unregisterMatch[1]);
        delete state.devices[deviceId];
        delete state.liveActivities[deviceId];
        saveState();
        return sendJson(res, 200, { ok: true });
      }

      // 5. Mobile Live Activity token registration + immediate replay
      if (method === "POST" && pathname === "/v1/mobile/live-activities") {
        const auth = authenticateMobileDpop(req, pathname);
        if (!auth.ok) return sendJson(res, auth.status, { message: auth.reason });
        const body = JSON.parse((await readRequestBody(req)) || "{}");
        if (!body.deviceId || !body.activityPushToken) {
          return sendJson(res, 400, { message: "deviceId and activityPushToken are required." });
        }
        const isKnownToken =
          state.liveActivities[body.deviceId]?.activityPushToken === body.activityPushToken;
        state.liveActivities[body.deviceId] = {
          activityPushToken: body.activityPushToken,
          updatedAt: new Date(clock()).toISOString(),
        };
        saveState();
        const device = state.devices[body.deviceId] ?? {
          deviceId: body.deviceId,
          platform: "ios",
          bundleId: config.apns?.defaultTopic || "io.elchiapp.t3attested",
          apsEnvironment: "production",
          preferences: { liveActivitiesEnabled: true },
        };
        pruneStaleState();
        const aggregate = buildAggregateState(state.threads, clock());
        if (
          device.preferences?.liveActivitiesEnabled !== false &&
          ((aggregate && aggregate.activeCount > 0) || isKnownToken)
        ) {
          // Replay active state right away, or end a known stale token whose work already finished.
          // Never immediately end a brand-new armed token before the server's "starting" event arrives.
          await deliverLiveActivityUpdate(device, body.activityPushToken, aggregate);
          saveState();
        }
        return sendJson(res, 200, { ok: true });
      }

      // 6. Mobile agent-activity aggregate snapshot
      if (method === "GET" && pathname === "/v1/mobile/agent-activity") {
        const auth = authenticateMobileDpop(req, pathname);
        if (!auth.ok) return sendJson(res, auth.status, { message: auth.reason });
        pruneStaleState();
        const aggregate = buildAggregateState(state.threads, clock());
        return sendJson(res, 200, { aggregate });
      }

      // 7. Environment agent-activity publish
      const publishMatch = /^\/v1\/environments\/([^/]+)\/threads\/([^/]+)\/agent-activity$/.exec(
        pathname,
      );
      if (method === "POST" && publishMatch) {
        const environmentId = decodeURIComponent(publishMatch[1]);
        const threadId = decodeURIComponent(publishMatch[2]);
        const envConfig = config.environments[environmentId];
        if (!envConfig) {
          return sendJson(res, 401, { message: "Unknown environment." });
        }
        const authHeader = String(req.headers.authorization ?? "").trim();
        if (
          !authHeader.startsWith("Bearer ") ||
          !safeEqualString(authHeader.slice("Bearer ".length).trim(), envConfig.credential)
        ) {
          return sendJson(res, 401, { message: "Invalid environment credential." });
        }
        const body = JSON.parse((await readRequestBody(req)) || "{}");
        const nowSec = Math.floor(clock() / 1000);
        const proofCheck = verifyActivityPublishProof({
          proof: body.proof,
          publicKeyPem: envConfig.publicKey,
          expectedEnvironmentId: environmentId,
          expectedThreadId: threadId,
          expectedAudience: config.publicOrigin,
          expectedState: body.state ?? null,
          nowEpochSeconds: nowSec,
        });
        if (!proofCheck.ok) {
          return sendJson(res, 401, { message: proofCheck.reason });
        }

        pruneStaleState();
        const key = `${environmentId}:${threadId}`;
        const nextState = body.state ?? null;
        const previousEntry = state.threads[key];
        const previousPhase = previousEntry?.state?.phase ?? null;

        if (nextState === null) {
          delete state.threads[key];
        } else {
          state.threads[key] = {
            state: nextState,
            receivedAtMs: clock(),
          };
        }

        const deliveries = [];

        // Decide whether this transition should fire a push alert.
        if (nextState && ALERT_PHASES.has(nextState.phase)) {
          const prevAlert = state.alertHistory[key];
          const sameAsLastAlert =
            prevAlert &&
            prevAlert.phase === nextState.phase &&
            prevAlert.updatedAt === nextState.updatedAt;
          const duplicateTerminalWithoutActive =
            (nextState.phase === "completed" || nextState.phase === "failed") &&
            previousPhase === nextState.phase &&
            prevAlert?.phase === nextState.phase;

          if (!sameAsLastAlert && !duplicateTerminalWithoutActive) {
            state.alertHistory[key] = {
              phase: nextState.phase,
              updatedAt: nextState.updatedAt,
              alertedAtMs: clock(),
            };
            for (const device of Object.values(state.devices)) {
              if (!shouldNotifyDeviceForPhase(device, nextState.phase)) continue;
              const delivery = await deliverAlertNotification(device, nextState, envConfig.label);
              deliveries.push(delivery);
            }
          }
        }

        // Push updated aggregate to any registered iOS Live Activities.
        const aggregate = buildAggregateState(state.threads, clock());
        for (const [deviceId, liveActivity] of Object.entries({ ...state.liveActivities })) {
          const device = state.devices[deviceId];
          if (!device || device.preferences?.liveActivitiesEnabled === false) continue;
          const delivery = await deliverLiveActivityUpdate(
            device,
            liveActivity.activityPushToken,
            aggregate,
          );
          deliveries.push(delivery);
        }

        saveState();
        return sendJson(res, 200, { ok: true, deliveries });
      }

      // 8. Admin: one-time APNs key bootstrap (auto-disables after success)
      if (method === "POST" && pathname === "/v1/admin/bootstrap-apns") {
        const tailscaleUser = String(req.headers["tailscale-user-login"] ?? "").trim();
        const remoteIp = String(req.socket?.remoteAddress ?? "").replace(/^::ffff:/, "");
        const allowedBootstrapIps = Array.isArray(config.allowedBootstrapIps)
          ? config.allowedBootstrapIps
          : [];
        const allowedByTailscale =
          config.allowTailscaleBootstrap === true &&
          !NodeFS.existsSync(apnsKeyPath) &&
          (tailscaleUser.length > 0 || allowedBootstrapIps.includes(remoteIp));
        if (!authenticateAdmin(req, "adminBootstrapToken") && !allowedByTailscale) {
          return sendJson(res, 401, { message: "Unauthorized." });
        }
        const body = JSON.parse((await readRequestBody(req)) || "{}");
        const keyId = String(body.keyId ?? "").trim();
        const teamId = String(body.teamId ?? config.apns?.teamId ?? "").trim();
        if (!/^[A-Z0-9]{10}$/.test(keyId)) {
          return sendJson(res, 400, { message: "Invalid 10-character APNs Key ID." });
        }
        if (!/^[A-Z0-9]{10}$/.test(teamId)) {
          return sendJson(res, 400, { message: "Invalid 10-character Apple Team ID." });
        }
        const pem = normalizePemPrivateKey(body.privateKey);
        const tmpKey = `${apnsKeyPath}.${NodeCrypto.randomUUID()}.tmp`;
        NodeFS.writeFileSync(tmpKey, pem, { mode: 0o600 });
        NodeFS.chmodSync(tmpKey, 0o600);
        NodeFS.renameSync(tmpKey, apnsKeyPath);
        NodeFS.chmodSync(apnsKeyPath, 0o600);

        config.apns = {
          ...config.apns,
          teamId,
          keyId,
          keyFile: "apns.p8",
          defaultTopic: config.apns?.defaultTopic || "io.elchiapp.t3attested",
        };
        delete config.adminBootstrapToken;
        delete config.allowTailscaleBootstrap;
        delete config.allowedBootstrapIps;
        saveConfig();
        if (apnsClient) {
          apnsClient.close();
          apnsClient = null;
        }
        logger.info(`[push-relay] APNs key configured (team=${teamId}, keyId=${keyId})`);
        return sendJson(res, 200, {
          ok: true,
          keyId,
          teamId,
          clientSubjectToken: config.clientSubjectToken,
          adminToken: config.adminToken,
          enrollToken: config.enrollToken,
        });
      }

      // 9. Admin: enroll/update an environment publisher
      if (method === "POST" && pathname === "/v1/admin/enroll-environment") {
        const body = JSON.parse((await readRequestBody(req)) || "{}");
        const { environmentId, label, publicKey, credential } = body;
        const tailscaleUser = String(req.headers["tailscale-user-login"] ?? "").trim();
        const remoteIp = String(req.socket?.remoteAddress ?? "").replace(/^::ffff:/, "");
        const expectedPeerIp =
          config.allowTailscaleEnrollPeers && typeof environmentId === "string"
            ? config.allowTailscaleEnrollPeers[environmentId]
            : undefined;
        const allowedByTailscaleHeader =
          Array.isArray(config.allowTailscaleEnrollIds) &&
          typeof environmentId === "string" &&
          config.allowTailscaleEnrollIds.includes(environmentId) &&
          tailscaleUser.length > 0;
        const allowedByTailscalePeer =
          typeof expectedPeerIp === "string" && expectedPeerIp === remoteIp;
        if (
          !authenticateAdmin(req, "enrollToken") &&
          !allowedByTailscaleHeader &&
          !allowedByTailscalePeer
        ) {
          return sendJson(res, 401, { message: "Unauthorized." });
        }
        if (!environmentId || !publicKey || !credential) {
          return sendJson(res, 400, {
            message: "environmentId, publicKey, and credential are required.",
          });
        }
        // Validate SPKI Ed25519 public key.
        const pub = NodeCrypto.createPublicKey(publicKey);
        if (pub.asymmetricKeyType !== "ed25519") {
          return sendJson(res, 400, { message: "publicKey must be an Ed25519 SPKI PEM." });
        }
        config.environments[environmentId] = {
          label: String(label || environmentId).trim(),
          publicKey: String(publicKey).trim(),
          credential: String(credential).trim(),
        };
        if (Array.isArray(config.allowTailscaleEnrollIds)) {
          config.allowTailscaleEnrollIds = config.allowTailscaleEnrollIds.filter(
            (id) => id !== environmentId,
          );
          if (config.allowTailscaleEnrollIds.length === 0) {
            delete config.allowTailscaleEnrollIds;
          }
        }
        if (config.allowTailscaleEnrollPeers && environmentId in config.allowTailscaleEnrollPeers) {
          delete config.allowTailscaleEnrollPeers[environmentId];
          if (Object.keys(config.allowTailscaleEnrollPeers).length === 0) {
            delete config.allowTailscaleEnrollPeers;
          }
        }
        saveConfig();
        logger.info(
          `[push-relay] enrolled environment ${environmentId} (${label || environmentId})`,
        );
        return sendJson(res, 200, { ok: true, environmentId });
      }

      // 10. Admin: non-secret diagnostics status
      if (method === "GET" && pathname === "/v1/admin/status") {
        if (!authenticateAdmin(req, "adminToken")) {
          return sendJson(res, 401, { message: "Unauthorized." });
        }
        pruneStaleState();
        return sendJson(res, 200, {
          ok: true,
          publicOrigin: config.publicOrigin,
          apnsConfigured: Boolean(config.apns?.keyId && NodeFS.existsSync(apnsKeyPath)),
          apnsKeyId: config.apns?.keyId ?? null,
          environments: Object.entries(config.environments).map(([id, env]) => ({
            environmentId: id,
            label: env.label,
          })),
          devices: Object.values(state.devices).map((d) => ({
            deviceId: d.deviceId,
            label: d.label,
            platform: d.platform,
            bundleId: d.bundleId,
            apsEnvironment: d.apsEnvironment,
            hasPushToken: Boolean(d.pushToken),
            preferences: d.preferences,
            updatedAt: d.updatedAt,
          })),
          liveActivityCount: Object.keys(state.liveActivities).length,
          trackedThreadCount: Object.keys(state.threads).length,
        });
      }

      // 11. Admin: send a test alert to all registered iOS devices
      if (method === "POST" && pathname === "/v1/admin/test-push") {
        if (!authenticateAdmin(req, "adminToken")) {
          return sendJson(res, 401, { message: "Unauthorized." });
        }
        const body = JSON.parse((await readRequestBody(req)) || "{}");
        const deliveries = [];
        for (const device of Object.values(state.devices)) {
          if (!device.pushToken || device.platform !== "ios") continue;
          const result = await deliverAlertNotification(
            device,
            {
              environmentId: body.environmentId || "test",
              threadId: body.threadId || "test",
              projectTitle: body.projectTitle || "T3 Attested",
              threadTitle: body.threadTitle || "Push notifications are live",
              phase: "completed",
              modelTitle: "APNs",
              updatedAt: new Date(clock()).toISOString(),
              deepLink: body.deepLink || "/",
            },
            body.envLabel || "turing-cloud",
          );
          deliveries.push(result);
        }
        saveState();
        return sendJson(res, 200, { ok: true, deliveries });
      }

      return sendJson(res, 404, { message: "Not found." });
    } catch (err) {
      const status = err?.statusCode || (err instanceof SyntaxError ? 400 : 500);
      logger.error(`[push-relay] ${method} ${pathname} error:`, err?.message || err);
      return sendJson(res, status, { message: err?.message || "Internal server error." });
    }
  }

  const server =
    tlsCertPath && tlsKeyPath
      ? NodeHttps.createServer(
          {
            cert: NodeFS.readFileSync(tlsCertPath),
            key: NodeFS.readFileSync(tlsKeyPath),
          },
          (req, res) => {
            void handleRequest(req, res);
          },
        )
      : NodeHttp.createServer((req, res) => {
          void handleRequest(req, res);
        });

  let lastCertMtimeMs = tlsCertPath ? NodeFS.statSync(tlsCertPath).mtimeMs : 0;
  function reloadTlsCertIfChanged(force = false) {
    if (!tlsCertPath || !tlsKeyPath || typeof server.setSecureContext !== "function") return;
    try {
      const mtimeMs = NodeFS.statSync(tlsCertPath).mtimeMs;
      if (!force && mtimeMs === lastCertMtimeMs) return;
      server.setSecureContext({
        cert: NodeFS.readFileSync(tlsCertPath),
        key: NodeFS.readFileSync(tlsKeyPath),
      });
      lastCertMtimeMs = mtimeMs;
      logger.info("[push-relay] reloaded TLS certificate");
    } catch (err) {
      logger.error("[push-relay] TLS certificate reload failed:", err?.message || err);
    }
  }

  const pruneTimer = setInterval(() => {
    pruneStaleState();
    reloadTlsCertIfChanged(false);
  }, 60_000);
  pruneTimer.unref?.();

  return {
    server,
    reloadTlsCert: () => reloadTlsCertIfChanged(true),
    close() {
      clearInterval(pruneTimer);
      apnsClient?.close();
      return new Promise((resolve) => server.close(() => resolve()));
    },
  };
}

const isMain =
  process.argv[1] &&
  NodePath.resolve(process.argv[1]) === NodePath.resolve(NodeURL.fileURLToPath(import.meta.url));

if (isMain) {
  const dataDir = process.env.T3_PUSH_RELAY_DATA_DIR || NodePath.resolve(process.cwd(), "data");
  const host = process.env.T3_PUSH_RELAY_HOST || "127.0.0.1";
  const port = Number(process.env.T3_PUSH_RELAY_PORT || 3448);
  const tlsCertPath = process.env.T3_PUSH_RELAY_TLS_CERT || "";
  const tlsKeyPath = process.env.T3_PUSH_RELAY_TLS_KEY || "";
  const app = createRelayApp({
    dataDir,
    tlsCertPath: tlsCertPath || null,
    tlsKeyPath: tlsKeyPath || null,
  });
  const scheme = tlsCertPath && tlsKeyPath ? "https" : "http";
  app.server.listen(port, host, () => {
    console.log(`[push-relay] listening on ${scheme}://${host}:${port} (dataDir=${dataDir})`);
  });
  process.on("SIGHUP", () => app.reloadTlsCert());
  for (const sig of ["SIGTERM", "SIGINT"]) {
    process.on(sig, () => {
      void app.close().then(() => process.exit(0));
    });
  }
}
