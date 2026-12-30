import { randomUUID } from "node:crypto";
import type { PrismaClient } from "@prisma/client";

import { withTenantRls } from "../../database/rls.js";

export type AuctioneerPortalKey = {
  readonly id: string;
  readonly createdAt: Date;
  readonly expiresAt: Date;
};

export type AuctioneerPortalAccess = {
  readonly action: "ENTER" | "DOWNLOAD" | "CONFIRM";
  readonly outcome: "ALLOWED" | "DENIED";
  readonly occurredAt: Date;
};

export type AuctioneerPortalState = {
  readonly auctioneer: { readonly id: string; readonly name: string; readonly active: boolean };
  readonly key: AuctioneerPortalKey | null;
  readonly accesses: readonly AuctioneerPortalAccess[];
};

export type IssueAuctioneerPortalKey = {
  readonly tenantId: string;
  readonly userId: string;
  readonly auctioneerId: string;
  readonly secretHash: string;
  readonly validDays: number;
};

export type IssuedAuctioneerPortalKey = {
  readonly auctioneerName: string;
  readonly key: AuctioneerPortalKey;
  readonly replaced: boolean;
};

export type RevokeAuctioneerPortalKey = {
  readonly tenantId: string;
  readonly userId: string;
  readonly auctioneerId: string;
  readonly reason: string;
};

export const REPLACED_KEY_REASON = "Substituída por uma chave nova";
const RECENT_ACCESSES = 20;
const DAY_MS = 24 * 60 * 60 * 1000;

export interface AuctioneerPortalAccessRepository {
  read(tenantId: string, auctioneerId: string): Promise<AuctioneerPortalState | null>;
  issue(input: IssueAuctioneerPortalKey): Promise<IssuedAuctioneerPortalKey | "not_found" | "inactive">;
  /** Cancela a chave vigente; `none` quando o leiloeiro existe e não tem chave por cancelar. */
  revoke(input: RevokeAuctioneerPortalKey): Promise<{ readonly keyId: string } | "not_found" | "none">;
}

type KeyRow = { id: string; created_at: Date; expires_at: Date };
type AuctioneerRow = { id: string; name: string; status: string };

const toKey = (row: KeyRow): AuctioneerPortalKey => ({ id: row.id, createdAt: row.created_at, expiresAt: row.expires_at });

export class PrismaAuctioneerPortalAccessRepository implements AuctioneerPortalAccessRepository {
  constructor(private readonly prisma: PrismaClient) {}

  async read(tenantId: string, auctioneerId: string): Promise<AuctioneerPortalState | null> {
    return withTenantRls(this.prisma, tenantId, async (tx) => {
      const [auctioneer] = await tx.$queryRaw<AuctioneerRow[]>`
        SELECT id::text, name, status FROM official_auctioneers
         WHERE tenant_id=${tenantId}::uuid AND id=${auctioneerId}::uuid
      `;
      if (!auctioneer) return null;
      const [key] = await tx.$queryRaw<KeyRow[]>`
        SELECT id::text, created_at, expires_at FROM auctioneer_portal_keys
         WHERE tenant_id=${tenantId}::uuid AND auctioneer_id=${auctioneerId}::uuid AND revoked_at IS NULL
      `;
      const accesses = await tx.$queryRaw<Array<{ action: AuctioneerPortalAccess["action"]; outcome: AuctioneerPortalAccess["outcome"]; occurred_at: Date }>>`
        SELECT a.action, a.outcome, a.occurred_at
          FROM auctioneer_portal_accesses a
          JOIN auctioneer_portal_keys k ON k.tenant_id=a.tenant_id AND k.id=a.key_id
         WHERE a.tenant_id=${tenantId}::uuid AND k.auctioneer_id=${auctioneerId}::uuid
         ORDER BY a.occurred_at DESC, a.id
         LIMIT ${RECENT_ACCESSES}
      `;
      return {
        auctioneer: { id: auctioneer.id, name: auctioneer.name, active: auctioneer.status === "ACTIVE" },
        key: key ? toKey(key) : null,
        accesses: accesses.map((row) => ({ action: row.action, outcome: row.outcome, occurredAt: row.occurred_at })),
      };
    });
  }

  async issue(input: IssueAuctioneerPortalKey): Promise<IssuedAuctioneerPortalKey | "not_found" | "inactive"> {
    const { tenantId, userId, auctioneerId, secretHash, validDays } = input;
    try {
      return await withTenantRls(this.prisma, tenantId, async (tx) => {
        // Duas emissões ao mesmo tempo esperam nesta linha: a segunda enxerga e substitui a chave da primeira.
        const [auctioneer] = await tx.$queryRaw<AuctioneerRow[]>`
          SELECT id::text, name, status FROM official_auctioneers
           WHERE tenant_id=${tenantId}::uuid AND id=${auctioneerId}::uuid
           FOR NO KEY UPDATE
        `;
        if (!auctioneer) return "not_found" as const;
        if (auctioneer.status !== "ACTIVE") return "inactive" as const;
        const replaced = await tx.$executeRaw`
          UPDATE auctioneer_portal_keys
             SET revoked_at=clock_timestamp(), revoked_by=${userId}::uuid, revoke_reason=${REPLACED_KEY_REASON}
           WHERE tenant_id=${tenantId}::uuid AND auctioneer_id=${auctioneerId}::uuid AND revoked_at IS NULL
        `;
        const [key] = await tx.$queryRaw<KeyRow[]>`
          INSERT INTO auctioneer_portal_keys (tenant_id, auctioneer_id, secret_hash, expires_at, created_by)
          VALUES (${tenantId}::uuid, ${auctioneerId}::uuid, ${secretHash}, now() + make_interval(days => ${validDays}::int), ${userId}::uuid)
          RETURNING id::text, created_at, expires_at
        `;
        return { auctioneerName: auctioneer.name, key: toKey(key!), replaced: replaced > 0 };
      });
    } catch {
      // O erro do driver pode trazer os argumentos da escrita, inclusive o hash da chave.
      throw new Error("Falha ao gravar a chave do portal do leiloeiro.");
    }
  }

  async revoke({ tenantId, userId, auctioneerId, reason }: RevokeAuctioneerPortalKey): Promise<{ readonly keyId: string } | "not_found" | "none"> {
    return withTenantRls(this.prisma, tenantId, async (tx) => {
      const [key] = await tx.$queryRaw<Array<{ id: string }>>`
        UPDATE auctioneer_portal_keys
           SET revoked_at=clock_timestamp(), revoked_by=${userId}::uuid, revoke_reason=${reason}
         WHERE tenant_id=${tenantId}::uuid AND auctioneer_id=${auctioneerId}::uuid AND revoked_at IS NULL
        RETURNING id::text
      `;
      if (key) return { keyId: key.id };
      const [auctioneer] = await tx.$queryRaw<Array<{ id: string }>>`
        SELECT id::text FROM official_auctioneers WHERE tenant_id=${tenantId}::uuid AND id=${auctioneerId}::uuid
      `;
      return auctioneer ? "none" : "not_found";
    });
  }
}

type FindAuctioneer = (tenantId: string, id: string) => Promise<{ readonly id: string; readonly name: string; readonly status: string } | undefined>;
type MemoryKey = AuctioneerPortalKey & { readonly tenantId: string; readonly auctioneerId: string; readonly secretHash: string; revokeReason: string | null };

/** Desenvolvimento e testes sem banco. O portal público só existe com banco. */
export class InMemoryAuctioneerPortalAccessRepository implements AuctioneerPortalAccessRepository {
  readonly keys: MemoryKey[] = [];
  constructor(private readonly findAuctioneer: FindAuctioneer) {}

  private current(tenantId: string, auctioneerId: string) {
    return this.keys.find((key) => key.tenantId === tenantId && key.auctioneerId === auctioneerId && !key.revokeReason);
  }

  async read(tenantId: string, auctioneerId: string): Promise<AuctioneerPortalState | null> {
    const auctioneer = await this.findAuctioneer(tenantId, auctioneerId);
    if (!auctioneer) return null;
    const key = this.current(tenantId, auctioneerId);
    return {
      auctioneer: { id: auctioneer.id, name: auctioneer.name, active: auctioneer.status === "ACTIVE" },
      key: key ? { id: key.id, createdAt: key.createdAt, expiresAt: key.expiresAt } : null,
      accesses: [],
    };
  }

  async issue(input: IssueAuctioneerPortalKey): Promise<IssuedAuctioneerPortalKey | "not_found" | "inactive"> {
    const auctioneer = await this.findAuctioneer(input.tenantId, input.auctioneerId);
    if (!auctioneer) return "not_found";
    if (auctioneer.status !== "ACTIVE") return "inactive";
    const previous = this.current(input.tenantId, input.auctioneerId);
    if (previous) previous.revokeReason = REPLACED_KEY_REASON;
    const createdAt = new Date();
    const key = { id: randomUUID(), createdAt, expiresAt: new Date(createdAt.getTime() + input.validDays * DAY_MS) };
    this.keys.push({ ...key, tenantId: input.tenantId, auctioneerId: input.auctioneerId, secretHash: input.secretHash, revokeReason: null });
    return { auctioneerName: auctioneer.name, key, replaced: Boolean(previous) };
  }

  async revoke(input: RevokeAuctioneerPortalKey): Promise<{ readonly keyId: string } | "not_found" | "none"> {
    if (!await this.findAuctioneer(input.tenantId, input.auctioneerId)) return "not_found";
    const key = this.current(input.tenantId, input.auctioneerId);
    if (!key) return "none";
    key.revokeReason = input.reason;
    return { keyId: key.id };
  }
}
