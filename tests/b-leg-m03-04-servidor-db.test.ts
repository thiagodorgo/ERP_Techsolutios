import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test, { after, before } from "node:test";

import { createPrismaClient } from "../src/database/pg-connection.js";
import { readLegacyBilledPeriodTx } from "../src/modules/release/release-legacy-billed-period.js";

const url = process.env.DATABASE_URL;
const TENANT = "03040000-0000-4000-8000-000000000001";
const OTHER = "03040000-0000-4000-8000-000000000002";

if (!url) {
  test("B-LEG-M03-04-SERVIDOR db requer DATABASE_URL", { skip: "backend-postgres fornece banco migrado" });
} else {
  const db = createPrismaClient(url);
  let promotedId = "";
  let controlId = "";

  async function clear(): Promise<void> {
    await db.legacyBilledPeriodCheck.deleteMany({ where: { tenant_id: { in: [TENANT, OTHER] } } });
    await db.historicalLink.deleteMany({ where: { tenant_id: { in: [TENANT, OTHER] } } });
    await db.historicalRecord.deleteMany({ where: { tenant_id: { in: [TENANT, OTHER] } } });
    await db.legacyRecordMap.deleteMany({ where: { tenant_id: { in: [TENANT, OTHER] } } });
    await db.legacyImportBatch.deleteMany({ where: { tenant_id: { in: [TENANT, OTHER] } } });
    await db.impoundProcess.deleteMany({ where: { tenant_id: { in: [TENANT, OTHER] } } });
    await db.jurisdictionProfile.deleteMany({ where: { tenant_id: { in: [TENANT, OTHER] } } });
    await db.tenant.deleteMany({ where: { id: { in: [TENANT, OTHER] } } });
  }

  before(async () => {
    await clear();
    await db.tenant.createMany({ data: [
      { id: TENANT, name: "M0304 A", slug: "m0304-a" },
      { id: OTHER, name: "M0304 B", slug: "m0304-b" },
    ] });
    const profile = await db.jurisdictionProfile.create({ data: {
      tenant_id: TENANT, name: "M0304 perfil", scope: "PUBLIC_AGREEMENT", release_requirements: [],
    } });
    const createProcess = () => db.impoundProcess.create({ data: {
      tenant_id: TENANT, profile_id: profile.id, origin_authority: "Autoridade", vehicle_plate: `M03-${randomUUID().slice(0, 4)}`,
      status: "ACTIVE_CUSTODY", regime_scope: "PUBLIC_AGREEMENT", regime_owner_notif_days: 10,
      regime_notice_edict_day: 30, regime_auction_eligible_day: 60, regime_auction_edict_business_days: 15,
      regime_daily_model: "ROLLING_24H", regime_daily_cap: "SIX_MONTHS", regime_release_requirements: [],
    } });
    promotedId = (await createProcess()).id;
    controlId = (await createProcess()).id;
    const batch = await db.legacyImportBatch.create({ data: {
      tenant_id: TENANT, source_snapshot: "m0304", extractor_version: "1", transformer_version: "1",
      dictionary_version: "1", scope: "archive",
    } });
    const record = await db.historicalRecord.create({ data: {
      tenant_id: TENANT, source_system: "patio_legacy", source_table: "veiculos", source_key: "promoted",
      record_class: "work", period_state: "historical", payload: {}, payload_schema_version: "veiculos@1",
      import_batch_id: batch.id,
    } });
    await db.historicalLink.create({ data: {
      tenant_id: TENANT, historical_record_id: record.id, target_entity_type: "impound_process",
      target_entity_id: promotedId, relation: "promoted_to_work", match_confidence: "exact", import_batch_id: batch.id,
    } });
  });

  after(async () => { try { await clear(); } finally { await db.$disconnect(); } });

  test("conferencia isolada entre organizacoes e patios sob RLS", async () => {
    const otherTenantResult = await db.$transaction((tx) => readLegacyBilledPeriodTx(tx, OTHER, promotedId));
    assert.equal(otherTenantResult.status, "not_applicable");
    const own = await db.$transaction((tx) => readLegacyBilledPeriodTx(tx, TENANT, promotedId));
    assert.equal(own.status, "pending");
  });

  test("processo promovido do arquivo fica pendente e nao libera", async () => {
    const promoted = await db.$transaction((tx) => readLegacyBilledPeriodTx(tx, TENANT, promotedId));
    assert.deepEqual({ applies: promoted.applies, status: promoted.status }, { applies: true, status: "pending" });
    const control = await db.$transaction((tx) => readLegacyBilledPeriodTx(tx, TENANT, controlId));
    assert.deepEqual({ applies: control.applies, status: control.status }, { applies: false, status: "not_applicable" });
  });
}
