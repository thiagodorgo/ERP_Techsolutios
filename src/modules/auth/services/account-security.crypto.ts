import {
  createCipheriv,
  createDecipheriv,
  createHash,
  createHmac,
  hkdfSync,
  randomBytes,
  timingSafeEqual,
} from "node:crypto";

const BASE32_ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
const TOTP_PERIOD_SECONDS = 30;
const TOTP_DIGITS = 6;

export type EncryptedSecret = {
  readonly encrypted: string;
  readonly iv: string;
  readonly authTag: string;
};

export function createOpaqueToken(bytes = 32): string {
  return randomBytes(bytes).toString("base64url");
}

// `issuedAt` (epoch ms) vai selado no link de recuperação: serve para recusar, antes do cálculo da senha, o link vencido
// ou emitido antes da última troca de senha.
export function sealActionToken(tenantId: string, email: string, rootSecret: string, issuedAt?: number): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", deriveActionTokenKey(rootSecret), iv);
  const payload = JSON.stringify({ tenantId, email: email.trim().toLowerCase(), nonce: createOpaqueToken(24), issuedAt });
  const encrypted = Buffer.concat([cipher.update(payload, "utf8"), cipher.final()]);
  return [iv, cipher.getAuthTag(), encrypted].map((part) => part.toString("base64url")).join(".");
}

export function sealLoginChallenge(tenantId: string, rootSecret: string): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", deriveLoginChallengeKey(rootSecret), iv);
  const payload = JSON.stringify({ tenantId, nonce: createOpaqueToken(24) });
  const encrypted = Buffer.concat([cipher.update(payload, "utf8"), cipher.final()]);
  return [iv, cipher.getAuthTag(), encrypted].map((part) => part.toString("base64url")).join(".");
}

export function openLoginChallenge(token: string, rootSecret: string): { readonly tenantId: string } | null {
  try {
    const [iv, authTag, encrypted, extra] = token.split(".");
    if (!iv || !authTag || !encrypted || extra) return null;
    const decipher = createDecipheriv(
      "aes-256-gcm",
      deriveLoginChallengeKey(rootSecret),
      Buffer.from(iv, "base64url"),
    );
    decipher.setAuthTag(Buffer.from(authTag, "base64url"));
    const parsed: unknown = JSON.parse(Buffer.concat([
      decipher.update(Buffer.from(encrypted, "base64url")),
      decipher.final(),
    ]).toString("utf8"));
    const tenantId = parsed && typeof parsed === "object" && "tenantId" in parsed
      ? (parsed as { tenantId?: unknown }).tenantId
      : undefined;
    return typeof tenantId === "string" && /^[0-9a-f-]{36}$/i.test(tenantId) ? { tenantId } : null;
  } catch {
    return null;
  }
}

export function openActionToken(
  token: string,
  rootSecret: string,
): { readonly tenantId: string; readonly email: string; readonly issuedAt?: number } | null {
  try {
    const [iv, authTag, encrypted, extra] = token.split(".");
    if (!iv || !authTag || !encrypted || extra) return null;
    const decipher = createDecipheriv(
      "aes-256-gcm",
      deriveActionTokenKey(rootSecret),
      Buffer.from(iv, "base64url"),
    );
    decipher.setAuthTag(Buffer.from(authTag, "base64url"));
    const parsed: unknown = JSON.parse(Buffer.concat([
      decipher.update(Buffer.from(encrypted, "base64url")),
      decipher.final(),
    ]).toString("utf8"));
    if (!parsed || typeof parsed !== "object" || !("tenantId" in parsed) || !("email" in parsed)) return null;
    const tenantId = (parsed as { tenantId?: unknown }).tenantId;
    const email = (parsed as { email?: unknown }).email;
    const issuedAt = (parsed as { issuedAt?: unknown }).issuedAt;
    return typeof tenantId === "string" && /^[0-9a-f-]{36}$/i.test(tenantId) && typeof email === "string"
      ? { tenantId, email, ...(typeof issuedAt === "number" ? { issuedAt } : {}) }
      : null;
  } catch {
    return null;
  }
}

export function hashOpaqueValue(value: string): string {
  return createHash("sha256").update(value, "utf8").digest("hex");
}

export function createTotpSecret(bytes = 20): string {
  return encodeBase32(randomBytes(bytes));
}

export function encryptTotpSecret(secret: string, rootSecret: string): EncryptedSecret {
  const key = deriveEncryptionKey(rootSecret);
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  const encrypted = Buffer.concat([cipher.update(secret, "utf8"), cipher.final()]);
  return {
    encrypted: encrypted.toString("base64url"),
    iv: iv.toString("base64url"),
    authTag: cipher.getAuthTag().toString("base64url"),
  };
}

export function decryptTotpSecret(value: EncryptedSecret, rootSecret: string): string {
  const decipher = createDecipheriv(
    "aes-256-gcm",
    deriveEncryptionKey(rootSecret),
    Buffer.from(value.iv, "base64url"),
  );
  decipher.setAuthTag(Buffer.from(value.authTag, "base64url"));
  return Buffer.concat([
    decipher.update(Buffer.from(value.encrypted, "base64url")),
    decipher.final(),
  ]).toString("utf8");
}

export function generateTotp(secret: string, at: Date = new Date()): { readonly code: string; readonly step: bigint } {
  const step = BigInt(Math.floor(at.getTime() / 1000 / TOTP_PERIOD_SECONDS));
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(step);
  const digest = createHmac("sha1", decodeBase32(secret)).update(counter).digest();
  const offset = digest[digest.length - 1]! & 0x0f;
  const binary =
    ((digest[offset]! & 0x7f) << 24) |
    ((digest[offset + 1]! & 0xff) << 16) |
    ((digest[offset + 2]! & 0xff) << 8) |
    (digest[offset + 3]! & 0xff);
  return { code: String(binary % 10 ** TOTP_DIGITS).padStart(TOTP_DIGITS, "0"), step };
}

export function verifyTotp(
  secret: string,
  candidate: string,
  at: Date = new Date(),
  window = 1,
): { readonly valid: boolean; readonly step?: bigint } {
  if (!/^\d{6}$/.test(candidate)) return { valid: false };
  const candidateBytes = Buffer.from(candidate, "utf8");
  for (let offset = -window; offset <= window; offset += 1) {
    const shifted = new Date(at.getTime() + offset * TOTP_PERIOD_SECONDS * 1000);
    const generated = generateTotp(secret, shifted);
    const expectedBytes = Buffer.from(generated.code, "utf8");
    if (candidateBytes.length === expectedBytes.length && timingSafeEqual(candidateBytes, expectedBytes)) {
      return { valid: true, step: generated.step };
    }
  }
  return { valid: false };
}

export function formatRecoveryCode(value: string): string {
  return value.trim().replace(/[^a-zA-Z0-9]/g, "").toUpperCase();
}

export function createRecoveryCode(): string {
  const raw = randomBytes(10).toString("hex").toUpperCase();
  return `${raw.slice(0, 5)}-${raw.slice(5, 10)}-${raw.slice(10, 15)}-${raw.slice(15, 20)}`;
}

function deriveEncryptionKey(rootSecret: string): Buffer {
  if (rootSecret.length < 32) throw new Error("The account-security root secret must contain at least 32 characters.");
  return Buffer.from(hkdfSync("sha256", rootSecret, "erp-account-security", "mfa-secret-v1", 32));
}

function deriveActionTokenKey(rootSecret: string): Buffer {
  if (rootSecret.length < 32) throw new Error("The account-security root secret must contain at least 32 characters.");
  return Buffer.from(hkdfSync("sha256", rootSecret, "erp-account-security", "action-token-v1", 32));
}

function deriveLoginChallengeKey(rootSecret: string): Buffer {
  if (rootSecret.length < 32) throw new Error("The account-security root secret must contain at least 32 characters.");
  return Buffer.from(hkdfSync("sha256", rootSecret, "erp-account-security", "login-challenge-v1", 32));
}

function encodeBase32(input: Buffer): string {
  let bits = "";
  for (const byte of input) bits += byte.toString(2).padStart(8, "0");
  let output = "";
  for (let index = 0; index < bits.length; index += 5) {
    output += BASE32_ALPHABET[Number.parseInt(bits.slice(index, index + 5).padEnd(5, "0"), 2)];
  }
  return output;
}

function decodeBase32(input: string): Buffer {
  const normalized = input.trim().replace(/=+$/g, "").toUpperCase();
  let bits = "";
  for (const character of normalized) {
    const index = BASE32_ALPHABET.indexOf(character);
    if (index < 0) throw new Error("Invalid base32 TOTP secret.");
    bits += index.toString(2).padStart(5, "0");
  }
  const bytes: number[] = [];
  for (let index = 0; index + 8 <= bits.length; index += 8) {
    bytes.push(Number.parseInt(bits.slice(index, index + 8), 2));
  }
  return Buffer.from(bytes);
}
