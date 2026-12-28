import "dotenv/config";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import type { PrismaClient } from "@prisma/client";

import { createPrismaClient } from "../src/database/pg-connection.js";
import { withTenantRls } from "../src/database/rls.js";
import { PrismaLegacyImportIssueRepository } from "../src/modules/legacy-import/legacy-import-issues-prisma.repository.js";
import { createEphemeralRole } from "./helpers/auth-identity-fixture.js";

const connectionString = process.env.DATABASE_URL;
if (!connectionString) {
  test("F5 resumo de importação exige banco migrado", { skip: "Executado no backend-postgres do CI." });
} else {
  test("F5 resumo Prisma: filtros, mapa de veículos e outra organização", async () => {
    const admin = createPrismaClient(connectionString);
    const role = await createEphemeralRole(admin, connectionString);
    const tenants: string[] = [];
    try {
      const seed = async (tag: string) => {
        const tenant = await admin.tenant.create({ data: { name: `Resumo sintético ${tag}`, slug: `f5-summary-${tag}-${randomUUID()}` } });
        tenants.push(tenant.id);
        return withTenantRls(admin, tenant.id, async (tx) => {
          const user = await tx.user.create({ data: { tenant_id: tenant.id, name: `Operador ${tag}`, email: `f5-${randomUUID()}@example.invalid` } });
          const batch = await tx.legacyImportBatch.create({ data: {
            tenant_id: tenant.id, source_snapshot: `f5-${tag}`, extractor_version: "v1",
            transformer_version: "v1", dictionary_version: "v1", scope: "archive", state: "done", started_at: new Date(Date.now() - 60000), finished_at: new Date(), checkpoint: { m01: { projected: 2, held: 1, excluded: 0 } },
          } });
          const service = await tx.serviceCatalog.create({ data: { tenant_id: tenant.id, name: `Serviço ${tag}` } });
          const profile = await tx.jurisdictionProfile.create({ data: {
            tenant_id: tenant.id, name: `Perfil ${tag}`, scope: "PUBLIC_AGREEMENT", daily_model: "ROLLING_24H",
            daily_cap: "SIX_MONTHS", daily_service_catalog_id: service.id,
          } });
          const process = await tx.impoundProcess.create({ data: {
            tenant_id: tenant.id, profile_id: profile.id, origin_authority: "Autoridade sintética",
            vehicle_unidentified: true, unidentified_reason: "Em identificação", regime_scope: "PUBLIC_AGREEMENT",
            regime_owner_notif_days: 10, regime_notice_edict_day: 30, regime_auction_eligible_day: 60,
            regime_auction_edict_business_days: 15, regime_daily_model: "ROLLING_24H", regime_daily_cap: "SIX_MONTHS",
            regime_daily_service_catalog_id: service.id, regime_release_requirements: [],
          } });
          const identified = await tx.impoundProcess.create({ data: {
            tenant_id: tenant.id, profile_id: profile.id, origin_authority: "Autoridade sintética",
            vehicle_unidentified: false, vehicle_plate: "ABC1D23", regime_scope: "PUBLIC_AGREEMENT",
            regime_owner_notif_days: 10, regime_notice_edict_day: 30, regime_auction_eligible_day: 60,
            regime_auction_edict_business_days: 15, regime_daily_model: "ROLLING_24H", regime_daily_cap: "SIX_MONTHS",
            regime_daily_service_catalog_id: service.id, regime_release_requirements: [],
          } });
          const other = await tx.impoundProcess.create({ data: {
            tenant_id: tenant.id, profile_id: profile.id, origin_authority: "Autoridade sintética",
            vehicle_unidentified: true, unidentified_reason: "Em identificação", regime_scope: "PUBLIC_AGREEMENT",
            regime_owner_notif_days: 10, regime_notice_edict_day: 30, regime_auction_eligible_day: 60,
            regime_auction_edict_business_days: 15, regime_daily_model: "ROLLING_24H", regime_daily_cap: "SIX_MONTHS",
            regime_daily_service_catalog_id: service.id, regime_release_requirements: [],
          } });
          for (const [key, model, id] of [["identified", "ImpoundProcess", identified.id], ["other", "Other", other.id]]) {
            await tx.legacyRecordMap.create({ data: {
              tenant_id: tenant.id, import_batch_id: batch.id, source_system: "synthetic", source_table: "veiculos",
              source_key: key!, source_key_normalized: key!, target_model: model!, target_id: id!, relation_type: "1:1",
            } });
          }
          for (const sourceKey of ["a", "b"]) {
            await tx.legacyRecordMap.create({ data: {
              tenant_id: tenant.id, import_batch_id: batch.id, source_system: "synthetic", source_table: "veiculos",
              source_key: sourceKey, source_key_normalized: sourceKey, target_model: "ImpoundProcess",
              target_id: process.id, relation_type: "1:1",
            } });
          }
          for (const [key, code, state] of [["a", "DATE_IMPOSSIBLE", "open"], ["b", "TEST_ROW", "resolved"]]) {
            await tx.legacyImportIssue.create({ data: {
              tenant_id: tenant.id, import_batch_id: batch.id, source_table: "veiculos", source_key_ref: key!,
              issue_code: code!, severity: "review", state: state!, reason: "Sintético",
              ...(state === "resolved" ? { resolution_note: "Conferido", resolved_by: user.id, resolved_at: new Date() } : {}),
            } });
          }
          return { tenantId: tenant.id, batchId: batch.id, profileId: profile.id, serviceId: service.id };
        });
      };
      const a = await seed("a");
      const b = await seed("b");
      await admin.$transaction(async (tx) => {
        await tx.$executeRaw`SELECT set_config('app.current_tenant_id', ${a.tenantId}, true)`;
        await tx.$executeRaw`INSERT INTO impound_processes
          (id, tenant_id, profile_id, origin_authority, vehicle_unidentified, unidentified_reason,
           regime_scope, regime_owner_notif_days, regime_notice_edict_day, regime_auction_eligible_day,
           regime_auction_edict_business_days, regime_daily_model, regime_daily_cap,
           regime_daily_service_catalog_id, regime_release_requirements, updated_at)
          SELECT md5('synthetic-' || n::text)::uuid, ${a.tenantId}::uuid, ${a.profileId}::uuid,
                 'Autoridade sint�tica', true, 'Em identifica��o', 'PUBLIC_AGREEMENT', 10, 30, 60,
                 15, 'ROLLING_24H', 'SIX_MONTHS', ${a.serviceId}::uuid, '[]'::jsonb, now()
          FROM generate_series(1, 70001) n`;
        await tx.$executeRaw`INSERT INTO legacy_record_maps
          (tenant_id, import_batch_id, source_system, source_table, source_key, source_key_normalized, target_model, target_id, relation_type, updated_at)
          SELECT ${a.tenantId}::uuid, ${a.batchId}::uuid, 'synthetic', 'carga', n::text, n::text,
                 'ImpoundProcess', md5('synthetic-' || n::text)::uuid, '1:1', now()
          FROM generate_series(1, 70001) n`;
      }, { timeout: 300000 });
      const repo = new PrismaLegacyImportIssueRepository(role.client as PrismaClient);
      assert.deepEqual(await repo.summary(a.tenantId, {}), {
        total: 2, byCode: [{ issueCode: "DATE_IMPOSSIBLE", count: 1 }, { issueCode: "TEST_ROW", count: 1 }], unidentifiedVehicles: 70002, lastLoad: { batchId: a.batchId, processes: 2, waiting: 1, excluded: 0 },
      });
      const filters = { batchId: a.batchId, issueCode: "DATE_IMPOSSIBLE", state: "open" } as const;
      assert.equal((await repo.list(a.tenantId, filters)).length, 1);
      assert.deepEqual(await repo.summary(a.tenantId, filters), {
        total: 1, byCode: [{ issueCode: "DATE_IMPOSSIBLE", count: 1 }], unidentifiedVehicles: 70002, lastLoad: { batchId: a.batchId, processes: 2, waiting: 1, excluded: 0 },
      });
      assert.equal((await repo.list(a.tenantId, { batchId: b.batchId })).length, 0);
      assert.deepEqual(await repo.summary(a.tenantId, { batchId: b.batchId }), {
        total: 0, byCode: [], unidentifiedVehicles: 0, lastLoad: null,
      });
    } finally {
      for (const tenantId of tenants) {
        await admin.$transaction(async (tx) => {
          await tx.$executeRaw`SELECT set_config('app.current_tenant_id', ${tenantId}, true)`;
          await tx.legacyRecordMap.deleteMany({ where: { tenant_id: tenantId } });
          await tx.legacyImportIssue.deleteMany({ where: { tenant_id: tenantId } });
          await tx.impoundProcess.deleteMany({ where: { tenant_id: tenantId } });
          await tx.jurisdictionProfile.deleteMany({ where: { tenant_id: tenantId } });
          await tx.serviceCatalog.deleteMany({ where: { tenant_id: tenantId } });
          await tx.legacyImportBatch.deleteMany({ where: { tenant_id: tenantId } });
          await tx.user.deleteMany({ where: { tenant_id: tenantId } });
        }, { timeout: 300000 });
        await admin.tenant.delete({ where: { id: tenantId } });
      }
      await role.drop();
      await admin.$disconnect();
    }
  });
}
