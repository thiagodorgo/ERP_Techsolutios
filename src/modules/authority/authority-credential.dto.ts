import type { AuthorityCredential } from "./authority-credential.types.js";
import type { AuthorityUnitYard } from "./authority-unit.repository.js";

// Ω5P PR-18a — DTO do PROVISIONAMENTO (console autenticado do ERP). O admin PRECISA ver o estado de lockout para
// gerir (por isso failedLoginCount/lockedUntil ENTRAM aqui — é o console, não a resposta pública do login). O que
// NUNCA sai: `passwordHash` (§2.8) e `tenantId` (resolvido pelo ator/claim; nunca ecoado). O ID é o da credencial
// (recurso do console autenticado), não um oráculo público.
// B-LEG-M09-02 (aditivo) — SUPERFÍCIE DO CONSOLE (T-016/S-03): + registration_number, functional_card,
// agent_name, authority_unit_id e o RÓTULO da unidade (authorityUnitName, resolvido pelo controller). A
// resposta do LOGIN do portal segue `{session, authorityName}` (authority-portal.dto.ts) SEM estes campos.

export type AuthorityCredentialDto = {
  readonly id: string;
  readonly authorityName: string;
  readonly username: string;
  readonly status: string;
  readonly failedLoginCount: number;
  readonly lockedUntil: string | null;
  readonly lastLoginAt: string | null;
  readonly registrationNumber: string | null;
  readonly functionalCard: string | null;
  readonly agentName: string | null;
  readonly authorityUnitId: string | null;
  readonly authorityUnitName: string | null;
  // J1154-G1 — pátio que atende os pedidos da unidade; null = sem unidade ou sem pátio. Só no console, nunca no portal.
  readonly authorityUnitYard: AuthorityUnitYard | null;
  // B-LEG-M10-01p — superfície do CONSOLE (gestão): o admin vê/liga/desliga a flag. NUNCA no login do portal.
  readonly canUploadPhotos: boolean;
  // B-CRED-AUTORIDADE-LINK — contato, situação do acesso e validade do link em aberto. NUNCA senha nem token.
  readonly agentPhone: string | null;
  readonly agentEmail: string | null;
  readonly accessStatus: string;
  readonly accessLinkExpiresAt: string | null;
  readonly createdAt: string;
  readonly updatedAt: string;
};

export function toAuthorityCredentialDto(
  credential: AuthorityCredential,
  unitName?: string | null,
  unitYard?: AuthorityUnitYard | null,
  accessLinkExpiresAt?: Date | null,
): AuthorityCredentialDto {
  return {
    id: credential.id,
    authorityName: credential.authorityName,
    username: credential.username,
    status: credential.status,
    failedLoginCount: credential.failedLoginCount,
    lockedUntil: credential.lockedUntil ? credential.lockedUntil.toISOString() : null,
    lastLoginAt: credential.lastLoginAt ? credential.lastLoginAt.toISOString() : null,
    registrationNumber: credential.registrationNumber,
    functionalCard: credential.functionalCard,
    agentName: credential.agentName,
    authorityUnitId: credential.authorityUnitId,
    authorityUnitName: credential.authorityUnitId ? unitName ?? null : null,
    authorityUnitYard: credential.authorityUnitId ? unitYard ?? null : null,
    canUploadPhotos: credential.canUploadPhotos,
    agentPhone: credential.agentPhone,
    agentEmail: credential.agentEmail,
    accessStatus: credential.accessStatus,
    accessLinkExpiresAt: accessLinkExpiresAt ? accessLinkExpiresAt.toISOString() : null,
    createdAt: credential.createdAt.toISOString(),
    updatedAt: credential.updatedAt.toISOString(),
  };
}

export function toAuthorityCredentialListDto(
  credentials: readonly AuthorityCredential[],
  unitNames?: ReadonlyMap<string, string>,
  unitYards?: ReadonlyMap<string, AuthorityUnitYard>,
  accessLinkExpiries?: ReadonlyMap<string, Date>,
): {
  readonly data: readonly AuthorityCredentialDto[];
} {
  return {
    data: credentials.map((credential) =>
      toAuthorityCredentialDto(
        credential,
        credential.authorityUnitId ? unitNames?.get(credential.authorityUnitId) ?? null : null,
        credential.authorityUnitId ? unitYards?.get(credential.authorityUnitId) ?? null : null,
        accessLinkExpiries?.get(credential.id) ?? null,
      ),
    ),
  };
}
