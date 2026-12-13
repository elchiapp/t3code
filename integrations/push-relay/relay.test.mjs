import * as NodeAssert from "node:assert/strict";
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeTest from "node:test";

import {
  buildAggregateState,
  computeAccessTokenHash,
  createRelayApp,
  normalizePemPrivateKey,
} from "./relay.mjs";

function makeDpopProof({ keyPair, method, url, accessToken, iat = 1_796_940_000 }) {
  const jwk = keyPair.publicKey.export({ format: "jwk" });
  const header = Buffer.from(
    JSON.stringify({
      typ: "dpop+jwt",
      alg: "ES256",
      jwk: { kty: jwk.kty, crv: jwk.crv, x: jwk.x, y: jwk.y },
    }),
  ).toString("base64url");
  const payloadObj = {
    htm: method,
    htu: url,
    jti: NodeCrypto.randomUUID(),
    iat,
    ...(accessToken ? { ath: computeAccessTokenHash(accessToken) } : {}),
  };
  const payload = Buffer.from(JSON.stringify(payloadObj)).toString("base64url");
  const sig = NodeCrypto.sign("sha256", Buffer.from(`${header}.${payload}`), {
    key: keyPair.privateKey,
    dsaEncoding: "ieee-p1363",
  }).toString("base64url");
  return `${header}.${payload}.${sig}`;
}

function makeEnvPublishProof({
  privateKey,
  environmentId,
  threadId,
  audience,
  state,
  now = 1_796_940_000,
}) {
  const header = Buffer.from(JSON.stringify({ alg: "EdDSA", typ: "t3-env-activity+jwt" })).toString(
    "base64url",
  );
  const payload = Buffer.from(
    JSON.stringify({
      iss: `t3-env:${environmentId}`,
      aud: audience,
      sub: environmentId,
      jti: NodeCrypto.randomUUID(),
      iat: now,
      exp: now + 300,
      environmentId,
      threadId,
      state,
    }),
  ).toString("base64url");
  const sig = NodeCrypto.sign(null, Buffer.from(`${header}.${payload}`), privateKey).toString(
    "base64url",
  );
  return `${header}.${payload}.${sig}`;
}

NodeTest.test(
  "full mobile DPoP registration + multi-env publish -> APNs alert & Live Activity lifecycle",
  async () => {
    const tmpDir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "t3-push-relay-test-"));
    const envProKeys = NodeCrypto.generateKeyPairSync("ed25519");
    const envVmKeys = NodeCrypto.generateKeyPairSync("ed25519");
    const publicOrigin = "https://turing-cloud.taild955ba.ts.net:8448";
    const clientSubjectToken =
      "eyJhbGciOiJub25lIn0.eyJzdWIiOiJ0My1wcml2YXRlLXB1c2gifQ.secret-token-123";
    const bootstrapToken = "boot-secret-123";
    const enrollToken = "enroll-secret-123";
    const adminToken = "admin-secret-123";

    NodeFS.writeFileSync(
      NodePath.join(tmpDir, "config.json"),
      JSON.stringify({
        publicOrigin,
        apns: { teamId: "MLH5T4W793", defaultTopic: "io.elchiapp.t3attested" },
        clientSubjectToken,
        accessTokenSecret: "access-signing-secret-xyz",
        adminBootstrapToken: bootstrapToken,
        enrollToken,
        adminToken,
        environments: {
          "env-pro": {
            label: "MacBook Pro",
            credential: "cred-pro",
            publicKey: envProKeys.publicKey.export({ type: "spki", format: "pem" }),
          },
        },
      }),
    );

    const sentPushes = [];
    const mockApns = {
      async send(msg) {
        sentPushes.push(msg);
        return { ok: true, apnsStatus: 200, apnsReason: null, apnsId: `apns-${sentPushes.length}` };
      },
      close() {},
    };

    let nowMs = 1_796_940_000_000;
    const app = createRelayApp({
      dataDir: tmpDir,
      apnsSenderOverride: mockApns,
      clock: () => nowMs,
    });
    await new Promise((resolve) => app.server.listen(0, "127.0.0.1", resolve));
    const { port } = app.server.address();
    const baseUrl = `http://127.0.0.1:${port}`;

    try {
      // 1. Health check
      const health = await fetch(`${baseUrl}/health`).then((r) => r.json());
      NodeAssert.deepEqual(health, { ok: true, service: "relay" });

      // 2. Enroll second environment (VM)
      const enrollRes = await fetch(`${baseUrl}/v1/admin/enroll-environment`, {
        method: "POST",
        headers: {
          authorization: `Bearer ${enrollToken}`,
          "content-type": "application/json",
        },
        body: JSON.stringify({
          environmentId: "env-vm",
          label: "turing-cloud",
          credential: "cred-vm",
          publicKey: envVmKeys.publicKey.export({ type: "spki", format: "pem" }),
        }),
      });
      NodeAssert.equal(enrollRes.status, 200);

      // 3. Exchange DPoP token
      const dpopKeyPair = NodeCrypto.generateKeyPairSync("ec", { namedCurve: "P-256" });
      const exchangeProof = makeDpopProof({
        keyPair: dpopKeyPair,
        method: "POST",
        url: `${publicOrigin}/v1/client/dpop-token`,
      });
      const tokenRes = await fetch(`${baseUrl}/v1/client/dpop-token`, {
        method: "POST",
        headers: {
          dpop: exchangeProof,
          "content-type": "application/x-www-form-urlencoded",
        },
        body: new URLSearchParams({
          grant_type: "urn:ietf:params:oauth:grant-type:token-exchange",
          subject_token: clientSubjectToken,
          subject_token_type: "urn:ietf:params:oauth:token-type:jwt",
          requested_token_type: "urn:ietf:params:oauth:token-type:access_token",
          resource: publicOrigin,
          scope: "mobile:registration",
          client_id: "t3-mobile",
        }),
      });
      NodeAssert.equal(tokenRes.status, 200);
      const tokenBody = await tokenRes.json();
      NodeAssert.equal(tokenBody.token_type, "DPoP");
      const accessToken = tokenBody.access_token;

      // 4. Register iOS device
      const regProof = makeDpopProof({
        keyPair: dpopKeyPair,
        method: "POST",
        url: `${publicOrigin}/v1/mobile/devices`,
        accessToken,
      });
      const regRes = await fetch(`${baseUrl}/v1/mobile/devices`, {
        method: "POST",
        headers: {
          authorization: `DPoP ${accessToken}`,
          dpop: regProof,
          "content-type": "application/json",
        },
        body: JSON.stringify({
          deviceId: "iphone-1",
          label: "Marco iPhone",
          platform: "ios",
          iosMajorVersion: 26,
          bundleId: "io.elchiapp.t3attested",
          apsEnvironment: "production",
          pushToken: "deadbeef".repeat(8),
          preferences: {
            liveActivitiesEnabled: true,
            notificationsEnabled: true,
            notifyOnApproval: true,
            notifyOnInput: true,
            notifyOnCompletion: true,
            notifyOnFailure: true,
          },
        }),
      });
      NodeAssert.equal(regRes.status, 200);

      // 5. Register freshly armed Live Activity push token before server publishes:
      //    relay stores it without prematurely ending it!
      const laProof = makeDpopProof({
        keyPair: dpopKeyPair,
        method: "POST",
        url: `${publicOrigin}/v1/mobile/live-activities`,
        accessToken,
      });
      const laRes = await fetch(`${baseUrl}/v1/mobile/live-activities`, {
        method: "POST",
        headers: {
          authorization: `DPoP ${accessToken}`,
          dpop: laProof,
          "content-type": "application/json",
        },
        body: JSON.stringify({
          deviceId: "iphone-1",
          activityPushToken: "cafe".repeat(16),
        }),
      });
      NodeAssert.equal(laRes.status, 200);
      NodeAssert.equal(sentPushes.length, 0);

      // 6. Pro publishes running thread -> immediately updates the armed Live Activity, no alert
      const runningState = {
        environmentId: "env-pro",
        threadId: "thread-1",
        projectTitle: "T3 Code",
        threadTitle: "Fix iOS push",
        phase: "running",
        headline: "Agent is working",
        modelTitle: "gemini-4-neon",
        updatedAt: new Date(nowMs).toISOString(),
        deepLink: "/threads/env-pro/thread-1",
      };
      const pub1 = await fetch(
        `${baseUrl}/v1/environments/env-pro/threads/thread-1/agent-activity`,
        {
          method: "POST",
          headers: {
            authorization: "Bearer cred-pro",
            "content-type": "application/json",
          },
          body: JSON.stringify({
            state: runningState,
            proof: makeEnvPublishProof({
              privateKey: envProKeys.privateKey,
              environmentId: "env-pro",
              threadId: "thread-1",
              audience: publicOrigin,
              state: runningState,
            }),
          }),
        },
      );
      NodeAssert.equal(pub1.status, 200);
      // Running does not fire an alert notification, but DOES update the armed Live Activity!
      NodeAssert.equal(sentPushes.filter((p) => p.pushType === "alert").length, 0);
      NodeAssert.equal(sentPushes.length, 1);
      NodeAssert.equal(sentPushes[0].pushType, "liveactivity");
      NodeAssert.equal(sentPushes[0].topic, "io.elchiapp.t3attested.push-type.liveactivity");
      NodeAssert.equal(sentPushes[0].payload.aps.event, "update");
      NodeAssert.equal(sentPushes[0].payload.aps["content-state"].name, "AgentActivity");
      const replayProps = JSON.parse(sentPushes[0].payload.aps["content-state"].props);
      NodeAssert.equal(replayProps.activeCount, 1);

      // 7. VM publishes waiting_for_approval -> fires alert + Live Activity update with 2 active threads
      sentPushes.length = 0;
      nowMs += 5000;
      const waitState = {
        environmentId: "env-vm",
        threadId: "thread-2",
        projectTitle: "Finance",
        threadTitle: "Run migration",
        phase: "waiting_for_approval",
        headline: "Approval needed",
        modelTitle: "gpt-6.2-sol",
        updatedAt: new Date(nowMs).toISOString(),
        deepLink: "/threads/env-vm/thread-2",
      };
      const pub2 = await fetch(
        `${baseUrl}/v1/environments/env-vm/threads/thread-2/agent-activity`,
        {
          method: "POST",
          headers: {
            authorization: "Bearer cred-vm",
            "content-type": "application/json",
          },
          body: JSON.stringify({
            state: waitState,
            proof: makeEnvPublishProof({
              privateKey: envVmKeys.privateKey,
              environmentId: "env-vm",
              threadId: "thread-2",
              audience: publicOrigin,
              state: waitState,
            }),
          }),
        },
      );
      NodeAssert.equal(pub2.status, 200);
      const alertPush = sentPushes.find((p) => p.pushType === "alert");
      NodeAssert.ok(alertPush, "expected APNs alert for waiting_for_approval");
      NodeAssert.equal(alertPush.payload.body.deepLink, "/threads/env-vm/thread-2");
      NodeAssert.match(alertPush.payload.aps.alert.subtitle, /turing-cloud/);
      const laPush = sentPushes.find((p) => p.pushType === "liveactivity");
      NodeAssert.ok(laPush, "expected Live Activity update");
      NodeAssert.equal(JSON.parse(laPush.payload.aps["content-state"].props).activeCount, 2);

      // 8. Snapshot endpoint returns the aggregated state
      const snapProof = makeDpopProof({
        keyPair: dpopKeyPair,
        method: "GET",
        url: `${publicOrigin}/v1/mobile/agent-activity`,
        accessToken,
      });
      const snapRes = await fetch(`${baseUrl}/v1/mobile/agent-activity`, {
        headers: { authorization: `DPoP ${accessToken}`, dpop: snapProof },
      });
      NodeAssert.equal(snapRes.status, 200);
      const snap = await snapRes.json();
      NodeAssert.equal(snap.aggregate.activeCount, 2);
      NodeAssert.equal(snap.aggregate.activities[0].phase, "waiting_for_approval");

      // 9. Duplicate alert suppression + completion ends Live Activity once both finish
      sentPushes.length = 0;
      const pub2Dup = await fetch(
        `${baseUrl}/v1/environments/env-vm/threads/thread-2/agent-activity`,
        {
          method: "POST",
          headers: {
            authorization: "Bearer cred-vm",
            "content-type": "application/json",
          },
          body: JSON.stringify({
            state: waitState,
            proof: makeEnvPublishProof({
              privateKey: envVmKeys.privateKey,
              environmentId: "env-vm",
              threadId: "thread-2",
              audience: publicOrigin,
              state: waitState,
            }),
          }),
        },
      );
      NodeAssert.equal(pub2Dup.status, 200);
      NodeAssert.equal(sentPushes.filter((p) => p.pushType === "alert").length, 0);

      // Tampered proof is rejected
      const badPub = await fetch(
        `${baseUrl}/v1/environments/env-pro/threads/thread-1/agent-activity`,
        {
          method: "POST",
          headers: {
            authorization: "Bearer cred-pro",
            "content-type": "application/json",
          },
          body: JSON.stringify({
            state: { ...runningState, phase: "completed" },
            proof: makeEnvPublishProof({
              privateKey: envProKeys.privateKey,
              environmentId: "env-pro",
              threadId: "thread-1",
              audience: publicOrigin,
              state: runningState,
            }),
          }),
        },
      );
      NodeAssert.equal(badPub.status, 401);

      // Complete thread-1 (thread-2 still waiting -> Live Activity stays active)
      sentPushes.length = 0;
      nowMs += 5000;
      const done1 = {
        ...runningState,
        phase: "completed",
        updatedAt: new Date(nowMs).toISOString(),
      };
      await fetch(`${baseUrl}/v1/environments/env-pro/threads/thread-1/agent-activity`, {
        method: "POST",
        headers: { authorization: "Bearer cred-pro", "content-type": "application/json" },
        body: JSON.stringify({
          state: done1,
          proof: makeEnvPublishProof({
            privateKey: envProKeys.privateKey,
            environmentId: "env-pro",
            threadId: "thread-1",
            audience: publicOrigin,
            state: done1,
          }),
        }),
      });
      NodeAssert.equal(sentPushes.filter((p) => p.pushType === "alert").length, 1);
      NodeAssert.equal(
        sentPushes.find((p) => p.pushType === "liveactivity")?.payload.aps.event,
        "update",
      );

      // Complete thread-2 -> activeCount hits 0, Live Activity ends with Done card
      sentPushes.length = 0;
      nowMs += 5000;
      const done2 = { ...waitState, phase: "completed", updatedAt: new Date(nowMs).toISOString() };
      await fetch(`${baseUrl}/v1/environments/env-vm/threads/thread-2/agent-activity`, {
        method: "POST",
        headers: { authorization: "Bearer cred-vm", "content-type": "application/json" },
        body: JSON.stringify({
          state: done2,
          proof: makeEnvPublishProof({
            privateKey: envVmKeys.privateKey,
            environmentId: "env-vm",
            threadId: "thread-2",
            audience: publicOrigin,
            state: done2,
          }),
        }),
      });
      NodeAssert.equal(sentPushes.filter((p) => p.pushType === "alert").length, 1);
      const laEnd = sentPushes.find((p) => p.pushType === "liveactivity");
      NodeAssert.equal(laEnd?.payload.aps.event, "end");
      NodeAssert.ok(laEnd.payload.aps["dismissal-date"] > laEnd.payload.aps.timestamp);

      // 10. One-time APNs key bootstrap works once and then locks out
      const testEcKey = NodeCrypto.generateKeyPairSync("ec", { namedCurve: "prime256v1" });
      const rawPem = testEcKey.privateKey.export({ type: "pkcs8", format: "pem" });
      const flattened = rawPem.replace(/\n/g, " ");
      const bootRes = await fetch(`${baseUrl}/v1/admin/bootstrap-apns`, {
        method: "POST",
        headers: {
          authorization: `Bearer ${bootstrapToken}`,
          "content-type": "application/json",
        },
        body: JSON.stringify({ keyId: "AB12CD34EF", teamId: "MLH5T4W793", privateKey: flattened }),
      });
      NodeAssert.equal(bootRes.status, 200);
      NodeAssert.equal(normalizePemPrivateKey(flattened), rawPem);

      // Second attempt rejected because bootstrapToken was cleared.
      const bootRes2 = await fetch(`${baseUrl}/v1/admin/bootstrap-apns`, {
        method: "POST",
        headers: {
          authorization: `Bearer ${bootstrapToken}`,
          "content-type": "application/json",
        },
        body: JSON.stringify({ keyId: "AB12CD34EF", teamId: "MLH5T4W793", privateKey: flattened }),
      });
      NodeAssert.equal(bootRes2.status, 401);
    } finally {
      await app.close();
      NodeFS.rmSync(tmpDir, { recursive: true, force: true });
    }
  },
);

NodeTest.test(
  "buildAggregateState stays within APNs 4KB payload budget even with long titles",
  () => {
    const threads = {};
    const nowMs = 1_796_940_000_000;
    for (let i = 0; i < 8; i += 1) {
      threads[`env:${i}`] = {
        receivedAtMs: nowMs,
        state: {
          environmentId: "5cfeabbc-a748-4f22-bc87-7b91f547c7bb",
          threadId: `thread-${i}-long-id-00000000-0000-0000-0000-000000000000`,
          projectTitle: "Very Long Project Name ".repeat(10),
          threadTitle: "Very Long Thread Title Describing Something Complex ".repeat(10),
          modelTitle: "claude-opus-5-5-something-very-long",
          phase: "running",
          headline: "Working",
          updatedAt: new Date(nowMs + i).toISOString(),
          deepLink: `/threads/5cfeabbc-a748-4f22-bc87-7b91f547c7bb/thread-${i}`,
        },
      };
    }
    const agg = buildAggregateState(threads, nowMs);
    NodeAssert.ok(agg);
    NodeAssert.equal(agg.activeCount, 8);
    NodeAssert.ok(Buffer.byteLength(JSON.stringify(agg), "utf8") <= 3400);
  },
);
