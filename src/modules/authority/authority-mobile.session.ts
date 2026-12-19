import { decryptPortalSessionToken, encryptPortalSessionToken } from "../portal-shared/portal-session.js";

// B-APP-AUTORIDADE-a — SESSÃO do PWA mobile da AUTORIDADE. MESMO mecanismo JWE (dir + A256GCM) do owner/authority
// portal, mas com AUDIENCE PRÓPRIA (erp-authority-mobile) e SECRET PRÓPRIO (PORTAL_AUTHORITY_MOBILE_SESSION_SECRET,
// injetado pelo chamador). Isolamento por CONTRATO: só a audience mobile verifica; token owner/authority-portal/ERP
// falha e vice-versa. TTL 30 dias (sessão de dispositivo do agente) — D-APP-AUTH.
export const AUTHORITY_MOBILE_AUDIENCE = "erp-authority-mobile";
export const AUTHORITY_MOBILE_SESSION_TTL_SECONDS = 30 * 24 * 60 * 60; // 30 dias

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

export async function signAuthorityMobileSession(
  claims: AuthorityMobileSessionClaims,
  options: { secret: string; ttlSeconds?: number },
): Promise<string> {
  return encryptPortalSessionToken(
    {
      principal_kind: "authority",
      tenant_id: claims.tenantId,
      credential_id: claims.credentialId,
      jti: claims.jti,
    },
    {
      secret: options.secret,
      audience: AUTHORITY_MOBILE_AUDIENCE,
      ttlSeconds: options.ttlSeconds ?? AUTHORITY_MOBILE_SESSION_TTL_SECONDS,
    },
  );
}

export async function verifyAuthorityMobileSession(
  token: string,
  options: { secret: string },
): Promise<VerifiedAuthorityMobileSession> {
  const payload = await decryptPortalSessionToken(token, { secret: options.secret, audience: AUTHORITY_MOBILE_AUDIENCE });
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