import { createHash, timingSafeEqual } from "node:crypto";

export const EXTERNAL_CREDENTIAL_HEADER = "x-consulta-externa-chave";

export type ExternalCredentialProof = {
  id: string;
  tenantId: string;
  secretHash: string;
  revokedAt: Date | null;
};

export type AuthenticatedExternalCredential = Pick<ExternalCredentialProof, "id" | "tenantId">;

export interface ExternalCredentialReader {
  findForAuthentication(tenantId: string, id: string): Promise<ExternalCredentialProof | null>;
}

type RequestProof = {
  headers: Record<string, string | string[] | undefined>;
  rawHeaders: readonly string[];
  originalUrl: string;
};

const KEY_PATTERN = /^([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\.([A-Za-z0-9_-]{43})$/i;
const DUMMY_HASH = createHash("sha256").update("external-status:missing-credential:v1").digest();

export function createExternalStatusAuthenticator(
  portalTenantId: string,
  reader: ExternalCredentialReader,
  compare: typeof timingSafeEqual = timingSafeEqual,
) {
  return async (request: RequestProof): Promise<AuthenticatedExternalCredential | null> => {
    if (!portalTenantId || /[?#]/.test(request.originalUrl) || request.headers.authorization !== undefined) {
      return null;
    }

    let occurrences = 0;
    for (let index = 0; index < request.rawHeaders.length; index += 2) {
      const name = request.rawHeaders[index]?.toLowerCase();
      if (name === "authorization") return null;
      if (name === EXTERNAL_CREDENTIAL_HEADER) occurrences++;
    }
    const header = request.headers[EXTERNAL_CREDENTIAL_HEADER];
    const match = occurrences === 1 && typeof header === "string" ? KEY_PATTERN.exec(header) : null;
    if (!match) return null;

    const [, id, secret] = match;
    const credential = await reader.findForAuthentication(portalTenantId, id.toLowerCase());
    const storedHash = credential && /^[a-f0-9]{64}$/.test(credential.secretHash)
      ? Buffer.from(credential.secretHash, "hex")
      : null;
    const digest = createHash("sha256").update(secret, "utf8").digest();
    const matches = compare(digest, storedHash ?? DUMMY_HASH);
    if (!credential || !storedHash || !matches || credential.tenantId !== portalTenantId || credential.revokedAt !== null) {
      return null;
    }
    return { id: credential.id, tenantId: credential.tenantId };
  };
}
