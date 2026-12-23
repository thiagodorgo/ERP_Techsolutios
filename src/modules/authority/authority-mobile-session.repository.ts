import { randomUUID } from "node:crypto";

import type { PrismaClient } from "@prisma/client";

import { withTenantRls } from "../../database/rls.js";

// B-APP-AUTORIDADE-a — SESSÃO persistente do APP MÓVEL da AUTORIDADE. O jti cunhado no login vive numa LINHA desta
// tabela (revoked_at NULL) e o logout a carimba; a revogação é o ÚNICO grampo de invalidação server-side (o token JWE
// sozinho NÃO prova vida — D-APP-AUTH). TABELA MUTÁVEL (revoke) — SEM trigger append-only: a prova do ACESSO fica no
// PortalAccessLog; aqui é estado operacional. RLS FORCE clona a autoridade_credentials: o BFF móvel só escreve/lê sob
// o tenant vinculado (withTenantRls) — mata o cross-tenant no findByJti/revoke.

export type AuthorityMobileSession = {
  readonly id: string;
  readonly jti: string;
  readonly tenantId: string;
  readonly revokedAt: Date | null;
  readonly createdAt: Date;
};

export interface AuthorityMobileSessionRepository {
  create(input: { readonly tenantId: string; readonly jti: string }): Promise<AuthorityMobileSession>;
  findByJti(tenantId: string, jti: string): Promise<AuthorityMobileSession | undefined>;
  // Idempotente: revogar uma sessão já revogada apenas reescreve o carimbo (o logout 2× tem o MESMO desfecho).
  revoke(tenantId: string, jti: string, revokedAt: Date): Promise<AuthorityMobileSession | undefined>;
}

// ── InMemory (dev/test) ─────────────────────────────────────────────────────────────────────────────────────────
export class InMemoryAuthorityMobileSessionRepository implements AuthorityMobileSessionRepository {
  private readonly rows: AuthorityMobileSession[] = [];

  async create(input: { readonly tenantId: string; readonly jti: string }): Promise<AuthorityMobileSession> {
    const row: AuthorityMobileSession = {
      id: randomUUID(),
      jti: input.jti,
      tenantId: input.tenantId,
      revokedAt: null,
      createdAt: new Date(),
    };
    this.rows.push(row);
    return { ...row };
  }

  async findByJti(tenantId: string, jti: string): Promise<AuthorityMobileSession | undefined> {
    const row = this.rows.find((r) => r.tenantId === tenantId && r.jti === jti);
    return row ? { ...row } : undefined;
  }

  async revoke(tenantId: string, jti: string, revokedAt: Date): Promise<AuthorityMobileSession | undefined> {
    const index = this.rows.findIndex((r) => r.tenantId === tenantId && r.jti === jti);
    if (index === -1) return undefined;
    const row = this.rows[index]!;
    const revoked: AuthorityMobileSession = { ...row, revokedAt };
    this.rows[index] = revoked;
    return { ...revoked };
  }

  reset(): void {
    this.rows.length = 0;
  }
}

// ── Prisma (produção) ────────────────────────────────────────────────────────────────────────────────────────────
type PrismaRow = {
  id: string;
  jti: string;
  tenant_id: string;
  revoked_at: Date | null;
  created_at: Date;
};

function fromPrisma(row: PrismaRow): AuthorityMobileSession {
  return {
    id: row.id,
    jti: row.jti,
    tenantId: row.tenant_id,
    revokedAt: row.revoked_at,
    createdAt: row.created_at,
  };
}

export class PrismaAuthorityMobileSessionRepository implements AuthorityMobileSessionRepository {
  constructor(private readonly prismaClient: PrismaClient) {}

  async create(input: { readonly tenantId: string; readonly jti: string }): Promise<AuthorityMobileSession> {
    return withTenantRls(this.prismaClient, input.tenantId, async (tx) => {
      const rows = await tx.$queryRaw<PrismaRow[]>`
        INSERT INTO authority_mobile_sessions (tenant_id, jti)
        VALUES (${input.tenantId}::uuid, ${input.jti}::uuid)
        RETURNING *
      `;
      return fromPrisma(rows[0]!);
    });
  }

  async findByJti(tenantId: string, jti: string): Promise<AuthorityMobileSession | undefined> {
    return withTenantRls(this.prismaClient, tenantId, async (tx) => {
      const rows = await tx.$queryRaw<PrismaRow[]>`
        SELECT * FROM authority_mobile_sessions
        WHERE tenant_id = ${tenantId}::uuid AND jti = ${jti}::uuid
        LIMIT 1
      `;
      return rows[0] ? fromPrisma(rows[0]) : undefined;
    });
  }

  async revoke(tenantId: string, jti: string, revokedAt: Date): Promise<AuthorityMobileSession | undefined> {
    return withTenantRls(this.prismaClient, tenantId, async (tx) => {
      const rows = await tx.$queryRaw<PrismaRow[]>`
        UPDATE authority_mobile_sessions
        SET revoked_at = ${revokedAt}
        WHERE tenant_id = ${tenantId}::uuid AND jti = ${jti}::uuid
        RETURNING *
      `;
      return rows[0] ? fromPrisma(rows[0]) : undefined;
    });
  }
}