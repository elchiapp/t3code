// Read ciphertext only. Never propagate deletions from the shared folder.
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as NodeChildProcess from "node:child_process";
import * as NodeCrypto from "node:crypto";
import * as NodeTimersPromises from "node:timers/promises";

const [shared, local] = process.argv.slice(2);
process.umask(0o077);
const stat = (path) => NodeFS.lstatSync(path, { throwIfNoEntry: false });
const hash = (data) => NodeCrypto.createHash("sha256").update(data).digest("hex");

async function readCloudFile(path) {
  for (let attempt = 0; attempt < 30; attempt++) {
    let fd;
    try {
      fd = NodeFS.openSync(path, NodeFS.constants.O_RDONLY | NodeFS.constants.O_NOFOLLOW);
      const info = NodeFS.fstatSync(fd);
      if (!info.isFile() || info.size > 513 * 1024 * 1024) throw Error("Unexpected backup object");
      return { bytes: NodeFS.readFileSync(fd), modified: info.mtime };
    } catch (error) {
      if (error.code !== "EDEADLK" && error.code !== "EAGAIN") throw error;
    } finally {
      if (fd !== undefined) NodeFS.closeSync(fd);
    }
    if (attempt === 0) NodeChildProcess.execFileSync("/usr/bin/brctl", ["download", path]);
    await NodeTimersPromises.setTimeout(2000);
  }
  throw Error("iCloud file unavailable. The next sync will retry.");
}

async function copy(relative, expected) {
  const from = NodePath.join(shared, relative);
  const to = NodePath.join(local, relative);
  const source = stat(from);
  if (!source?.isFile()) return;
  const existing = stat(to);
  if (existing && !existing.isFile()) throw Error("Unexpected local backup path");
  if (existing?.size === source.size && (expected || existing.mtimeMs >= source.mtime.getTime()))
    return;
  const { bytes, modified } = await readCloudFile(from);
  if (
    expected
      ? hash(bytes) !== expected
      : !bytes.subarray(0, 21).equals(Buffer.from("age-encryption.org/v1"))
  ) {
    throw Error("Invalid backup object. Keeping the previous copy.");
  }
  const next = to + "." + NodeCrypto.randomUUID() + ".next";
  try {
    NodeFS.writeFileSync(next, bytes, { flag: "wx", mode: 0o600 });
    NodeFS.utimesSync(next, modified, modified);
    NodeFS.renameSync(next, to);
  } finally {
    NodeFS.rmSync(next, { force: true });
  }
}

if (!stat(shared)?.isDirectory() || !stat(NodePath.join(shared, "attachments"))?.isDirectory()) {
  throw Error("The shared archive is unavailable.");
}
NodeFS.mkdirSync(NodePath.join(local, "attachments"), { recursive: true, mode: 0o700 });
for (const file of NodeFS.readdirSync(NodePath.join(shared, "attachments"))) {
  if (!/^[a-f0-9]{64}\.age$/.test(file)) continue;
  await copy(NodePath.join("attachments", file), file.slice(0, 64));
}
for (const file of ["Previous.age", "Conversations.age"]) await copy(file);
