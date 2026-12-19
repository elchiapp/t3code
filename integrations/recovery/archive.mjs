import { Encrypter, Decrypter } from "age-encryption";
import { gzipSync, Gunzip, strToU8, strFromU8 } from "fflate";
export async function seal(bytes, recipient) {
  const enc = new Encrypter();
  enc.addRecipient(recipient);
  return enc.encrypt(bytes);
}
export async function openBytes(data, key) {
  const dec = new Decrypter();
  dec.addIdentity(key.trim());
  return dec.decrypt(data);
}
export function pack(value) {
  return gzipSync(strToU8(JSON.stringify(value)), { level: 5, mtime: 0 });
}
export function unpack(data) {
  const blocks = [];
  let size = 0;
  const gz = new Gunzip((block) => {
    size += block.length;
    if (size > 192 * 1024 * 1024) throw Error("Archive too large");
    blocks.push(block);
  });
  for (let i = 0; i < data.length; i += 8192)
    gz.push(data.subarray(i, i + 8192), i + 8192 >= data.length);
  const bytes = new Uint8Array(size);
  let offset = 0;
  for (const block of blocks) {
    bytes.set(block, offset);
    offset += block.length;
  }
  const value = JSON.parse(strFromU8(bytes));
  if (value?.format !== "t3-recovery-v1" || !Array.isArray(value.threads) || !value.source?.id)
    throw Error("Unsupported archive");
  return value;
}
export async function openArchive(data, key) {
  return unpack(await openBytes(data, key));
}
