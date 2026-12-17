import ssh2 from "ssh2";
import { validatePublicKey } from "./ssh-keys.server";

export function publicKeyLine(raw: string) {
  if (validatePublicKey(raw)) throw new Error("Choose a valid SSH public key.");
  const [algorithm, key] = raw.trim().split(/\s+/);
  const line = algorithm + " " + key;
  // ssh2 does not decode OpenSSH security-key public keys. Keep these usable
  // with the guest OpenSSH server and validate their wire-format type.
  if (algorithm.startsWith("sk-")) {
    const bytes = Buffer.from(key, "base64");
    if (
      bytes.length <= 4 + algorithm.length + 32 ||
      bytes.readUInt32BE(0) !== algorithm.length ||
      bytes.subarray(4, 4 + algorithm.length).toString() !== algorithm
    )
      throw new Error("Invalid SSH security key.");
    return line;
  }
  const parsed = ssh2.utils.parseKey(line);
  if (
    parsed instanceof Error ||
    Array.isArray(parsed) ||
    parsed.isPrivateKey() ||
    parsed.type !== algorithm
  )
    throw new Error("Invalid SSH public key.");
  return line;
}
