import { insertFilialSql } from "./helpers/yard-branch-seed.js";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";

import { createPrismaClient } from "../src/database/pg-connection.js";
import { withTenantRls, withTenantRlsBudget } from "../src/database/rls.js";
import { databaseErrorCodes } from "../src/database/transient-db-error.js";
import { PrismaPriceTableRepository } from "../src/modules/price-tables/price-table-prisma.repository.js";
import { registerLegacyCheckInTx } from "../src/modules/release/legacy-billed-period-check-prisma.repository.js";
import { parseLegacyCheckBody } from "../src/modules/release/legacy-billed-period-check.validators.js";
import { PrismaTariffRepository } from "../src/modules/tariffs/tariff-prisma.repository.js";

test("N8 db: conferência aberta permite publicar em outra organização e segura os escritores da sua", { timeout: 45_000 }, async () => {
  assert.ok(process.env.DATABASE_URL, "backend-postgres fornece banco migrado");
  const db = createPrismaClient(process.env.DATABASE_URL);
  const enteredAt = new Date("2026-06-10T17:30:00.000Z");

  async function seedPricing(published: boolean) {
    const tenantId = randomUUID();
    await db.tenant.create({ data: { id: tenantId, name: "Organização de teste", slug: "n8-" + tenantId } });
    const service = await db.serviceCatalog.create({ data: { tenant_id: tenantId, name: "Serviço avulso" } });
    const table = await db.priceTable.create({ data: {
      tenant_id: tenantId, name: "Tabela de teste", status: published ? "published" : "draft",
    } });
    const tariff = await db.tariff.create({ data: {
      tenant_id: tenantId, price_table_id: table.id, service_catalog_id: service.id, origin: "test", unit_price: 21, billing_mode: "UNIT",
    } });
    return { tenantId, serviceId: service.id, tableId: table.id, tariffId: tariff.id };
  }

  try {
    const own = await seedPricing(true);
    const other = await seedPricing(false);
    const userId = randomUUID();
    const tenant_id = own.tenantId;
    await db.user.create({ data: { tenant_id, id: userId, name: "Conferente", email: userId + "@example.com" } });
    await db.userAccessScope.create({ data: {
      tenant_id, user_id: userId, scope_type: "ORGANIZATION", created_by: userId, updated_by: userId,
    } });
    const yard = await db.yard.create({ data: { tenant_id, branch_id: await insertFilialSql(db, tenant_id), name: "Pátio de teste", address: "Endereço de teste" } });
    const profile = await db.jurisdictionProfile.create({ data: {
      tenant_id, name: "Perfil de teste", scope: "PUBLIC_AGREEMENT", release_requirements: [],
      daily_service_catalog_id: own.serviceId,
    } });
    const process = await db.impoundProcess.create({ data: {
      tenant_id, profile_id: profile.id, yard_id: yard.id, origin_authority: "Autoridade",
      vehicle_plate: randomUUID().slice(0, 7).toUpperCase(), vehicle_brand: "Marca", vehicle_model: "Modelo",
      status: "ACTIVE_CUSTODY", entered_at: enteredAt, regime_scope: "PUBLIC_AGREEMENT",
      regime_owner_notif_days: 10, regime_notice_edict_day: 30, regime_auction_eligible_day: 60,
      regime_auction_edict_business_days: 15, regime_daily_model: "ROLLING_24H",
      regime_daily_cap: "SIX_MONTHS", regime_release_requirements: [],
    } });
    const batch = await db.legacyImportBatch.create({ data: {
      tenant_id, source_snapshot: "n8", extractor_version: "1", transformer_version: "1", dictionary_version: "1", scope: "archive",
    } });
    const key = randomUUID();
    await db.historicalRecord.create({ data: {
      tenant_id, source_system: "patio_legacy", source_table: "veiculos", source_key: key, record_class: "work",
      period_state: "historical", payload: { ve_data_pagto: null }, payload_schema_version: "veiculos@1", import_batch_id: batch.id,
    } });
    await db.legacyRecordMap.create({ data: {
      tenant_id, source_system: "patio_legacy", source_table: "veiculos", source_key: key, source_key_normalized: key,
      target_model: "ImpoundProcess", target_id: process.id, relation_type: "1:1", import_batch_id: batch.id,
    } });

    const body = parseLegacyCheckBody({
      status: "confirmed", nothing_billed: true, expected_check_id: null,
      other_charges: {
        answer: "posted", existing_charge_ids: [],
        new_items: [{ service_catalog_id: own.serviceId, quantity: "1", seen_unit_price_cents: 2100 }],
      },
    });
    const budget = { maxWait: 5_000, timeout: 5_000, lockTimeoutMs: 300, statementTimeoutMs: 3_000 };
    await withTenantRlsBudget(db, own.tenantId, { maxWait: 5_000, timeout: 25_000 }, async (tx) => {
      const result = await registerLegacyCheckInTx(tx, {
        ...body, tenantId: own.tenantId, processId: process.id, now: new Date("2026-06-20T18:00:00.000Z"),
        actor: {
          tenantId: own.tenantId, userId, roles: ["manager"], permissions: ["charging:settle", "charging:create", "release:process"],
        },
      });
      assert.equal(result.status, "confirmed");

      await withTenantRlsBudget(db, other.tenantId, budget, async (writer) => {
        const published = await new PrismaPriceTableRepository(writer).update({
          tenantId: other.tenantId, priceTableId: other.tableId, status: "published",
        }, null);
        assert.equal(published?.status, "published");
        const tariff = await new PrismaTariffRepository(writer).update({
          tenantId: other.tenantId, tariffId: other.tariffId, unitPrice: 22,
        });
        assert.equal(tariff?.unitPrice, 22);
      });

      const editTable = (writer: typeof tx) => new PrismaPriceTableRepository(writer).update({
        tenantId: own.tenantId, priceTableId: own.tableId, name: "Tabela editada",
      }, null);
      const editTariff = (writer: typeof tx) => new PrismaTariffRepository(writer).update({
        tenantId: own.tenantId, tariffId: own.tariffId, unitPrice: 23,
      });
      const lockTimeout = (error: unknown): boolean => {
        const failure = error as { code?: string };
        return failure.code === "P2010" && databaseErrorCodes(error).includes("55P03");
      };
      await assert.rejects(withTenantRlsBudget(db, own.tenantId, budget, editTable), lockTimeout);
      await assert.rejects(withTenantRlsBudget(db, own.tenantId, budget, editTariff), lockTimeout);
    });

    const changed = await withTenantRls(db, own.tenantId, (tx) =>
      new PrismaTariffRepository(tx).update({ tenantId: own.tenantId, tariffId: own.tariffId, unitPrice: 23 }),
    );
    assert.equal(changed?.unitPrice, 23, "a edição prossegue depois do commit da conferência");
  } finally {
    await db.$disconnect();
  }
});
