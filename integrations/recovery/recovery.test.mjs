import * as NodeChildProcess from "node:child_process";
import * as NodeTest from "node:test";
const { test } = NodeTest;
import * as NodeAssert from "node:assert/strict";
const assert = NodeAssert.default;
import * as NodeFS from "node:fs";
const { mkdtempSync, mkdirSync, writeFileSync, rmSync, readFileSync, readdirSync } = NodeFS;
import * as NodeOS from "node:os";
const { tmpdir } = NodeOS;
import * as NodePath from "node:path";
const { join } = NodePath;
import * as NodeSqlite from "node:sqlite";
const { DatabaseSync } = NodeSqlite;
import { generateIdentity, identityToRecipient } from "age-encryption";
import { backup } from "./export.mjs";
import { openArchive, openBytes } from "./archive.mjs";

export async function fixture(root, count = 2050) {
  const userdata = join(root, "original");
  const state = join(root, "private");
  const output = join(root, "export");
  mkdirSync(join(userdata, "attachments"), { recursive: true });
  const key = await generateIdentity();
  const args = { userdata, output, name: "demo", state, recipient: await identityToRecipient(key) };
  const db = new DatabaseSync(join(userdata, "statev2.sqlite"));
  db.exec(`CREATE TABLE projection_projects(project_id,title);
    CREATE TABLE orchestration_v2_projection_threads(thread_id,title,created_at,updated_at,archived_at,deleted_at,project_id,payload_json);
    CREATE TABLE orchestration_v2_projection_messages(message_id,thread_id,role,created_at,streaming,payload_json);
    INSERT INTO projection_projects VALUES ('p','Field notes');
    INSERT INTO orchestration_v2_projection_threads VALUES ('a','Travel plans','2026-01-02','2026-02-03',NULL,NULL,'p','{}'),('b','Deleted','2026-01-01','2026-01-03',NULL,'gone','p','{}');
    CREATE TABLE auth_sessions(value); INSERT INTO auth_sessions VALUES ('DO-NOT-EXPORT');
    BEGIN;`);
  const s = db.prepare("INSERT INTO orchestration_v2_projection_messages VALUES(?,?,?,?,?,?)");
  const attachment = {
    type: "file",
    id: "first",
    name: "notes.txt",
    mimeType: "text/plain",
    sizeBytes: 6,
  };
  for (let i = 0; i < count; i++)
    s.run(
      "id" + i,
      "a",
      i % 2 ? "assistant" : "user",
      new Date(1750000000000 + i).toISOString(),
      0,
      JSON.stringify({
        text: i === 0 ? "First message · Reykjavík <script>alert(1)</script>" : "Message " + i,
        attachments: i === 0 ? [attachment] : [],
        context: "DO-NOT-EXPORT",
      }),
    );
  db.exec("COMMIT");
  db.close();
  writeFileSync(join(userdata, "attachments", "first.txt"), "sample");
  return { key, args, location: join(output, "demo") };
}
test("a fresh client can recover long history and files when the source is gone", async (t) => {
  const root = mkdtempSync(join(tmpdir(), "t3-drill-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const { key, args, location } = await fixture(root);
  const r = await backup(args);
  assert.equal(r.missing, 0);
  assert.equal(r.messages, 2050);
  assert.equal((await backup(args)).changed, false);
  const file = join(location, "Conversations.age");
  const original = readFileSync(file);
  const db = new DatabaseSync(join(args.userdata, "statev2.sqlite"));
  db.exec("UPDATE orchestration_v2_projection_threads SET title='Edited' WHERE thread_id='a'");
  db.close();
  assert.equal((await backup(args)).changed, true);
  assert.equal(readdirSync(join(location, "attachments")).length, 1);
  rmSync(args.userdata, { recursive: true });
  rmSync(args.state, { recursive: true });
  assert.deepEqual(original, readFileSync(join(location, "Previous.age")));
  const data = await openArchive(readFileSync(file), key);
  assert.equal(data.threads.length, 1);
  assert.equal(data.threads[0].title, "Edited");
  assert.equal(JSON.stringify(data).includes("DO-NOT-EXPORT"), false);
  assert.equal(original.includes("Travel plans"), false);
  const messages = data.threads[0].messages;
  assert.equal(messages.length, 2050);
  assert.equal(messages.at(-1).text, "Message 2049");
  assert.ok(messages[0].text.includes("Reykjavík"));
  const blob = readFileSync(
    join(location, "attachments", messages[0].attachments[0].blob + ".age"),
  );
  assert.equal(Buffer.from(await openBytes(blob, key)).toString(), "sample");
  await assert.rejects(openArchive(original, await generateIdentity()));
  original[original.length - 1] ^= 1;
  await assert.rejects(openArchive(original, key));
});

test("a local replica survives synced deletion and rejects an invalid attachment", async (t) => {
  const root = mkdtempSync(join(tmpdir(), "t3-replica-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const { key, args, location } = await fixture(root, 12);
  await backup(args);
  const mirror = join(root, "copy");
  const sync = () =>
    NodeChildProcess.spawnSync(process.execPath, [
      join(import.meta.dirname, "replica.mjs"),
      location,
      mirror,
    ]);
  assert.equal(sync().status, 0);
  const archive = join(mirror, "Conversations.age");
  const before = readFileSync(archive);
  const objects = join(location, "attachments");
  const [attachment] = readdirSync(objects);
  rmSync(join(objects, attachment));
  rmSync(join(location, "Conversations.age"));
  assert.equal(sync().status, 0);
  assert.deepEqual(readFileSync(archive), before);
  const blob = readFileSync(join(mirror, "attachments", attachment));
  assert.equal(Buffer.from(await openBytes(blob, key)).toString(), "sample");
  writeFileSync(join(objects, "0".repeat(64) + ".age"), "broken");
  assert.notEqual(sync().status, 0);
  assert.deepEqual(readdirSync(join(mirror, "attachments")), [attachment]);
  assert.equal((await openArchive(before, key)).threads[0].messages.length, 12);
});
