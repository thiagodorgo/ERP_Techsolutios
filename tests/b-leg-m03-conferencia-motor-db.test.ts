import "dotenv/config";

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test, { after, before } from "node:test";
import pg from "pg";

import { createPrismaClient } from "../src/database/pg-connection.js";
import { PrismaChargeRepository, RlsPrismaChargeRepository } from "../src/modules/charging/charge-prisma.repository.js";
import { ChargeService } from "../src/modules/charging/charge.service.js";
import { legacyOtherChargesAnsweredTx } from "../src/modules/release/release-legacy-billed-period.js";
import { RlsPrismaReleaseRepository } from "../src/modules/release/release-prisma.repository.js";
import { createEphemeralRole, type EphemeralRole } from "./helpers/auth-identity-fixture.js";

// B-LEG-M03-CONFERENCIA-PERIODO (F1) — T-06, T-07 e T-08 no Postgres. Tudo é semeado aqui dentro, numa organização
// nova: roda em banco só migrado. O código medido usa um papel SEM contorno de RLS.
const url = process.env.DATABASE_URL;
const APP = "conferencia-motor-svc";
const ENTRY = new Date("2026-06-10T17:30:00.000Z"); // 14:30 no pátio
const EXIT = new Date("2026-06-20T18:00:00.000Z"); // 15:00 no pátio

if (!url) {
  test("B-LEG-M03-CONFERENCIA motor db requer DATABASE_URL", { skip: "backend-postgres fornece banco migrado" });
} else {
  const admin = createPrismaClient(url);
  const tenantId = randomUUID();
  const userId = randomUUID();
  let role: EphemeralRole;
  let repo: RlsPrismaChargeRepository;
  let service: ChargeService;
  let profileId = "";
  let batchId = "";
  let tariffId = "";

  type Check = { status: "confirmed" | "divergent"; through?: string; other?: "none" | "posted" | null };

  async function check(processId: string, input: Check): Promise<void> {
    await admin.legacyBilledPeriodCheck.create({ data: {
      tenant_id: tenantId, impound_process_id: processId, status: input.status, checked_by: userId,
      legacy_billed_through: input.through ? new Date(`${input.through}T00:00:00.000Z`) : null,
      other_charges: input.other === undefined ? (input.status === "confirmed" ? "none" : null) : input.other,
      other_charge_ids: input.other === "posted" ? [randomUUID()] : [],
    } });
  }

  async function seed(origin: "mapped" | "promoted" | "common", input?: Check, overrides: Record<string, unknown> = {}): Promise<string> {
    const process = await admin.impoundProcess.create({ data: {
      tenant_id: tenantId, profile_id: profileId, origin_authority: "Autoridade", vehicle_plate: randomUUID().slice(0, 7),
      status: "ACTIVE_CUSTODY", entered_at: ENTRY, regime_scope: "PUBLIC_AGREEMENT", regime_owner_notif_days: 10,
      regime_notice_edict_day: 30, regime_auction_eligible_day: 60, regime_auction_edict_business_days: 15,
      regime_daily_model: "ROLLING_24H", regime_daily_cap: "SIX_MONTHS", regime_release_requirements: [], ...overrides,
    } });
    const key = randomUUID();
    if (origin === "mapped") {
      await admin.legacyRecordMap.create({ data: {
        tenant_id: tenantId, source_system: "patio_legacy", source_table: "veiculos", source_key: key, source_key_normalized: key,
        target_model: "ImpoundProcess", target_id: process.id, relation_type: "1:1", import_batch_id: batchId,
      } });
    }
    if (origin === "promoted") {
      const record = await admin.historicalRecord.create({ data: {
        tenant_id: tenantId, source_system: "patio_legacy", source_table: "veiculos", source_key: key, record_class: "work",
        period_state: "historical", payload: {}, payload_schema_version: "veiculos@1", import_batch_id: batchId,
      } });
      await admin.historicalLink.create({ data: {
        tenant_id: tenantId, historical_record_id: record.id, target_entity_type: "impound_process", target_entity_id: process.id,
        relation: "promoted_to_work", match_confidence: "exact", import_batch_id: batchId,
      } });
    }
    if (input) await check(process.id, input);
    return process.id;
  }

  const dailies = (processId: string) => admin.processCharge.findMany({
    where: { tenant_id: tenantId, process_id: processId, kind: "DAILY" }, orderBy: { ref_date: "asc" },
  });

  before(async () => {
    await admin.tenant.create({ data: { id: tenantId, name: "Conferência motor", slug: `conf-motor-${tenantId.slice(0, 8)}` } });
    await admin.user.create({ data: { id: userId, tenant_id: tenantId, name: "Quem confere", email: `conf-${userId.slice(0, 8)}@example.com` } });
    const catalog = await admin.serviceCatalog.create({ data: { tenant_id: tenantId, name: "Diária" } });
    const profile = await admin.jurisdictionProfile.create({ data: {
      tenant_id: tenantId, name: "Perfil", scope: "PUBLIC_AGREEMENT", release_requirements: [], daily_service_catalog_id: catalog.id,
    } });
    profileId = profile.id;
    const table = await admin.priceTable.create({ data: { tenant_id: tenantId, name: "Tabela", currency: "BRL", status: "published", is_active: true } });
    const tariff = await admin.tariff.create({ data: {
      tenant_id: tenantId, price_table_id: table.id, service_catalog_id: catalog.id, name: "Diária", unit_price: "45.00",
      currency: "BRL", origin: "test", status: "active", is_active: true,
    } });
    tariffId = tariff.id;
    batchId = (await admin.legacyImportBatch.create({ data: {
      tenant_id: tenantId, source_snapshot: "conferencia", extractor_version: "1", transformer_version: "1", dictionary_version: "1", scope: "archive",
    } })).id;
    role = await createEphemeralRole(admin, url, (roleUrl) => createPrismaClient(`${roleUrl}${roleUrl.includes("?") ? "&" : "?"}application_name=${APP}`));
    repo = new RlsPrismaChargeRepository(role.client);
    service = new ChargeService(repo, async () => ({ id: tariffId, unitPrice: 45, currency: "BRL" }) as never);
  });

  after(async () => {
    try { await role?.drop(); } finally { await admin.$disconnect(); }
  });

  test("conferencia db: varredura ignora parados", async () => {
    const parked = {
      pending: await seed("mapped"),
      divergent: await seed("mapped", { status: "divergent", through: "2026-06-14" }),
      unanswered: await seed("mapped", { status: "confirmed", through: "2026-06-14", other: null }),
      reopened: await seed("mapped", { status: "confirmed", through: "2026-06-14" }),
    };
    await check(parked.reopened, { status: "divergent" }); // o último registro vale
    const running = {
      confirmed: await seed("mapped", { status: "confirmed", through: "2026-06-14" }),
      nothing: await seed("mapped", { status: "confirmed" }),
      promoted: await seed("promoted"),
      common: await seed("common"),
    };
    const candidates = await repo.listAccrualCandidates(tenantId, 500);
    assert.deepEqual([...candidates].sort(), Object.values(running).sort());

    // Quem chama o motor direto, sem a varredura, recebe a mesma resposta.
    for (const [label, id] of Object.entries(parked)) {
      assert.deepEqual(await service.accrueProcess(tenantId, id, EXIT), { examined: true, accrued: 0, errors: 1 }, label);
      assert.equal((await dailies(id)).length, 0, label);
    }
    const run = await service.accrueTenantScan(tenantId, EXIT);
    assert.deepEqual({ processed: run.processed, accrued: run.accrued, errors: run.errors }, { processed: 4, accrued: 35, errors: 0 });
    const erp = await dailies(running.confirmed);
    assert.deepEqual(erp.map((line) => line.ref_date?.toISOString().slice(0, 10)), ["2026-06-15", "2026-06-16", "2026-06-17", "2026-06-18", "2026-06-19"]);
    for (const id of [running.nothing, running.promoted, running.common]) assert.equal((await dailies(id)).length, 10);

    // Outra organização não enxerga o processo, nem a conferência dele.
    assert.equal(await repo.loadAccrualContext(randomUUID(), running.confirmed), undefined);
  });

  test("conferencia db: diaria e divergente simultaneos", async () => {
    // "Nada cobrado": os períodos são os mesmos antes e depois; só a trava da conferência pode recusar.
    const processId = await seed("mapped", { status: "confirmed" });
    const writer = new pg.Client({ connectionString: url });
    const monitor = new pg.Client({ connectionString: url });
    await Promise.all([writer.connect(), monitor.connect()]);
    let open = false;
    try {
      await writer.query("BEGIN");
      open = true;
      const pid = Number((await writer.query("SELECT pg_backend_pid() AS pid")).rows[0].pid);
      await writer.query("SELECT id FROM impound_processes WHERE tenant_id = $1::uuid AND id = $2::uuid FOR UPDATE", [tenantId, processId]);
      await writer.query(
        "INSERT INTO legacy_billed_period_checks (tenant_id, impound_process_id, status, checked_by) VALUES ($1::uuid,$2::uuid,'divergent',$3::uuid)",
        [tenantId, processId, userId],
      );
      let settled = false;
      const operation = service.accrueProcess(tenantId, processId, EXIT).finally(() => { settled = true; });
      operation.catch(() => undefined);
      let blocked = false;
      for (let attempt = 0; attempt < 5_000 && !settled; attempt += 1) {
        const result = await monitor.query(
          "SELECT count(*)::int AS n FROM pg_stat_activity WHERE datname = current_database() AND application_name = $1 AND $2 = ANY(pg_blocking_pids(pid))",
          [APP, pid],
        );
        if (Number(result.rows[0].n) >= 1) { blocked = true; break; }
        await new Promise(setImmediate);
      }
      assert.equal(blocked, true, "barreira não atingida");
      await writer.query("COMMIT");
      open = false;
      assert.deepEqual(await operation, { examined: true, accrued: 0, errors: 1 });
      assert.equal((await dailies(processId)).length, 0);
    } finally {
      if (open) await writer.query("ROLLBACK");
      await Promise.all([writer.end(), monitor.end()]);
    }
  });

  test("conferencia db: consume sem cobranca nova", async () => {
    const releases = new RlsPrismaReleaseRepository(role.client);
    const consume = async (origin: "mapped" | "common", input: Check | undefined, expectedDailyCount = 0) => {
      const processId = await seed(origin, input, { status: "RELEASE_IN_PROGRESS", frozen_at: ENTRY });
      const release = await admin.impoundRelease.create({ data: {
        tenant_id: tenantId, process_id: processId, kind: "STANDARD", status: "AUTHORIZED", recipient_name: "Quem retira",
        // A guarda A6 (EM-M01-06a) re-checa telefone e rua do recebedor sob lock, em todo release.
        recipient_phone: "11987654321", recipient_street: "Rua Um",
        authority_approved_at: new Date(), authority_approved_by: userId,
      } });
      return releases.consumeReleaseAtomic({
        tenantId, processId, releaseId: release.id, expectedFrom: "RELEASE_IN_PROGRESS", settledTotal: "0.00", overAccruedDailyIds: [],
        eventPayload: { event: "RELEASE" }, actorId: userId, occurredAt: new Date(),
        chargeBasis: { expectedDailyCount, enteredAt: ENTRY, frozenAt: ENTRY },
      });
    };
    const reasonIs = (reason: string) => (error: unknown): boolean => (error as { reason?: string }).reason === reason;
    const paid: Check = { status: "confirmed", through: "2026-06-14" };
    assert.equal((await consume("mapped", paid)).release.status, "COMPLETED");
    await assert.rejects(consume("mapped", { status: "confirmed" }), reasonIs("release_no_charges_posted"), "o antigo não cobrou nada");
    await assert.rejects(consume("mapped", { ...paid, other: "posted" }), reasonIs("release_no_charges_posted"), "há outra cobrança em aberto");
    await assert.rejects(consume("mapped", paid, 1), reasonIs("release_daily_charges_missing"), "ainda falta diária do ERP");
    await assert.rejects(consume("mapped", { ...paid, other: null }), reasonIs("legacy_billed_period_unconfirmed"), "sem resposta");
    await assert.rejects(consume("common", undefined), reasonIs("release_no_charges_posted"), "processo comum");
  });

  test("conferencia db: carimbo so em diaria zerada e nao quitada, e resposta para a carga", async () => {
    const inTenant = <T>(work: (tx: Parameters<typeof legacyOtherChargesAnsweredTx>[0]) => Promise<T>): Promise<T> =>
      role.client.$transaction(async (tx) => {
        await tx.$executeRaw`SELECT set_config('app.current_tenant_id', ${tenantId}, true)`;
        return work(tx);
      });
    const processId = await seed("mapped", { status: "confirmed", through: "2026-06-14", other: "posted" });
    await service.accrueProcess(tenantId, processId, EXIT);
    const [first, second] = await dailies(processId);
    await repo.reverseDailyCharges({
      tenantId, processId, description: "Estorno da conferência", occurredAt: EXIT, actorId: userId,
      estornos: [{ dailyChargeId: first!.id, currency: "BRL" }],
    });
    const stamp = () => inTenant((tx) =>
      new PrismaChargeRepository(tx).stampReversedDailies(tenantId, processId, [first!.id, second!.id], "estornada na conferência", EXIT, userId));
    assert.equal(await stamp(), 1, "só a estornada; a diária devida continua em aberto");
    assert.equal(await stamp(), 0, "repetir não muda nada");
    const stamped = await dailies(processId);
    assert.deepEqual(stamped.map((line) => line.settlement_note), ["estornada na conferência", null, null, null, null]);
    assert.equal(stamped[0]!.total_amount.toFixed(2), "45.00", "o valor lançado não muda");

    const answered = (id: string) => inTenant((tx) => legacyOtherChargesAnsweredTx(tx, tenantId, id));
    assert.equal(await answered(processId), true);
    await check(processId, { status: "divergent" });
    assert.equal(await answered(processId), true, "a cobrança lançada aqui continua no livro");
    assert.equal(await answered(await seed("mapped")), false);
  });
}
