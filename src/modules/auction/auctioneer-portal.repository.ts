import type { Prisma, PrismaClient } from "@prisma/client";

import { withTenantRls } from "../../database/rls.js";

export type AuctioneerKeyProof = {
  readonly id: string;
  readonly auctioneerId: string;
  readonly auctioneerName: string;
  readonly secretHash: string;
  /** Não cancelada, dentro da validade e de leiloeiro ativo. */
  readonly live: boolean;
};

export type AuctioneerDispatch = {
  readonly id: string;
  readonly version: number;
  readonly eventName: string;
  readonly auctionOn: Date;
  readonly confirmedAt: Date | null;
  readonly lots: ReadonlyArray<{
    readonly lotNumber: string | null;
    readonly plate: string | null;
    readonly model: string | null;
    readonly withdrawn: boolean;
  }>;
};

export type AuctioneerPackage = { readonly artifactRef: string; readonly eventId: string; readonly version: number };
type KeyUse = { readonly keyId: string; readonly ipHash: string };

export interface AuctioneerPortalRepository {
  findKey(tenantId: string, keyId: string): Promise<AuctioneerKeyProof | undefined>;
  recordEntry(tenantId: string, use: KeyUse, outcome: "ALLOWED" | "DENIED"): Promise<void>;
  listDispatches(tenantId: string, keyId: string): Promise<readonly AuctioneerDispatch[]>;
  findPackage(tenantId: string, keyId: string, dispatchId: string): Promise<AuctioneerPackage | undefined>;
  /** Grava a baixa só se a chave ainda vale e o lote é do leiloeiro dela; `false` nega a entrega. */
  recordDownload(tenantId: string, use: KeyUse, dispatchId: string): Promise<boolean>;
  confirm(tenantId: string, use: KeyUse, dispatchId: string, ipPrefix: string): Promise<boolean>;
}

export const AUCTIONEER_DISPATCH_LIMIT = 100;

export class PrismaAuctioneerPortalRepository implements AuctioneerPortalRepository {
  constructor(private readonly client: PrismaClient) {}

  async findKey(tenantId: string, keyId: string): Promise<AuctioneerKeyProof | undefined> {
    return withTenantRls(this.client, tenantId, async (tx) => {
      const [row] = await tx.$queryRaw<Array<{ id: string; auctioneer_id: string; name: string; secret_hash: string; live: boolean }>>`
        SELECT k.id::text, k.auctioneer_id::text, a.name, k.secret_hash,
               (k.revoked_at IS NULL AND k.expires_at > now() AND a.status='ACTIVE') AS live
          FROM auctioneer_portal_keys k
          JOIN official_auctioneers a ON a.tenant_id=k.tenant_id AND a.id=k.auctioneer_id
         WHERE k.tenant_id=${tenantId}::uuid AND k.id=${keyId}::uuid
      `;
      return row && {
        id: row.id, auctioneerId: row.auctioneer_id, auctioneerName: row.name, secretHash: row.secret_hash, live: row.live,
      };
    });
  }

  async recordEntry(tenantId: string, { keyId, ipHash }: KeyUse, outcome: "ALLOWED" | "DENIED"): Promise<void> {
    await withTenantRls(this.client, tenantId, (tx) => tx.$executeRaw`
      INSERT INTO auctioneer_portal_accesses (tenant_id, key_id, action, outcome, ip_hash)
      VALUES (${tenantId}::uuid, ${keyId}::uuid, 'ENTER', ${outcome}, ${ipHash})
    `);
  }

  async listDispatches(tenantId: string, keyId: string): Promise<readonly AuctioneerDispatch[]> {
    return withTenantRls(this.client, tenantId, async (tx) => {
      const rows = await tx.$queryRaw<Array<{
        id: string; version: number; event_name: string; auction_on: Date; confirmed_at: Date | null;
        lots: AuctioneerDispatch["lots"];
      }>>`
        SELECT d.id::text, d.version, e.name AS event_name, e.auction_on, d.confirmed_at,
               coalesce((
                 SELECT jsonb_agg(jsonb_build_object(
                          'lotNumber', l.lot_number, 'plate', p.vehicle_plate, 'model', p.vehicle_model,
                          'withdrawn', l.withdrawn_at IS NOT NULL)
                        ORDER BY length(l.lot_number) NULLS LAST, l.lot_number, l.id)
                   FROM auction_lot_dispatch_items i
                   JOIN auction_lots l ON l.tenant_id=i.tenant_id AND l.id=i.lot_id
                   JOIN impound_processes p ON p.tenant_id=l.tenant_id AND p.id=l.process_id
                  WHERE i.tenant_id=d.tenant_id AND i.dispatch_id=d.id
               ), '[]'::jsonb) AS lots
          FROM auction_lot_dispatches d
          JOIN auction_events e ON e.tenant_id=d.tenant_id AND e.id=d.event_id
          JOIN auctioneer_portal_keys k ON k.tenant_id=d.tenant_id AND k.auctioneer_id=d.auctioneer_id
          JOIN official_auctioneers a ON a.tenant_id=k.tenant_id AND a.id=k.auctioneer_id
         WHERE d.tenant_id=${tenantId}::uuid AND k.id=${keyId}::uuid
           AND k.revoked_at IS NULL AND k.expires_at > now() AND a.status='ACTIVE'
           AND d.status IN ('SENT','CONFIRMED') AND d.artifact_ref IS NOT NULL AND e.cancelled_at IS NULL
         ORDER BY e.auction_on DESC, d.created_at DESC, d.id
         LIMIT ${AUCTIONEER_DISPATCH_LIMIT}
      `;
      return rows.map((row) => ({
        id: row.id, version: row.version, eventName: row.event_name, auctionOn: row.auction_on,
        confirmedAt: row.confirmed_at, lots: row.lots,
      }));
    });
  }

  async findPackage(tenantId: string, keyId: string, dispatchId: string): Promise<AuctioneerPackage | undefined> {
    return withTenantRls(this.client, tenantId, async (tx) => {
      const [row] = await tx.$queryRaw<Array<{ artifact_ref: string; event_id: string; version: number }>>`
        SELECT d.artifact_ref, d.event_id::text, d.version
          FROM auction_lot_dispatches d
          JOIN auction_events e ON e.tenant_id=d.tenant_id AND e.id=d.event_id
          JOIN auctioneer_portal_keys k ON k.tenant_id=d.tenant_id AND k.auctioneer_id=d.auctioneer_id
          JOIN official_auctioneers a ON a.tenant_id=k.tenant_id AND a.id=k.auctioneer_id
         WHERE d.tenant_id=${tenantId}::uuid AND d.id=${dispatchId}::uuid AND k.id=${keyId}::uuid
           AND k.revoked_at IS NULL AND k.expires_at > now() AND a.status='ACTIVE'
           AND d.status IN ('SENT','CONFIRMED') AND d.artifact_ref IS NOT NULL AND e.cancelled_at IS NULL
      `;
      return row && { artifactRef: row.artifact_ref, eventId: row.event_id, version: row.version };
    });
  }

  async recordDownload(tenantId: string, use: KeyUse, dispatchId: string): Promise<boolean> {
    return withTenantRls(this.client, tenantId, (tx) => this.recordUse(tx, tenantId, use, dispatchId, "DOWNLOAD"));
  }

  async confirm(tenantId: string, use: KeyUse, dispatchId: string, ipPrefix: string): Promise<boolean> {
    return withTenantRls(this.client, tenantId, async (tx) => {
      // Mesma ordem do link do e-mail: o despacho trava primeiro, e a troca de pacote espera.
      const [dispatch] = await tx.$queryRaw<Array<{ confirmed_at: Date | null }>>`
        SELECT d.confirmed_at FROM auction_lot_dispatches d
          JOIN auctioneer_portal_keys k ON k.tenant_id=d.tenant_id AND k.auctioneer_id=d.auctioneer_id
         WHERE d.tenant_id=${tenantId}::uuid AND d.id=${dispatchId}::uuid AND k.id=${use.keyId}::uuid
           FOR UPDATE OF d
      `;
      if (!dispatch) return false;
      if (!await this.recordUse(tx, tenantId, use, dispatchId, "CONFIRM")) return false;
      if (dispatch.confirmed_at) return true;
      await tx.$executeRaw`
        UPDATE auction_lot_dispatches
           SET status='CONFIRMED', confirmed_at=now(), confirmed_ip_prefix=${ipPrefix}, updated_at=now()
         WHERE tenant_id=${tenantId}::uuid AND id=${dispatchId}::uuid
      `;
      return true;
    });
  }

  private async recordUse(
    tx: Prisma.TransactionClient, tenantId: string, { keyId, ipHash }: KeyUse, dispatchId: string, action: "DOWNLOAD" | "CONFIRM",
  ): Promise<boolean> {
    const recorded = await tx.$executeRaw`
      INSERT INTO auctioneer_portal_accesses (tenant_id, key_id, dispatch_id, action, outcome, ip_hash)
      SELECT k.tenant_id, k.id, d.id, ${action}::text, 'ALLOWED', ${ipHash}::text
        FROM auction_lot_dispatches d
        JOIN auction_events e ON e.tenant_id=d.tenant_id AND e.id=d.event_id
        JOIN auctioneer_portal_keys k ON k.tenant_id=d.tenant_id AND k.auctioneer_id=d.auctioneer_id
        JOIN official_auctioneers a ON a.tenant_id=k.tenant_id AND a.id=k.auctioneer_id
       WHERE d.tenant_id=${tenantId}::uuid AND d.id=${dispatchId}::uuid AND k.id=${keyId}::uuid
         AND k.revoked_at IS NULL AND k.expires_at > now() AND a.status='ACTIVE'
         AND d.status IN ('SENT','CONFIRMED') AND d.artifact_ref IS NOT NULL AND e.cancelled_at IS NULL
    `;
    return recorded === 1;
  }
}
