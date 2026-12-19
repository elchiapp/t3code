import { generateIdentity, identityToRecipient } from "age-encryption";
import * as NodeChildProcess from "node:child_process";
const { spawn } = NodeChildProcess;
import * as NodeFS from "node:fs";
const { existsSync, mkdirSync } = NodeFS;
import * as NodePath from "node:path";
const { dirname, resolve } = NodePath;
import * as NodeURL from "node:url";
const { fileURLToPath } = NodeURL;
const location = resolve(process.argv[2] || "recipient.pub");
if (existsSync(location)) throw Error("Public key already configured. Refusing to overwrite.");
mkdirSync(dirname(location), { recursive: true, mode: 0o700 });
const identity = await generateIdentity();
const recipient = await identityToRecipient(identity);
const ui = spawn(fileURLToPath(new URL("setup", import.meta.url)), [location], {
  stdio: ["pipe", "ignore", "ignore"],
});
ui.stdin.on("error", () => {});
ui.stdin.end(JSON.stringify([identity, recipient]));
ui.on("exit", () => {
  console.log(
    existsSync(location) ? "Public key saved." : "Setup closed without enabling backups.",
  );
});
