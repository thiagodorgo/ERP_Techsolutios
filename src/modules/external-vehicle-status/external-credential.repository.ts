import { randomUUID } from "node:crypto";
import type { Prisma, PrismaClient } from "@prisma/client";

import { withTenantRls } from "../../database/rls.js";
import type {
  ExternalCredential,
  ExternalCredentialIssue,
  ExternalCredentialRevocation,
  RevokeExternalCredentialResult,
} from "./external-credential.types.js";

export interface ExternalCredentialRepository {
  list(tenantId: string): Promise<readonly ExternalCredential[]>;
  create(input: ExternalCredentialIssue): Promise<ExternalCredential | null>;
  revoke(input: ExternalCredentialRevocation): Promise<RevokeExternalCredentialResult>;
}

import type { ExternalCredentialProof } from "./external-status.auth.js";

const credentialSelect = {
  id: true,
  partner_name: true,
  partner_cnpj: true,
  created_at: true,
  revoked_at: true,
  revoke_reason: true,
} satisfies Prisma.ExternalConsultationCredentialSelect;

type CredentialRow = Prisma.ExternalConsultationCredentialGetPayload<{ select: typeof credentialSelect }>;

function toCredential(row: CredentialRow): ExternalCredential {
  return {
    id: row.id,
    partnerName: row.partner_name,
    partnerCnpj: row.partner_cnpj,
    createdAt: row.created_at,
    revokedAt: row.revoked_at,
    revokeReason: row.revoke_reason,
  };
}

type MemoryRow = CredentialRow & {
  tenant_id: string;
  secret_hash: string;
  created_by: string;
  revoked_by: string | null;
};

export class InMemoryExternalCredentialRepository implements ExternalCredentialRepository {
  private readonly rows: MemoryRow[] = [];

  async list(tenantId: string): Promise<readonly ExternalCredential[]> {
    return this.rows
      .filter((row) => row.tenant_id === tenantId)
      .sort((left, right) => right.created_at.valueOf() - left.created_at.valueOf() || left.id.localeCompare(right.id))
      .map(toCredential);
  }

  async create(input: ExternalCredentialIssue): Promise<ExternalCredential | null> {
    const { actor, partnerCnpj, partnerName, secretHash } = input;
    if (this.rows.some((row) => row.tenant_id === actor.tenantId && row.partner_cnpj === partnerCnpj && !row.revoked_at)) {
      return null;
    }
    const row = {
      id: randomUUID(),
      tenant_id: actor.tenantId,
      partner_name: partnerName,
      partner_cnpj: partnerCnpj,
      secret_hash: secretHash,
      created_by: actor.userId,
      created_at: new Date(),
      revoked_by: null,
      revoked_at: null,
      revoke_reason: null,
    };
    this.rows.push(row);
    return toCredential(row);
  }

  async revoke({ actor, credentialId, reason }: ExternalCredentialRevocation): Promise<RevokeExternalCredentialResult> {
    const row = this.rows.find((entry) => entry.tenant_id === actor.tenantId && entry.id === credentialId);
    if (!row) return "not_found";
    if (row.revoked_at) return "already_revoked";
    row.revoked_by = actor.userId;
    row.revoked_at = new Date();
    row.revoke_reason = reason;
    return toCredential(row);
  }
}

export class PrismaExternalCredentialRepository implements ExternalCredentialRepository {
  constructor(private readonly prisma: PrismaClient) {}

  async findForAuthentication(tenantId: string, id: string): Promise<ExternalCredentialProof | null> {
    return withTenantRls(this.prisma, tenantId, async (tx) => {
      const row = await tx.externalConsultationCredential.findUnique({
        where: { tenant_id_id: { tenant_id: tenantId, id } },
        select: { id: true, tenant_id: true, secret_hash: true, revoked_at: true },
      });
      return row && { id: row.id, tenantId: row.tenant_id, secretHash: row.secret_hash, revokedAt: row.revoked_at };
    });
  }

  async list(tenantId: string): Promise<readonly ExternalCredential[]> {
    return withTenantRls(this.prisma, tenantId, async (tx) => {
      const rows = await tx.externalConsultationCredential.findMany({
        where: { tenant_id: tenantId },
        orderBy: [{ created_at: "desc" }, { id: "asc" }],
        select: credentialSelect,
      });
      return rows.map(toCredential);
    });
  }

  async create({ actor, partnerName, partnerCnpj, secretHash }: ExternalCredentialIssue): Promise<ExternalCredential | null> {
    try {
      const row = await withTenantRls(this.prisma, actor.tenantId, (tx) => tx.externalConsultationCredential.create({
        data: {
          tenant_id: actor.tenantId,
          partner_name: partnerName,
          partner_cnpj: partnerCnpj,
          secret_hash: secretHash,
          created_by: actor.userId,
        },
        select: credentialSelect,
      }));
      return toCredential(row);
    } catch (error) {
      if (isActivePartnerConflict(error)) return null;
      // O erro do driver pode incluir os argumentos da escrita, inclusive o hash.
      throw new Error("Falha ao gravar a credencial de consulta externa.");
    }
  }

  async revoke({ actor, credentialId, reason }: ExternalCredentialRevocation): Promise<RevokeExternalCredentialResult> {
    return withTenantRls(this.prisma, actor.tenantId, async (tx) => {
      const where = { tenant_id: actor.tenantId, id: credentialId };
      const [row] = await tx.externalConsultationCredential.updateManyAndReturn({
        where: { ...where, revoked_at: null },
        data: { revoked_at: new Date(), revoked_by: actor.userId, revoke_reason: reason },
        select: credentialSelect,
      });
      if (row) return toCredential(row);
      const existing = await tx.externalConsultationCredential.findUnique({
        where: { tenant_id_id: where },
        select: { id: true },
      });
      return existing ? "already_revoked" : "not_found";
    });
  }
}

function isActivePartnerConflict(error: unknown): boolean {
  const failure = error as {
    code?: string;
    meta?: {
      target?: unknown;
      driverAdapterError?: {
        cause?: {
          constraint?: { fields?: unknown; name?: string };
          originalMessage?: string;
        };
      };
    };
  } | null;
  if (failure?.code !== "P2002") return false;
  const index = "external_consultation_credentials_active_partner_key";
  const cause = failure.meta?.driverAdapterError?.cause;
  const fields = cause?.constraint?.fields ?? failure.meta?.target;
  // O adapter-pg pode devolver as colunas ou o nome do índice após a espera por outra emissão.
  return fields === index || cause?.constraint?.name === index ||
    (Array.isArray(fields) && fields.length === 2 && fields.includes("tenant_id") && fields.includes("partner_cnpj")) ||
    (cause?.originalMessage?.includes(`"${index}"`) ?? false);
}
