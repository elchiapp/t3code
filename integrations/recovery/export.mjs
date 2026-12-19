import * as NodeSqlite from "node:sqlite";
const { DatabaseSync } = NodeSqlite;
import * as NodeCrypto from "node:crypto";
const { createHash, randomUUID } = NodeCrypto;
import * as NodeFS from "node:fs";
const {
  closeSync,
  constants,
  existsSync,
  fstatSync,
  openSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  renameSync,
  statSync,
  unlinkSync,
  writeFileSync,
} = NodeFS;
import * as NodePath from "node:path";
const { join, resolve } = NodePath;
import { pack, seal } from "./archive.mjs";

const digest = (data) => createHash("sha256").update(data).digest("hex");
const atomic = (path, data) => {
  const tmp = path + "." + randomUUID() + ".partial";
  try {
    writeFileSync(tmp, data, { mode: 0o600, flag: "wx" });
    renameSync(tmp, path);
  } finally {
    if (existsSync(tmp)) unlinkSync(tmp);
  }
};
const read = (path, fallback) =>
  existsSync(path) ? JSON.parse(readFileSync(path, "utf8")) : fallback;

export function snapshot(userdata, source) {
  const db = new DatabaseSync(join(userdata, "statev2.sqlite"), { readOnly: true });
  try {
    db.exec("PRAGMA query_only=ON; PRAGMA busy_timeout=5000; BEGIN");
    const threads = new Map();
    for (const row of db
      .prepare(`
      SELECT t.thread_id AS id,t.title,t.created_at AS createdAt,t.updated_at AS updatedAt,
      t.archived_at AS archivedAt,t.project_id AS projectId,p.title AS project,
      json_extract(t.payload_json,'$.branch') AS branch,
      json_extract(t.payload_json,'$.lineage.parentThreadId') AS parentId
      FROM orchestration_v2_projection_threads t LEFT JOIN projection_projects p ON p.project_id=t.project_id
      WHERE t.deleted_at IS NULL ORDER BY t.updated_at DESC,t.thread_id`)
      .iterate()) {
      threads.set(row.id, { ...row, messages: [] });
    }
    for (const row of db
      .prepare(`
      SELECT m.message_id AS id,m.thread_id AS threadId,m.role,m.created_at AS createdAt,
        m.streaming,json_extract(m.payload_json,'$.text') AS text,
        json_extract(m.payload_json,'$.attachments') AS attachments
      FROM orchestration_v2_projection_messages m
      JOIN orchestration_v2_projection_threads t ON t.thread_id=m.thread_id AND t.deleted_at IS NULL
      ORDER BY m.created_at,m.rowid`)
      .iterate()) {
      if (typeof row.text !== "string" || !["user", "assistant"].includes(row.role))
        throw Error("Unexpected message format");
      const attachments = JSON.parse(row.attachments ?? "[]").map(
        ({ id, name, type, mimeType, sizeBytes }) => ({ id, name, type, mimeType, sizeBytes }),
      );
      threads
        .get(row.threadId)
        .messages.push({
          id: row.id,
          role: row.role,
          createdAt: row.createdAt,
          text: row.text,
          streaming: !!row.streaming,
          attachments,
        });
    }
    db.exec("COMMIT");
    return { format: "t3-recovery-v1", source, threads: [...threads.values()] };
  } finally {
    db.close();
  }
}

export async function backup({ userdata, state, output, name, recipient }) {
  if (!/^age1[a-z0-9]{58}$/.test(recipient) || !/^[-a-z0-9]{1,48}$/.test(name))
    throw Error("Invalid backup configuration");
  if (resolve(state) === resolve(output)) throw Error("Separate private state from the backup");
  mkdirSync(state, { recursive: true, mode: 0o700 });
  const cacheFile = join(state, "cache.json");
  const cache = read(cacheFile, { id: randomUUID(), assets: {} });
  const keyTag = digest(recipient).slice(0, 16);
  if (cache.keyTag !== keyTag) {
    cache.assets = {};
    delete cache.current;
    cache.keyTag = keyTag;
  }
  const dir = join(output, name);
  const objects = join(dir, "attachments");
  mkdirSync(objects, { recursive: true, mode: 0o700 });
  const archive = snapshot(userdata, { name, id: cache.id });
  if (!archive.threads.length) throw Error("No threads. Keeping previous archive.");
  const root = join(userdata, "attachments");
  const ids = new Map();
  if (existsSync(root))
    for (const file of readdirSync(root, { withFileTypes: true })) {
      if (!file.isFile() || !/^[-a-zA-Z0-9_]+\.[a-zA-Z0-9]{1,10}$/.test(file.name)) continue;
      ids.set(file.name.slice(0, file.name.lastIndexOf(".")), file.name);
    }
  let messages = 0,
    missing = 0,
    attachments = 0;
  const verified = new Map();
  for (const thread of archive.threads)
    for (const msg of thread.messages) {
      messages++;
      for (const a of msg.attachments) {
        const file = ids.get(a.id);
        if (!file) {
          missing++;
          continue;
        }
        const path = join(root, file);
        if (!verified.has(path)) {
          const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW);
          try {
            const stat = fstatSync(fd);
            if (!stat.isFile() || stat.size > 512 * 1024 * 1024)
              throw Error("Invalid attachment size or type");
            const tag = [file, stat.size, stat.mtimeMs, stat.ctimeMs].join(":");
            let item = cache.assets[tag];
            if (
              !item ||
              !/^\w{64}$/.test(item.hash) ||
              !existsSync(join(objects, item.hash + ".age")) ||
              statSync(join(objects, item.hash + ".age")).size !== item.bytes
            ) {
              const bytes = readFileSync(fd);
              if (bytes.length !== stat.size) throw Error("Attachment changed during backup");
              const encrypted = await seal(bytes, recipient);
              const hash = digest(encrypted);
              atomic(join(objects, hash + ".age"), encrypted);
              item = cache.assets[tag] = { hash, bytes: encrypted.length };
            }
            verified.set(path, item);
          } finally {
            closeSync(fd);
          }
        }
        a.blob = verified.get(path).hash;
        attachments++;
      }
    }
  const counts = { threads: archive.threads.length, messages, attachments, missing };
  const current = join(dir, "Conversations.age");
  const fingerprint = digest(JSON.stringify(archive));
  const changed =
    cache.current !== fingerprint ||
    !existsSync(current) ||
    statSync(current).size !== cache.length;
  if (changed) {
    const capturedAt = new Date().toISOString();
    const encrypted = await seal(pack({ ...archive, capturedAt, counts }), recipient);
    if (existsSync(current)) {
      const old = readFileSync(current);
      if (digest(old) === cache.cipherHash) atomic(join(dir, "Previous.age"), old);
    }
    atomic(current, encrypted);
    Object.assign(cache, {
      current: fingerprint,
      length: encrypted.length,
      cipherHash: digest(encrypted),
      capturedAt,
    });
    atomic(cacheFile, JSON.stringify(cache));
  }
  return { ...counts, changed, bytes: cache.length, capturedAt: cache.capturedAt };
}
