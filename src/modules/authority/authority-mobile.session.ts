import { createHash } from "node:crypto";

import { EncryptJWT, jwtDecrypt } from "jose";

// B-APP-AUTORIDADE-a — SESSÃO do PWA mobile da AUTORIDADE. MESMO mecanismo JWE (dir + A256GCM) do owner/authority
// portal, mas com AUDIENCE PRÓPRIA (erp-authority-mobile) e SECRET PRÓPRIO (PORTAL_AUTHORITY_MOBILE_SESSION_SECRET,
// injetado pelo chamador). Isolamento por CONTRATO: só a audience mobile verifica; token owner/authority-portal/ERP
// falha e vice-versa. TTL 30 dias (sessão de dispositivo do agente) — D-APP-AUTH.
export const AUTHORITY_MOBILE_AUDIENCE = "erp-authority-mobile";
export const AUTHORITY_MOBILE_SESSION_TTL_SECONDS = 30 * 24 * 60 * 60; // 30 dias

const PORTAL_ISSUER = "erp-portal";

export type AuthorityMobileSessionClaims = {
  readonly jti: string;
  readonly tenantId: string;
  readonly credentialId: string;
};

export type VerifiedAuthorityMobileSession = {
  readonly aud: string;
  readonly principalKind: "authority";
  readonly tenantId: string;
  readonly credentialId: string;
  readonly jti: string;
};

// Chave A256GCM (32 bytes) derivada do segredo por SHA-256 — aceita segredo de qualquer comprimento.
function deriveKey(secret: string): Uint8Array {
  return createHash("sha256").update(secret, "utf8").digest();
}

export async function signAuthorityMobileSession(
  claims: AuthorityMobileSessionClaims,
  options: { secret: string; ttlSeconds?: number },
): Promise<string> {
  const issuedAt = Math.floor(Date.now() / 1000);
  const ttl = options.ttlSeconds ?? AUTHORITY_MOBILE_SESSION_TTL_SECONDS;
  return new EncryptJWT({
    principal_kind: "authority",
    tenant_id: claims.tenantId,
    credential_id: claims.credentialId,
    jti: claims.jti,
  })
    .setProtectedHeader({ alg: "dir", enc: "A256GCM" })
    .setIssuedAt(issuedAt)
    .setExpirationTime(issuedAt + ttl)
    .setIssuer(PORTAL_ISSUER)
    .setAudience(AUTHORITY_MOBILE_AUDIENCE)
    .encrypt(deriveKey(options.secret));
}

export async function verifyAuthorityMobileSession(
  token: string,
  options: { secret: string },
): Promise<VerifiedAuthorityMobileSession> {
  const { payload } = await jwtDecrypt(token, deriveKey(options.secret), {
    issuer: PORTAL_ISSUER,
    audience: AUTHORITY_MOBILE_AUDIENCE,
  });
  if (payload.principal_kind !== "authority") {
    throw new Error("Invalid authority mobile session payload.");
  }
  if (typeof payload.tenant_id !== "string") {
    throw new Error("Invalid authority mobile session payload.");
  }
  if (typeof payload.credential_id !== "string") {
    throw new Error("Invalid authority mobile session payload.");
  }
  if (typeof payload.jti !== "string") {
    throw new Error("Invalid authority mobile session payload.");
  }
  return {
    aud: AUTHORITY_MOBILE_AUDIENCE,
    principalKind: "authority",
    tenantId: payload.tenant_id,
    credentialId: payload.credential_id,
    jti: payload.jti,
  };
}

// Uma sessão mobile está VIVA se e somente se ainda não foi revogada (revokedAt === null). A revogação é o único
// grampo de invalidação: logout / suspensão da credencial carimbam revoked_at e o token morre no servidor.
export function isSessionLive(session: { revokedAt: Date | null }): boolean {
  return session.revokedAt === null;
}