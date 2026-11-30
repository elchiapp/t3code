import { readFileSync, realpathSync } from "node:fs";
import { dirname, join } from "node:path";

function allowsCodeSigning(certificate) {
  const usages = certificate.extensions.filter((item) => item.subs[0].toOID() === "2.5.29.37");
  if (usages.length === 0) return true;
  if (usages.length !== 1) return false;

  const octets = usages[0].subs.at(-1);
  const sequence = octets.subs[0];
  if (
    !octets.tag.isOctetString() ||
    octets.tag.constructed ||
    octets.subs.length !== 1 ||
    !sequence.tag.isUniversal() ||
    !sequence.tag.constructed ||
    sequence.tag.number !== 16
  ) {
    return false;
  }

  if (!sequence.subs.every((purpose) => purpose.tag.isOID() && !purpose.tag.constructed)) {
    return false;
  }
  return sequence.subs.some((purpose) => {
    const oid = purpose.toOID();
    return oid === "1.3.6.1.5.5.7.3.3" || oid === "2.5.29.37.0";
  });
}

// Backport tinfoilsh/tinfoil-js#292 to the pinned v1 verifier. Limit the check
// to Fulcio chains. Timestamp authorities and the VM hardware use other purposes.
export function patchFulcioCodeSigning(source) {
  const method = "async verifyCertificateChain(timestamp, leaf, certificateAuthorities) {";
  const roots = "const verifier = new CertificateChainVerifier({\n                    trustedCerts: ca.certChain,";
  if (source.split(method).length !== 2 || source.split(roots).length !== 2) {
    throw Error("The pinned Sigstore chain verifier changed. Review the Fulcio backport.");
  }
  return `${allowsCodeSigning.toString()}\n${source
    .replace(
      method,
      `${method}\n        if (!allowsCodeSigning(leaf)) throw Error('Fulcio leaf does not allow code signing');`,
    )
    .replace(
      roots,
      "const root = ca.certChain.at(-1);\n" +
        "                if (!root || !allowsCodeSigning(root)) continue;\n" +
        "                const verifier = new CertificateChainVerifier({\n" +
        "                    trustedCerts: ca.certChain.filter(allowsCodeSigning),",
    )}`;
}

export function fulcioCodeSigningBackport(sdkRequire) {
  const entry = realpathSync(sdkRequire.resolve("@freedomofpress/sigstore-browser"));
  const file = join(dirname(entry), "sigstore.js");
  const source = readFileSync(file, "utf8");
  const code = patchFulcioCodeSigning(source);
  let applied = false;
  return {
    name: "tinfoil-fulcio-code-signing",
    load(id) {
      if (id !== file) return;
      applied = true;
      return { code, moduleType: "js" };
    },
    buildEnd(error) {
      if (!error && !applied) throw Error("The Fulcio backport was not included in the verifier.");
    },
  };
}
