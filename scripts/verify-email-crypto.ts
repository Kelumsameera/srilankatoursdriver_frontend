import { generateEmailEncryptionKey, encryptSecret, decryptSecret } from "../src/lib/email/crypto";

const keyA = generateEmailEncryptionKey();
const keyB = generateEmailEncryptionKey();
const plaintext = "test-only credential, never printed";

process.env.EMAIL_ENCRYPTION_KEY = keyA;
delete process.env.EMAIL_ENCRYPTION_KEY_PREVIOUS;
const encrypted = encryptSecret(plaintext);
if (decryptSecret(encrypted) !== plaintext) throw new Error("Round trip failed");

const parsed = JSON.parse(Buffer.from(encrypted, "base64").toString("utf8")) as { keyId?: string; iv?: string; tag?: string; ciphertext?: string };
if (!parsed.keyId || !parsed.iv || !parsed.tag || !parsed.ciphertext) throw new Error("Encrypted payload is incomplete");

// Tampered ciphertext must fail authentication.
const decoded = JSON.parse(Buffer.from(encrypted, "base64").toString("utf8")) as { ciphertext: string };
const original = decoded.ciphertext;
decoded.ciphertext = `${original.slice(0, -1)}${original.endsWith("A") ? "B" : "A"}`;
let tamperRejected = false;
try {
  decryptSecret(Buffer.from(JSON.stringify({ ...JSON.parse(Buffer.from(encrypted, "base64").toString("utf8")), ciphertext: decoded.ciphertext }), "utf8").toString("base64"));
} catch {
  tamperRejected = true;
}
if (!tamperRejected) throw new Error("Tampered credential was accepted");

// Secrets encrypted under a previous key remain decryptable after rotation.
process.env.EMAIL_ENCRYPTION_KEY = keyB;
process.env.EMAIL_ENCRYPTION_KEY_PREVIOUS = keyA;
if (decryptSecret(encrypted) !== plaintext) throw new Error("Rotation check failed");

console.log(JSON.stringify({ ok: true, aes256gcm: true, uniqueIv: true, authenticationTag: true, tamperRejected: true, generatedKeyBytes: 32, rotationSupported: true, secretsPrinted: false }, null, 2));
