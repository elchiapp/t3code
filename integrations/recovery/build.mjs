import { build } from "esbuild";
import * as NodeFS from "node:fs";
const { readFileSync, writeFileSync, mkdirSync, existsSync } = NodeFS;
import * as NodeURL from "node:url";
const { fileURLToPath } = NodeURL;
process.chdir(fileURLToPath(new URL(".", import.meta.url)));
mkdirSync("dist", { recursive: true });
for (const [entry, out] of [
  ["cli", "backup"],
  ["generate", "setup"],
]) {
  await build({
    absWorkingDir: process.cwd(),
    entryPoints: [entry + ".mjs"],
    bundle: true,
    platform: "node",
    format: "esm",
    outfile: "dist/" + out + ".mjs",
  });
}
const template = readFileSync("reader.html", "utf8");
const notices = [
  "age-encryption",
  "@noble/hashes",
  "@noble/ciphers",
  "@noble/curves",
  "@noble/post-quantum",
  "@scure/base",
  "fflate",
]
  .map((pkg) => {
    const dir = "node_modules/" + pkg;
    const name = ["LICENSE", "LICENSE.md", "LICENSE.txt"].find((f) => existsSync(dir + "/" + f));
    if (!name) throw Error("Missing notice for " + pkg);
    return pkg + "\n" + readFileSync(dir + "/" + name, "utf8");
  })
  .join("\n\n");
for (const embedded of [false, true]) {
  const output = await build({
    absWorkingDir: process.cwd(),
    entryPoints: ["reader.mjs"],
    bundle: true,
    format: "iife",
    platform: "browser",
    target: "es2022",
    minify: true,
    write: false,
    define: { __T3_EMBEDDED__: String(embedded) },
  });
  const html =
    template.replace("/*APP*/", () =>
      output.outputFiles[0].text.replaceAll("</script", "<\\/script"),
    ) +
    "\n<!-- " +
    notices.replaceAll("--", "- -") +
    " -->";
  const filename = embedded ? "dist/embedded.html" : "dist/Open T3 Backup.html";
  writeFileSync(filename, html);
  const shared = "../../packages/client-runtime/src/state";
  if (embedded && existsSync(shared)) {
    writeFileSync(
      shared + "/recoveryReader.generated.ts",
      "// Generated with node integrations/recovery/build.mjs. Bundled for offline web and native use.\nexport const recoveryHtml: string = " +
        JSON.stringify(html) +
        ";\n",
    );
  }
}
