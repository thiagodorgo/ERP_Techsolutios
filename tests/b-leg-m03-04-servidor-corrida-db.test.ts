import assert from "node:assert/strict";
import test, { after, before } from "node:test";
import pg from "pg";

import { createPrismaClient } from "../src/database/pg-connection.js";
import { RlsPrismaReleaseRepository } from "../src/modules/release/release-prisma.repository.js";

const url = process.env.DATABASE_URL;
const TENANT = "03040000-0000-4000-8000-000000000011";

if (!url) {
  test("B-LEG-M03-04-SERVIDOR corrida requer DATABASE_URL", { skip: "backend-postgres fornece banco migrado" });
} else {
  const admin = createPrismaClient(url);
  const serviceDb = createPrismaClient(`${url}${url.includes("?") ? "&" : "?"}application_name=m0304srv-race-svc`);
  let processId = "";
  let releaseId = "";
  let enteredAt = new Date("2026-12-01T00:00:00.000Z");

  async function clear(): Promise<void> {
    await admin.legacyBilledPeriodCheck.deleteMany({ where: { tenant_id: TENANT } });
    await admin.legacyRecordMap.deleteMany({ where: { tenant_id: TENANT } });
    await admin.legacyImportBatch.deleteMany({ where: { tenant_id: TENANT } });
    await admin.impoundRelease.deleteMany({ where: { tenant_id: TENANT } });
    await admin.impoundProcess.deleteMany({ where: { tenant_id: TENANT } });
    await admin.jurisdictionProfile.deleteMany({ where: { tenant_id: TENANT } });
    await admin.tenant.deleteMany({ where: { id: TENANT } });
  }

  before(async () => {
    await clear();
    await admin.tenant.create({ data: { id: TENANT, name: "M0304 corrida", slug: "m0304-race" } });
    const profile = await admin.jurisdictionProfile.create({ data: {
      tenant_id: TENANT, name: "M0304 corrida", scope: "PUBLIC_AGREEMENT", release_requirements: [],
    } });
    const process = await admin.impoundProcess.create({ data: {
      tenant_id: TENANT, profile_id: profile.id, origin_authority: "Autoridade", vehicle_plate: "M03-RACE",
      status: "RELEASE_IN_PROGRESS", entered_at: enteredAt, frozen_at: enteredAt,
      regime_scope: "PUBLIC_AGREEMENT", regime_owner_notif_days: 10, regime_notice_edict_day: 30,
      regime_auction_eligible_day: 60, regime_auction_edict_business_days: 15,
      regime_daily_model: "ROLLING_24H", regime_daily_cap: "SIX_MONTHS", regime_release_requirements: [],
    } });
    processId = process.id;
    const batch = await admin.legacyImportBatch.create({ data: {
      tenant_id: TENANT, source_snapshot: "race", extractor_version: "1", transformer_version: "1",
      dictionary_version: "1", scope: "archive",
    } });
    await admin.legacyRecordMap.create({ data: {
      tenant_id: TENANT, source_system: "patio_legacy", source_table: "veiculos", source_key: "race",
      source_key_normalized: "race", target_model: "ImpoundProcess", target_id: processId,
      relation_type: "1:1", import_batch_id: batch.id,
    } });
    await admin.legacyBilledPeriodCheck.create({ data: {
      tenant_id: TENANT, impound_process_id: processId, status: "confirmed", other_charges: "none", checked_by: TENANT,
    } });
    const release = await admin.impoundRelease.create({ data: {
      tenant_id: TENANT, process_id: processId, kind: "STANDARD", status: "AUTHORIZED",
      recipient_name: "Recebedor", recipient_phone: "11987654321", recipient_street: "Rua Um", authority_approved_at: new Date(), authority_approved_by: TENANT,
    } });
    releaseId = release.id;
  });

  after(async () => {
    try { await clear(); }
    finally { await Promise.all([serviceDb.$disconnect(), admin.$disconnect()]); }
  });

  async function race(gesture: "start" | "consume"): Promise<void> {
    await admin.legacyBilledPeriodCheck.deleteMany({ where: { tenant_id: TENANT, impound_process_id: processId, status: "divergent" } });
    await admin.impoundProcess.update({ where: { id: processId }, data: gesture === "start"
      ? { status: "ACTIVE_CUSTODY", frozen_at: null }
      : { status: "RELEASE_IN_PROGRESS", frozen_at: enteredAt } });
    const writer = new pg.Client({ connectionString: url, application_name: `m0304srv-${gesture}-w` });
    const monitor = new pg.Client({ connectionString: url });
    await Promise.all([writer.connect(), monitor.connect()]);
    let open = false;
    try {
      await writer.query("BEGIN");
      open = true;
      const pid = Number((await writer.query("SELECT pg_backend_pid() AS pid")).rows[0].pid);
      await writer.query("SELECT id FROM impound_processes WHERE tenant_id = $1::uuid AND id = $2::uuid FOR UPDATE", [TENANT, processId]);
      await writer.query("INSERT INTO legacy_billed_period_checks (tenant_id, impound_process_id, status, checked_by) VALUES ($1::uuid,$2::uuid,'divergent',$1::uuid)", [TENANT, processId]);
      const repo = new RlsPrismaReleaseRepository(serviceDb);
      const occurredAt = new Date();
      let settled = false;
      const operation = (gesture === "start"
        ? repo.startReleaseAtomic({
          tenantId: TENANT, processId, expectedFrom: "ACTIVE_CUSTODY", kind: "STANDARD", requirements: [],
          occurredAt, chargeBasis: { expectedDailyCount: 0, enteredAt, frozenAt: occurredAt },
        })
        : repo.consumeReleaseAtomic({
          tenantId: TENANT, processId, releaseId, expectedFrom: "RELEASE_IN_PROGRESS", settledTotal: "0.00",
          overAccruedDailyIds: [], eventPayload: {}, occurredAt,
          chargeBasis: { expectedDailyCount: 0, enteredAt, frozenAt: enteredAt },
        })).finally(() => { settled = true; });
      let blocked = false;
      for (let attempt = 0; attempt < 5_000; attempt += 1) {
        const result = await monitor.query(
          "SELECT count(*)::int AS n FROM pg_stat_activity WHERE datname=current_database() AND application_name='m0304srv-race-svc' AND $1 = ANY(pg_blocking_pids(pid))",
          [pid],
        );
        if (Number(result.rows[0].n) >= 1) { blocked = true; break; }
        await new Promise(setImmediate);
      }
      assert.equal(blocked, true, "barreira não atingida");
      assert.equal(settled, false);
      await writer.query("COMMIT");
      open = false;
      await assert.rejects(operation, (error: unknown) => (error as { reason?: string }).reason === "legacy_billed_period_unconfirmed");
    } finally {
      if (open) await writer.query("ROLLBACK");
      await Promise.all([writer.end(), monitor.end()]);
    }
  }

  test("consume serializa com a conferencia divergente sob FOR UPDATE", () => race("consume"));
  test("start serializa com a conferencia divergente sob FOR UPDATE", () => race("start"));
}
