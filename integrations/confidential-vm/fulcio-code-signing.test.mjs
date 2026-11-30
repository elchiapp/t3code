import assert from "node:assert/strict";
import test from "node:test";
import { runInNewContext } from "node:vm";
import { patchFulcioCodeSigning } from "./fulcio-code-signing.mjs";

const implementation = `
class Verifier {
    async verifyCertificateChain(timestamp, leaf, certificateAuthorities) {
        for (const ca of certificateAuthorities) {
            try {
                const verifier = new CertificateChainVerifier({
                    trustedCerts: ca.certChain,
                });
                return await verifier.verify();
            } catch {}
        }
        throw new Error('No trusted signing chain');
    }
}
new Verifier();`;

function certificate(...purposes) {
  const identifier = { toOID: () => "2.5.29.37" };
  const sequence = {
    tag: { isUniversal: () => true, constructed: true, number: 16 },
    subs: purposes.map((purpose) => ({ tag: { isOID: () => true }, toOID: () => purpose })),
  };
  const value = { tag: { isOctetString: () => true }, subs: [sequence] };
  return { extensions: [{ subs: [identifier, value] }] };
}

const signing = certificate("1.3.6.1.5.5.7.3.3");
const tls = certificate("1.3.6.1.5.5.7.3.1");
const noRestriction = { extensions: [] };
const verifier = runInNewContext(patchFulcioCodeSigning(implementation), {
  CertificateChainVerifier: class {
    constructor({ trustedCerts }) {
      this.chain = trustedCerts;
    }
    verify() {
      return this.chain;
    }
  },
});

test("requires the signing purpose on the leaf and each trusted issuing certificate", async () => {
  const authorities = [{ certChain: [tls, signing, noRestriction] }];
  assert.deepEqual(Array.from(await verifier.verifyCertificateChain(0, signing, authorities)), [
    signing,
    noRestriction,
  ]);
  await assert.rejects(verifier.verifyCertificateChain(0, tls, authorities), /Fulcio leaf/);
  await assert.rejects(verifier.verifyCertificateChain(0, certificate(), authorities), /Fulcio leaf/);
  await assert.rejects(
    verifier.verifyCertificateChain(0, signing, [{ certChain: [signing, tls] }]),
    /No trusted signing chain/,
  );
});
