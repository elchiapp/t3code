// oxlint-disable effecttsgo/node-builtin-import -- Desktop-only crypto and encrypted, owner-only device state.
import * as NodeChildProcess from "node:child_process";
import * as NodeFSP from "node:fs/promises";
import * as NodeCrypto from "node:crypto";
import * as NodePath from "node:path";
import { safeStorage } from "electron";
import type { DeviceKeys } from "@t3tools/client-runtime/attestation";
import { authenticateDevice } from "./deviceAuthentication.ts";

function macKey(helper: string, request: Readonly<Record<string, string>>) {
  return new Promise<string>((resolve, reject) => {
    const task = NodeChildProcess.execFile(
      helper,
      ["--paired-device"],
      { timeout: 120_000, maxBuffer: 2048, encoding: "utf8" },
      (err, output) => {
        if (err) reject(new Error("Device authentication did not confirm this request."));
        else resolve(output.trim());
      },
    );
    task.stdin?.on("error", reject);
    task.stdin?.end(JSON.stringify(request));
  });
}

export function desktopKeys(
  platform: "linux" | "darwin",
  resources: string,
  support: string,
  pro: boolean,
): DeviceKeys {
  const dir = NodePath.join(support, "DeviceApprovals");
  const helper = NodePath.join(resources, "attestation-auth", "t3-attestation-auth");
  const file = NodePath.join(dir, "contacts.json");
  const keyFile = NodePath.join(dir, "signing-key.oscrypt");
  const prefix = Buffer.from("MFkwEwYHKoZIzj0CAQYIKoZIzj0DAQcDQgA=", "base64");
  async function prepare() {
    await NodeFSP.mkdir(dir, { recursive: true, mode: 0o700 });
    const st = await NodeFSP.lstat(dir);
    if (!st.isDirectory() || (st.mode & 0o077) !== 0) throw new Error("Unprotected device folder.");
  }
  async function read(name: string) {
    try {
      const st = await NodeFSP.lstat(name);
      if (!st.isFile() || st.size > 32_768 || (st.mode & 0o077) !== 0)
        throw new Error("Invalid device storage.");
      return await NodeFSP.readFile(name);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
      throw error;
    }
  }
  async function linuxKey(create: boolean) {
    if (
      !safeStorage.isEncryptionAvailable() ||
      !["gnome_libsecret", "kwallet", "kwallet5", "kwallet6"].includes(
        safeStorage.getSelectedStorageBackend(),
      )
    )
      throw new Error("Unlock the Linux system keyring to pair devices.");
    await prepare();
    const saved = await read(keyFile);
    if (saved) return NodeCrypto.createPrivateKey(safeStorage.decryptString(saved));
    if (!create) throw new Error("The paired device key is missing.");
    const { privateKey } = NodeCrypto.generateKeyPairSync("ec", { namedCurve: "prime256v1" });
    const encrypted = safeStorage.encryptString(
      privateKey.export({ format: "pem", type: "pkcs8" }).toString(),
    );
    await NodeFSP.writeFile(keyFile, encrypted, { flag: "wx", mode: 0o600 });
    return privateKey;
  }
  const slotPath = (slot: string) => {
    if (!/^[a-z0-9-]+$/.test(slot)) throw new Error("Invalid device state slot.");
    return NodePath.join(dir, `sync-${slot}.json`);
  };
  let cached: string | undefined;
  return {
    label: platform === "linux" ? "Linux" : pro ? "MacBook Pro" : "MacBook Air",
    hash: async (text) => NodeCrypto.createHash("sha256").update(text).digest("hex"),
    random: () => NodeCrypto.randomUUID(),
    load: async () => (await read(file))?.toString("utf8") ?? null,
    save: async (data) => {
      await prepare();
      const temp = file + "." + NodeCrypto.randomUUID();
      await NodeFSP.writeFile(temp, data, { flag: "wx", mode: 0o600 });
      await NodeFSP.rename(temp, file);
    },
    loadState: async (slot) => (await read(slotPath(slot)))?.toString("utf8") ?? null,
    saveState: async (slot, data) => {
      const target = slotPath(slot);
      if (data === null) {
        try {
          await NodeFSP.unlink(target);
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
        }
        return;
      }
      await prepare();
      const temp = target + "." + NodeCrypto.randomUUID();
      await NodeFSP.writeFile(temp, data, { flag: "wx", mode: 0o600 });
      await NodeFSP.rename(temp, target);
    },
    publicKey: async (create) => {
      if (!cached)
        cached =
          platform === "darwin"
            ? await macKey(helper, { action: create ? "create" : "public" })
            : NodeCrypto.createPublicKey(await linuxKey(create))
                .export({ format: "der", type: "spki" })
                .subarray(-65)
                .toString("base64");
      return cached;
    },
    sign: async (body, reason) => {
      if (platform === "darwin") return macKey(helper, { action: "sign", body, reason });
      if (
        !(await authenticateDevice(reason, {
          platform,
          helperPath: helper,
          windowHandle: new Uint8Array(),
        }))
      )
        throw new Error("Device authentication cancelled.");
      return NodeCrypto.sign("sha256", Buffer.from(body), await linuxKey(false)).toString("base64");
    },
    verify: async (peer, text, sig) => {
      try {
        const key = NodeCrypto.createPublicKey({
          type: "spki",
          format: "der",
          key: Buffer.concat([prefix, Buffer.from(peer, "base64")]),
        });
        return NodeCrypto.verify("sha256", Buffer.from(text), key, Buffer.from(sig, "base64"));
      } catch {
        return false;
      }
    },
  };
}
