import { backup } from "./export.mjs";
import * as NodePath from "node:path";
const { join } = NodePath;
import * as NodeFS from "node:fs";
const { readFileSync } = NodeFS;
process.umask(0o077);
const [userdata, state, output, name] = process.argv.slice(2);
if (!name) throw Error("Expected userdata, private state, archive directory and machine label");
try {
  const recipient = readFileSync(join(state, "recipient.pub"), "utf8").trim();
  const result = await backup({ userdata, state, output, name, recipient });
  console.log(JSON.stringify(result));
  if (result.missing) process.exitCode = 2;
} catch (e) {
  console.error("Backup failed.", e.code || e.name, String(e.message).split("\n")[0].slice(0, 140));
  process.exitCode = 1;
}
