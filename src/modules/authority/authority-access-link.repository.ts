import { randomUUID } from "node:crypto";

import type { PrismaClient } from "@prisma/client";

import { withTenantRls } from "../../database/rls.js";
import {
  authorityCredentialFromPrisma,
  type AuthorityCredentialPrismaRow,
  type InMemoryAuthorityCredentialRepository,
} from "./authority-credential.repository.js";
import type { AuthorityCredential } from "./authority-credential.types.js";

// B-CRED-AUTORIDADE-LINK — links de criar senha. Só o hash do token chega aqui; o token vive na memória de quem envia.
// Toda escrita prende a credencial ANTES do link: é a mesma ordem da revogação, e por isso as duas não se travam.

export type IssueAccessLinkInput = {
  readonly tenantId: string;
  readonly credentialId: string;
  readonly tokenHash: string;
  readonly expiresAt: Date;
  readonly createdBy: string;
};

export type RedeemAccessLinkInput = {
  readonly tenantId: string;
  readonly tokenHash: string;
  readonly passwordHash: string;
  // Recusa a senha igual ao usuário. Só quem tem um link VÁLIDO chega a esta resposta, e o link não é gasto.
  readonly isForbiddenFor: (username: string) => boolean;
};

export type RedeemAccessLinkResult =
  | { readonly kind: "redeemed"; readonly username: string }
  | { readonly kind: "forbidden_password" }
  | { readonly kind: "invalid" };

export interface AuthorityAccessLinkRepository {
  // Revoga os links em aberto e grava o novo. undefined = a credencial não existe ou não está ACTIVE.
  issue(input: IssueAccessLinkInput): Promise<{ readonly linkId: string } | undefined>;
  // O e-mail saiu: carimba o link e tira a credencial de AWAITING_SEND. Quem já tem senha continua PASSWORD_SET.
  markSent(tenantId: string, credentialId: string, linkId: string): Promise<AuthorityCredential | undefined>;
  revoke(tenantId: string, linkId: string): Promise<void>;
  redeem(input: RedeemAccessLinkInput): Promise<RedeemAccessLinkResult>;
  isLive(tenantId: string, tokenHash: string): Promise<boolean>;
  // Validade do link enviado e ainda em aberto, por credencial.
  openExpiries(tenantId: string, credentialIds: readonly string[]): Promise<ReadonlyMap<string, Date>>;
}

export class InMemoryAuthorityAccessLinkRepository implements AuthorityAccessLinkRepository {
  constructor(
    private readonly credentials: InMemoryAuthorityCredentialRepository,
    private readonly now: () => number = () => Date.now(),
  ) {}

  async isLive(tenantId: string, tokenHash: string): Promise<boolean> {
    const link = this.credentials.accessLinks.find((row) => row.tenantId === tenantId && row.tokenHash === tokenHash);
    if (!link) return false;
    const credential = await this.credentials.findById(tenantId, link.credentialId);
    return !link.usedAt && !link.revokedAt && link.expiresAt.getTime() > this.now() && credential?.status === "ACTIVE";
  }

  async issue(input: IssueAccessLinkInput): Promise<{ readonly linkId: string } | undefined> {
    const credential = await this.credentials.findById(input.tenantId, input.credentialId);
    if (credential?.status !== "ACTIVE") return undefined;
    this.credentials.revokeOpenLinks(input.tenantId, input.credentialId);
    const linkId = randomUUID();
    this.credentials.accessLinks.push({
      id: linkId,
      tenantId: input.tenantId,
      credentialId: input.credentialId,
      tokenHash: input.tokenHash,
      expiresAt: input.expiresAt,
      sentAt: null,
      usedAt: null,
      revokedAt: null,
    });
    return { linkId };
  }

  async markSent(tenantId: string, credentialId: string, linkId: string): Promise<AuthorityCredential | undefined> {
    const link = this.credentials.accessLinks.find((row) => row.tenantId === tenantId && row.id === linkId);
    const credential = await this.credentials.findById(tenantId, credentialId);
    if (!link || !credential) return undefined;
    link.sentAt = new Date(this.now());
    return this.credentials.applyAccess(tenantId, credentialId, credential.accessStatus === "AWAITING_SEND" ? "LINK_SENT" : credential.accessStatus);
  }

  async revoke(tenantId: string, linkId: string): Promise<void> {
    const link = this.credentials.accessLinks.find((row) => row.tenantId === tenantId && row.id === linkId);
    if (link && !link.usedAt) link.revokedAt ??= new Date(this.now());
  }

  async redeem(input: RedeemAccessLinkInput): Promise<RedeemAccessLinkResult> {
    const link = this.credentials.accessLinks.find((row) => row.tenantId === input.tenantId && row.tokenHash === input.tokenHash);
    if (!link) return { kind: "invalid" };
    const credential = await this.credentials.findById(input.tenantId, link.credentialId);
    // Daqui até a escrita não há espera: dois resgates do mesmo link não passam juntos.
    if (link.usedAt || link.revokedAt || link.expiresAt.getTime() <= this.now()) return { kind: "invalid" };
    if (credential?.status !== "ACTIVE") return { kind: "invalid" };
    if (input.isForbiddenFor(credential.username)) return { kind: "forbidden_password" };
    link.usedAt = new Date(this.now());
    this.credentials.applyAccess(input.tenantId, credential.id, "PASSWORD_SET", input.passwordHash);
    this.credentials.revokeOpenLinks(input.tenantId, credential.id);
    return { kind: "redeemed", username: credential.username };
  }

  async openExpiries(tenantId: string, credentialIds: readonly string[]): Promise<ReadonlyMap<string, Date>> {
    const open = this.credentials.accessLinks.filter(
      (row) =>
        row.tenantId === tenantId && credentialIds.includes(row.credentialId) && row.sentAt && !row.usedAt && !row.revokedAt && row.expiresAt.getTime() > this.now(),
    );
    return new Map(open.map((row) => [row.credentialId, row.expiresAt]));
  }
}

class ForbiddenPasswordRollback extends Error {}

export class PrismaAuthorityAccessLinkRepository implements AuthorityAccessLinkRepository {
  constructor(private readonly prismaClient: PrismaClient) {}

  async isLive(tenantId: string, tokenHash: string): Promise<boolean> {
    return withTenantRls(this.prismaClient, tenantId, async (tx) => {
      const rows = await tx.$queryRaw<Array<{ id: string }>>`
        SELECT l.id FROM authority_credential_access_links l
        JOIN authority_credentials c ON c.tenant_id = l.tenant_id AND c.id = l.credential_id
        WHERE l.tenant_id = ${tenantId}::uuid AND l.token_hash = ${tokenHash}
          AND l.used_at IS NULL AND l.revoked_at IS NULL AND l.expires_at > now()
          AND c.status = 'ACTIVE'
        LIMIT 1
      `;
      return rows.length > 0;
    });
  }

  async issue(input: IssueAccessLinkInput): Promise<{ readonly linkId: string } | undefined> {
    return withTenantRls(this.prismaClient, input.tenantId, async (tx) => {
      const held = await tx.$queryRaw<Array<{ id: string }>>`
        SELECT id FROM authority_credentials
        WHERE tenant_id = ${input.tenantId}::uuid AND id = ${input.credentialId}::uuid AND status = 'ACTIVE' FOR UPDATE
      `;
      if (!held[0]) return undefined;
      await tx.$executeRaw`
        UPDATE authority_credential_access_links SET revoked_at = now()
        WHERE tenant_id = ${input.tenantId}::uuid AND credential_id = ${input.credentialId}::uuid AND used_at IS NULL AND revoked_at IS NULL
      `;
      const rows = await tx.$queryRaw<Array<{ id: string }>>`
        INSERT INTO authority_credential_access_links (tenant_id, credential_id, token_hash, expires_at, created_by)
        VALUES (${input.tenantId}::uuid, ${input.credentialId}::uuid, ${input.tokenHash}, ${input.expiresAt}, ${input.createdBy}::uuid)
        RETURNING id
      `;
      return { linkId: rows[0]!.id };
    });
  }

  async markSent(tenantId: string, credentialId: string, linkId: string): Promise<AuthorityCredential | undefined> {
    return withTenantRls(this.prismaClient, tenantId, async (tx) => {
      const rows = await tx.$queryRaw<AuthorityCredentialPrismaRow[]>`
        UPDATE authority_credentials
        SET access_status = CASE WHEN access_status = 'AWAITING_SEND' THEN 'LINK_SENT' ELSE access_status END, updated_at = now()
        WHERE tenant_id = ${tenantId}::uuid AND id = ${credentialId}::uuid
        RETURNING *
      `;
      await tx.$executeRaw`
        UPDATE authority_credential_access_links SET sent_at = now() WHERE tenant_id = ${tenantId}::uuid AND id = ${linkId}::uuid
      `;
      return rows[0] ? authorityCredentialFromPrisma(rows[0]) : undefined;
    });
  }

  async revoke(tenantId: string, linkId: string): Promise<void> {
    await withTenantRls(this.prismaClient, tenantId, (tx) =>
      tx.$executeRaw`
        UPDATE authority_credential_access_links SET revoked_at = now()
        WHERE tenant_id = ${tenantId}::uuid AND id = ${linkId}::uuid AND used_at IS NULL AND revoked_at IS NULL
      `,
    );
  }

  async redeem(input: RedeemAccessLinkInput): Promise<RedeemAccessLinkResult> {
    try {
      return await withTenantRls(this.prismaClient, input.tenantId, async (tx) => {
        await tx.$queryRaw`
          SELECT c.id FROM authority_credentials c
          JOIN authority_credential_access_links l ON l.tenant_id = c.tenant_id AND l.credential_id = c.id
          WHERE l.tenant_id = ${input.tenantId}::uuid AND l.token_hash = ${input.tokenHash} FOR UPDATE OF c
        `;
        const used = await tx.$queryRaw<Array<{ credential_id: string; username: string }>>`
          UPDATE authority_credential_access_links l SET used_at = now()
          FROM authority_credentials c
          WHERE l.token_hash = ${input.tokenHash} AND l.tenant_id = ${input.tenantId}::uuid
            AND l.used_at IS NULL AND l.revoked_at IS NULL AND l.expires_at > now()
            AND c.tenant_id = l.tenant_id AND c.id = l.credential_id
            AND c.status = 'ACTIVE'
          RETURNING l.credential_id, c.username
        `;
        const link = used[0];
        if (!link) return { kind: "invalid" } as const;
        if (input.isForbiddenFor(link.username)) throw new ForbiddenPasswordRollback();
        await tx.$executeRaw`
          UPDATE authority_credentials
          SET password_hash = ${input.passwordHash}, access_status = 'PASSWORD_SET', failed_login_count = 0, locked_until = NULL, updated_at = now()
          WHERE tenant_id = ${input.tenantId}::uuid AND id = ${link.credential_id}::uuid
        `;
        await tx.$executeRaw`
          UPDATE authority_credential_access_links SET revoked_at = now()
          WHERE tenant_id = ${input.tenantId}::uuid AND credential_id = ${link.credential_id}::uuid AND used_at IS NULL AND revoked_at IS NULL
        `;
        return { kind: "redeemed", username: link.username } as const;
      });
    } catch (error) {
      if (error instanceof ForbiddenPasswordRollback) return { kind: "forbidden_password" };
      throw error;
    }
  }

  async openExpiries(tenantId: string, credentialIds: readonly string[]): Promise<ReadonlyMap<string, Date>> {
    if (credentialIds.length === 0) return new Map();
    return withTenantRls(this.prismaClient, tenantId, async (tx) => {
      const rows = await tx.$queryRaw<Array<{ credential_id: string; expires_at: Date }>>`
        SELECT credential_id::text AS credential_id, expires_at FROM authority_credential_access_links
        WHERE tenant_id = ${tenantId}::uuid AND credential_id = ANY(${[...credentialIds]}::uuid[])
          AND sent_at IS NOT NULL AND used_at IS NULL AND revoked_at IS NULL AND expires_at > now()
      `;
      return new Map(rows.map((row) => [row.credential_id, row.expires_at]));
    });
  }
}
