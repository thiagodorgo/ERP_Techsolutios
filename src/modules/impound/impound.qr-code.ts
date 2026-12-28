import { createHmac, timingSafeEqual } from "node:crypto";

// B-LEG-M01-07 — Etiqueta QR assinada e opaca. O código impresso na etiqueta NUNCA carrega placa, Renavam, nome,
// tenant_id, path, token nem dado pessoal: é só o processId (UUID aleatório, opaco) + um HMAC que prova emissão
// pelo servidor. Sem a assinatura, um código forjado é recusado na resolução (404). Subchave derivada do
// PORTAL_LOG_SECRET já existente (separação de domínio, mesmo padrão de portal-shared/portal-crypto.ts) — zero
// segredo novo no ambiente.
//
// Formato: `v1.<base64url(processId)>.<base64url(hmacSha256(subkey, "qr" + processId))>`.
// A resolução é autenticada (impound:read) e escopada ao tenant do ator: o processId de OUTRA organização vira
// 404 (nunca vaza existência cross-tenant). Público (sem token) não chega aqui — o middleware 401 antes do handler.

const QR_VERSION = "v1";
const TRANSPORT_QR_VERSION = "ta1";

function hmacHex(secret: string, message: string): string {
  return createHmac("sha256", secret).update(message, "utf8").digest("hex");
}

export function deriveImpoundQrKey(secret: string): string {
  return hmacHex(secret, "impoundQr-key-v1");
}

// B-LEG-M02-12b — a referência da versão é determinística e não revela o UUID.
// A assinatura autentica a referência sem exigir acesso ao documento para verificá-la.
function deriveTransportQrKey(secret: string): string {
  return hmacHex(secret, "impoundTransportAuthorization-key-v1");
}

function transportQrSignature(key: string, reference: string): Buffer {
  return createHmac("sha256", key).update(`${TRANSPORT_QR_VERSION}.${reference}`).digest();
}

export function signTransportAuthorizationQrCode(secret: string, versionedDocumentId: string): string {
  const key = deriveTransportQrKey(secret);
  const reference = createHmac("sha256", key).update(`version:${versionedDocumentId}`).digest("base64url");
  const signature = transportQrSignature(key, reference).toString("base64url");
  return `${TRANSPORT_QR_VERSION}.${reference}.${signature}`;
}

export function verifyTransportAuthorizationQrCode(secret: string, code: string): string | undefined {
  const parts = code.split(".");
  if (parts.length !== 3 || parts[0] !== TRANSPORT_QR_VERSION) return undefined;
  const [, reference, signature] = parts;
  if (!/^[A-Za-z0-9_-]{43}$/.test(reference) || !/^[A-Za-z0-9_-]{43}$/.test(signature)) return undefined;

  const key = deriveTransportQrKey(secret);
  const expected = transportQrSignature(key, reference);
  const provided = Buffer.from(signature, "base64url");
  if (provided.toString("base64url") !== signature) return undefined;
  return timingSafeEqual(expected, provided) ? reference : undefined;
}

export function signImpoundQrCode(qrKey: string, processId: string): string {
  const payload = Buffer.from(processId, "utf8").toString("base64url");
  const signature = createHmac("sha256", qrKey).update(`qr${processId}`, "utf8").digest().toString("base64url");
  return `${QR_VERSION}.${payload}.${signature}`;
}

export function verifyImpoundQrCode(qrKey: string, code: string): string | undefined {
  const parts = code.split(".");
  if (parts.length !== 3 || parts[0] !== QR_VERSION) return undefined;

  const [, payload, provided] = parts;
  let processId: string;
  try {
    processId = Buffer.from(payload, "base64url").toString("utf8");
  } catch {
    return undefined;
  }
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(processId)) return undefined;

  const expected = createHmac("sha256", qrKey).update(`qr${processId}`, "utf8").digest();
  let providedBytes: Buffer;
  try {
    providedBytes = Buffer.from(provided, "base64url");
  } catch {
    return undefined;
  }
  if (providedBytes.length !== expected.length) return undefined;
  return timingSafeEqual(expected, providedBytes) ? processId : undefined;
}
