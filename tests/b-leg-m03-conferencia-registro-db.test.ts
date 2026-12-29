import "dotenv/config";

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test, { after, before } from "node:test";
import type { Prisma, PrismaClient } from "@prisma/client";
import pg from "pg";

import { createPrismaClient } from "../src/database/pg-connection.js";
import { withTenantRlsBudget } from "../src/database/rls.js";
import { RlsPrismaChargeRepository } from "../src/modules/charging/charge-prisma.repository.js";
import { ChargeService } from "../src/modules/charging/charge.service.js";
import type { ChargeActorContext } from "../src/modules/charging/charge.types.js";
import { RlsUserAccessScopeRepository } from "../src/modules/core-saas/repositories/user-access-scope.repository.js";
import { RlsPrismaImpoundRepository } from "../src/modules/impound/impound-prisma.repository.js";
import { ImpoundService } from "../src/modules/impound/impound.service.js";
import { registerLegacyCheckInTx, RlsPrismaLegacyCheckRepository } from "../src/modules/release/legacy-billed-period-check-prisma.repository.js";
import { LegacyBilledPeriodCheckService, type LegacyCheckPorts } from "../src/modules/release/legacy-billed-period-check.service.js";
import { parseLegacyCheckBody } from "../src/modules/release/legacy-billed-period-check.validators.js";
import { legacyOtherChargesAnsweredTx } from "../src/modules/release/release-legacy-billed-period.js";
import { RlsPrismaReleaseRepository } from "../src/modules/release/release-prisma.repository.js";
import { PrismaTariffRepository } from "../src/modules/tariffs/tariff-prisma.repository.js";
import { createEphemeralRole, type EphemeralRole } from "./helpers/auth-identity-fixture.js";

// B-LEG-M03-CONFERENCIA-PERIODO (F2) — registrar e corrigir a conferência no Postgres. Tudo é semeado aqui, em
// organizações novas: roda em banco só migrado. O código medido usa um papel SEM contorno de RLS.
const url = process.env.DATABASE_URL;
const APP = "conferencia-registro-svc";
const ENTRY = new Date("2026-06-10T17:30:00.000Z"); // 14:30 no pátio
const NOW = new Date("2026-06-20T18:00:00.000Z"); // 15:00 no pátio: 10 diárias desde a entrada

if (!url) {
  test("B-LEG-M03-CONFERENCIA registro db requer DATABASE_URL", { skip: "backend-postgres fornece banco migrado" });
} else {
  const admin = createPrismaClient(url);
  type Org = { tenantId: string; userId: string; yards: [string, string]; profileId: string; batchId: string; actor: ChargeActorContext };
  let role: EphemeralRole;
  let own: Org;
  let other: Org;
  let charges: ChargeService;
  let repo: RlsPrismaChargeRepository;
  let service: LegacyBilledPeriodCheckService;

  type Refusal = { statusCode?: number; code?: string; reason?: string; message: string; days?: readonly string[]; nextStep?: string };
  const reasonIs = (reason: string) => (error: unknown): boolean => (error as Refusal).reason === reason;
  const confirmed = (through: string | null, overrides: Record<string, unknown> = {}) => ({
    status: "confirmed", other_charges: { answer: "none" }, expected_check_id: null,
    ...(through === null ? { nothing_billed: true } : { legacy_billed_through: through }), ...overrides,
  });
  const removal = { kind: "REMOVAL", description: "Reboque", amount: "150.00" };
  const posted = (items: unknown[], existing: string[] = []) => ({ other_charges: { answer: "posted", new_items: items, existing_charge_ids: existing } });

  const actorOf = (tenantId: string, userId: string): ChargeActorContext => ({
    tenantId, userId, roles: ["manager"], permissions: ["charging:settle", "charging:create", "release:process"],
  });

  async function createUser(tenantId: string, scope: { scope_type: string; yard_id?: string }): Promise<string> {
    const id = randomUUID();
    await admin.user.create({ data: { id, tenant_id: tenantId, name: "Quem confere", email: `reg-${id.slice(0, 8)}@example.com` } });
    await admin.userAccessScope.create({ data: { tenant_id: tenantId, user_id: id, created_by: id, updated_by: id, ...scope } });
    return id;
  }

  async function createOrg(): Promise<Org> {
    const tenantId = randomUUID();
    await admin.tenant.create({ data: { id: tenantId, name: "Conferência registro", slug: `conf-reg-${tenantId.slice(0, 8)}` } });
    const userId = await createUser(tenantId, { scope_type: "ORGANIZATION" });
    const catalog = await admin.serviceCatalog.create({ data: { tenant_id: tenantId, name: "Diária" } });
    const profile = await admin.jurisdictionProfile.create({ data: {
      tenant_id: tenantId, name: "Perfil", scope: "PUBLIC_AGREEMENT", release_requirements: [], daily_service_catalog_id: catalog.id,
    } });
    const branchId = await (await import("./helpers/yard-branch-seed.js")).insertFilialSql(admin, tenantId);
    const yard = async (name: string) => (await admin.yard.create({ data: { tenant_id: tenantId, branch_id: branchId, name, address: "Endereço" } })).id;
    const batch = await admin.legacyImportBatch.create({ data: {
      tenant_id: tenantId, source_snapshot: "registro", extractor_version: "1", transformer_version: "1", dictionary_version: "1", scope: "archive",
    } });
    return { tenantId, userId, yards: [await yard("Pátio A"), await yard("Pátio B")], profileId: profile.id, batchId: batch.id, actor: actorOf(tenantId, userId) };
  }

  async function seed(org: Org = own, options: { yard?: 0 | 1; promoted?: boolean; paidOn?: string | null } = {}): Promise<string> {
    const process = await admin.impoundProcess.create({ data: {
      tenant_id: org.tenantId, profile_id: org.profileId, yard_id: org.yards[options.yard ?? 0], origin_authority: "Autoridade",
      vehicle_plate: randomUUID().slice(0, 7).toUpperCase(), vehicle_brand: "Marca", vehicle_model: "Modelo", status: "ACTIVE_CUSTODY", entered_at: ENTRY,
      regime_scope: "PUBLIC_AGREEMENT", regime_owner_notif_days: 10, regime_notice_edict_day: 30, regime_auction_eligible_day: 60,
      regime_auction_edict_business_days: 15, regime_daily_model: "ROLLING_24H", regime_daily_cap: "SIX_MONTHS", regime_release_requirements: [],
    } });
    const key = randomUUID();
    const record = await admin.historicalRecord.create({ data: {
      tenant_id: org.tenantId, source_system: "patio_legacy", source_table: "veiculos", source_key: key, record_class: "work", period_state: "historical",
      payload: { ve_data_pagto: options.paidOn === undefined ? "2026-06-15" : options.paidOn, ve_valor_pago: "98765.43" }, payload_schema_version: "veiculos@1", import_batch_id: org.batchId,
    } });
    if (options.promoted) {
      await admin.historicalLink.create({ data: {
        tenant_id: org.tenantId, historical_record_id: record.id, target_entity_type: "impound_process", target_entity_id: process.id,
        relation: "promoted_to_work", match_confidence: "exact", import_batch_id: org.batchId,
      } });
    } else {
      await admin.legacyRecordMap.create({ data: {
        tenant_id: org.tenantId, source_system: "patio_legacy", source_table: "veiculos", source_key: key, source_key_normalized: key,
        target_model: "ImpoundProcess", target_id: process.id, relation_type: "1:1", import_batch_id: org.batchId,
      } });
    }
    return process.id;
  }

  // Sem data de pagamento no antigo a diária corre depois do último dia cobrado (quem já pagou: b-pagou-para-diaria-legado-db).
  const seedUnpaid = (org: Org = own): Promise<string> => seed(org, { paidOn: null });
  const lines = (processId: string) => admin.processCharge.findMany({ where: { process_id: processId }, orderBy: [{ kind: "asc" }, { ref_date: "asc" }, { created_at: "asc" }] });
  const checks = (processId: string) => admin.legacyBilledPeriodCheck.findMany({ where: { impound_process_id: processId }, orderBy: { seq: "asc" } });
  const audits = (processId: string) => admin.auditLog.findMany({
    where: { action: { startsWith: "release.legacy_billed_period." }, metadata: { path: ["processId"], equals: processId } }, orderBy: { created_at: "asc" },
  });
  const snapshot = async (processId: string) => {
    const written = await checks(processId);
    return JSON.stringify([await lines(processId), written.map((check) => check.id), await audits(processId)]);
  };
  const dayOf = (line: { ref_date: Date | null }) => line.ref_date!.toISOString().slice(8, 10);

  // Dias do ERP com valor em pé, e a soma de tudo que o processo deve.
  async function erp(processId: string): Promise<{ days: string[]; total: string }> {
    const all = await lines(processId);
    const net = (id: string) => all.filter((line) => line.id === id || line.adjustment_of_charge_id === id).reduce((sum, line) => sum + Number(line.total_amount), 0);
    return {
      days: all.filter((line) => line.kind === "DAILY" && net(line.id) !== 0).map(dayOf).sort(),
      total: all.reduce((sum, line) => sum + Number(line.total_amount), 0).toFixed(2),
    };
  }

  const settle = (processId: string, onlyChargeIds?: readonly string[]) =>
    repo.settleProcess({ tenantId: own.tenantId, processId, estornos: [], note: "balcão", actorId: own.userId, occurredAt: NOW, ...(onlyChargeIds ? { onlyChargeIds } : {}) });

  // Abre a liberação e consuma, com o estado do livro que o serviço de liberação usaria.
  async function leave(processId: string): Promise<string> {
    await admin.impoundProcess.update({ where: { id: processId }, data: { status: "RELEASE_IN_PROGRESS", frozen_at: NOW } });
    const release = await admin.impoundRelease.create({ data: {
      tenant_id: own.tenantId, process_id: processId, kind: "STANDARD", status: "AUTHORIZED", recipient_name: "Quem retira", recipient_phone: "11987654321", recipient_street: "Rua Um",
      authority_approved_at: new Date(), authority_approved_by: own.userId,
    } });
    const state = await charges.getReleaseChargeState(own.tenantId, processId, NOW);
    try {
      const view = await new RlsPrismaReleaseRepository(role.client).consumeReleaseAtomic({
        tenantId: own.tenantId, processId, releaseId: release.id, expectedFrom: "RELEASE_IN_PROGRESS", settledTotal: state!.settledTotal,
        overAccruedDailyIds: state!.overAccruedDailyIds, eventPayload: { event: "RELEASE" }, actorId: own.userId, occurredAt: NOW,
        chargeBasis: { expectedDailyCount: state!.nAccrueAtFreeze, enteredAt: ENTRY, frozenAt: NOW },
      });
      return view.release.status;
    } catch (error) {
      await admin.impoundRelease.delete({ where: { id: release.id } });
      await admin.impoundProcess.update({ where: { id: processId }, data: { status: "ACTIVE_CUSTODY", frozen_at: null } });
      throw error;
    }
  }

  function buildService(overrides: Partial<LegacyCheckPorts> = {}): LegacyBilledPeriodCheckService {
    const accessScopes = new RlsUserAccessScopeRepository(role.client);
    const impound = new ImpoundService(new RlsPrismaImpoundRepository(role.client), undefined, accessScopes);
    return new LegacyBilledPeriodCheckService({
      repository: new RlsPrismaLegacyCheckRepository(role.client),
      getProcess: (actor, id) => impound.get(actor, id),
      accessScopes,
      accrueProcess: (...args) => charges.accrueProcess(...args),
      resolveTariff: async () => ({ id: randomUUID(), unitPrice: 45, currency: "BRL" }) as never,
      clock: () => NOW,
      ...overrides,
    });
  }

  before(async () => {
    own = await createOrg();
    other = await createOrg();
    role = await createEphemeralRole(admin, url, (roleUrl) => createPrismaClient(`${roleUrl}${roleUrl.includes("?") ? "&" : "?"}application_name=${APP}`));
    repo = new RlsPrismaChargeRepository(role.client);
    charges = new ChargeService(repo, async () => ({ id: randomUUID(), unitPrice: 45, currency: "BRL" }) as never);
    service = buildService();
  });

  after(async () => {
    try { await role?.drop(); } finally { await admin.$disconnect(); }
  });

  // Segura a trava do processo até `waiters` conexões do serviço esperarem por ela; só então solta.
  async function behindLock<T>(processId: string, waiters: number, start: () => Promise<T>): Promise<T> {
    const holder = new pg.Client({ connectionString: url });
    const monitor = new pg.Client({ connectionString: url });
    await Promise.all([holder.connect(), monitor.connect()]);
    let open = false;
    try {
      await holder.query("BEGIN");
      open = true;
      await holder.query("SELECT id FROM impound_processes WHERE id = $1::uuid FOR UPDATE", [processId]);
      const operation = start();
      operation.catch(() => undefined);
      let blocked = 0;
      for (let attempt = 0; attempt < 5_000 && blocked < waiters; attempt += 1) {
        const result = await monitor.query(
          "SELECT count(*)::int AS n FROM pg_stat_activity WHERE datname = current_database() AND application_name = $1 AND cardinality(pg_blocking_pids(pid)) > 0",
          [APP],
        );
        blocked = Number(result.rows[0].n);
        await new Promise(setImmediate);
      }
      assert.equal(blocked, waiters, "barreira não atingida");
      await holder.query("COMMIT");
      open = false;
      return await operation;
    } finally {
      if (open) await holder.query("ROLLBACK");
      await Promise.all([holder.end(), monitor.end()]);
    }
  }

  test("registro db: isolamento por organizacao e patio", async () => {
    const mine = await seedUnpaid();
    const registered = await service.register(own.actor, mine, confirmed("2026-06-14"));
    assert.deepEqual(registered.effect, { reversedDailies: 0, postedDailies: 5, postingBlocked: false });

    const foreign = await seed(other);
    const otherYard = await seed(own, { yard: 1 });
    const yardActor = actorOf(own.tenantId, await createUser(own.tenantId, { scope_type: "YARD", yard_id: own.yards[0] }));
    const refusals = new Set<string>();
    for (const [actor, processId] of [[own.actor, foreign], [yardActor, otherYard], [own.actor, randomUUID()]] as const) {
      const untouched = await snapshot(processId);
      for (const attempt of [() => service.register(actor, processId, confirmed("2026-06-14")), () => service.review(actor, processId, undefined)]) {
        await assert.rejects(attempt(), (error: Refusal) => {
          refusals.add(JSON.stringify([error.statusCode, error.code, error.reason, error.message]));
          return error.statusCode === 404;
        });
      }
      assert.equal(await snapshot(processId), untouched);
    }
    assert.equal(refusals.size, 1, "a mesma resposta para outra organização, outro pátio e inexistente");
    // Quem é de um pátio confere o veículo dele (correção com o registro lido) e a fila só traz o pátio dele.
    const yardCheck = await service.register(yardActor, mine, confirmed("2026-06-14", { expected_check_id: registered.id, note: "conferente do pátio" }));
    assert.equal(yardCheck.status, "confirmed");
    const yardPage = await service.queue(yardActor, {});
    assert.deepEqual(yardPage.data.map((row) => row.processId), [mine], "a fila do pátio só tem o veículo do pátio dele");

    // Concessão trocada entre o portão e a trava: quem decide é a releitura sob a trava. Dentro do pátio, confere;
    // fora dele, o mesmo 404 e nada é gravado.
    for (const [yard, denied] of [[own.yards[1], true], [own.yards[0], false]] as const) {
      const userId = await createUser(own.tenantId, { scope_type: "ORGANIZATION" });
      const target = await seed();
      const real = new RlsUserAccessScopeRepository(role.client);
      const revoked = buildService({ accessScopes: { listByUserForTenant: async (user, tenant) => {
        const rows = await real.listByUserForTenant(user, tenant);
        await admin.userAccessScope.updateMany({ where: { user_id: userId }, data: { scope_type: "YARD", yard_id: yard } });
        return rows;
      } } });
      if (denied) {
        await assert.rejects(revoked.register(actorOf(own.tenantId, userId), target, confirmed("2026-06-14")), reasonIs("process_not_found"));
        assert.equal((await checks(target)).length, 0);
      } else {
        assert.equal((await revoked.register(actorOf(own.tenantId, userId), target, confirmed("2026-06-14"))).status, "confirmed");
        assert.equal((await checks(target)).length, 1);
      }
    }

    const page = await service.queue(other.actor, {});
    assert.deepEqual(page.data.map((row) => row.processId), [foreign], "a fila só tem o que é da organização");
  });

  test("registro db: correcao estorna e relanca", async () => {
    const processId = await seedUnpaid();
    const first = await service.register(own.actor, processId, confirmed("2026-06-14"));
    assert.deepEqual(await erp(processId), { days: ["15", "16", "17", "18", "19"], total: "225.00" });
    const second = await service.register(own.actor, processId, confirmed("2026-06-16", { expected_check_id: first.id, note: "recibo novo" }));
    assert.deepEqual(second.effect, { reversedDailies: 2, postedDailies: 0, postingBlocked: false });
    assert.deepEqual(await erp(processId), { days: ["17", "18", "19"], total: "135.00" });
    // O texto é contrato: a quitação distingue por ele o estorno automático da dispensa manual.
    const reversals = (await lines(processId)).filter((line) => line.kind === "ADJUSTMENT").map((line) => line.description);
    assert.deepEqual(reversals, Array(2).fill("Estorno: diária já cobrada pelo sistema antigo"));
    const third = await service.register(own.actor, processId, confirmed("2026-06-12", { expected_check_id: second.id, note: "recibo errado" }));
    assert.deepEqual(third.effect, { reversedDailies: 0, postedDailies: 4, postingBlocked: false });
    assert.deepEqual(await erp(processId), { days: ["13", "14", "15", "16", "17", "18", "19"], total: "315.00" });
    const fourth = await service.register(own.actor, processId, confirmed(null, { expected_check_id: third.id, note: "nada cobrado" }));
    assert.equal(fourth.effect.postedDailies, 3);
    assert.deepEqual(await erp(processId), { days: ["10", "11", "12", "13", "14", "15", "16", "17", "18", "19"], total: "450.00" });

    // Dia 13 já pago no ERP: o antigo não pode passar a cobri-lo. Nada muda, e a conferência vigente continua valendo.
    const paid = (await lines(processId)).filter((line) => line.kind === "DAILY" && line.settled_at === null && dayOf(line) === "13");
    await settle(processId, paid.map((line) => line.id));
    const untouched = await snapshot(processId);
    await assert.rejects(
      service.register(own.actor, processId, confirmed("2026-06-14", { expected_check_id: fourth.id, note: "recibo" })),
      (error: Refusal) => error.reason === "legacy_billed_period_days_settled" && error.nextStep === "manual_refund" && String(error.days) === "2026-06-13",
    );
    assert.equal(await snapshot(processId), untouched);
    // O dia pago no ERP não é cobrado de novo por uma correção que não o alcança.
    await service.register(own.actor, processId, confirmed("2026-06-12", { expected_check_id: fourth.id, note: "até 12" }));
    assert.deepEqual(await erp(processId), { days: ["13", "14", "15", "16", "17", "18", "19"], total: "315.00" });
  });

  test("registro db: dois registros simultaneos gravam um", async () => {
    const processId = await seed();
    const body = confirmed("2026-06-14", posted([removal, { kind: "ADDITIONAL", description: "Taxa de chave", amount: "30" }]));
    const results = await behindLock(processId, 2, () => Promise.allSettled([service.register(own.actor, processId, body), service.register(own.actor, processId, body)]));
    assert.deepEqual(results.map((result) => result.status).sort(), ["fulfilled", "rejected"]);
    const refused = results.find((result) => result.status === "rejected") as PromiseRejectedResult;
    assert.equal((refused.reason as Refusal).reason, "legacy_billed_period_changed");
    assert.deepEqual([(await checks(processId)).length, (await audits(processId)).length], [1, 1]);
    const others = (await lines(processId)).filter((line) => line.kind !== "DAILY").map((line) => [line.kind, Number(line.total_amount)]);
    assert.deepEqual(others, [["ADDITIONAL", 30], ["REMOVAL", 150]]);
    assert.equal((await erp(processId)).total, "405.00", "5 diárias, um reboque e uma taxa");

    // "Divergente" e abertura da liberação ao mesmo tempo: nunca fica liberação aberta com a última conferência divergente.
    for (const releaseFirst of [true, false]) {
      const racing = await seedUnpaid();
      const first = await service.register(own.actor, racing, confirmed("2026-06-14"));
      const divergent = (): Promise<unknown> => service.register(own.actor, racing, { status: "divergent", expected_check_id: first.id, note: "não bate" });
      const start = (): Promise<unknown> => new RlsPrismaReleaseRepository(role.client).startReleaseAtomic({
        tenantId: own.tenantId, processId: racing, expectedFrom: "ACTIVE_CUSTODY", kind: "STANDARD", requirements: [], occurredAt: NOW,
        chargeBasis: { expectedDailyCount: 5, enteredAt: ENTRY, frozenAt: NOW },
      });
      const outcome = await behindLock(racing, 2, () => Promise.allSettled(releaseFirst ? [start(), divergent()] : [divergent(), start()]));
      const reasons = outcome.flatMap((result) => (result.status === "rejected" ? [(result.reason as Refusal).reason ?? String(result.reason)] : []));
      assert.equal(reasons.length, 1, `só um vence: ${reasons}`);
      assert.ok(["legacy_billed_period_unconfirmed", "legacy_billed_period_release_active"].includes(reasons[0]!), reasons[0]);
      const { status } = await admin.impoundProcess.findUniqueOrThrow({ where: { id: racing } });
      assert.equal(status === "RELEASE_IN_PROGRESS", (await checks(racing)).at(-1)?.status === "confirmed");
    }
  });

  test("registro db: auditoria na mesma transacao e motivo", async () => {
    const processId = await seed();
    const run = (client: PrismaClient, failAudit: boolean) => client.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT set_config('app.current_tenant_id', ${own.tenantId}, true)`;
      const guarded = new Proxy(tx, { get: (target, key) => {
        if (key !== "auditLog" || !failAudit) return (target as unknown as Record<PropertyKey, unknown>)[key];
        return { create: async (args: Prisma.AuditLogCreateArgs) => {
          if (args.data.action.startsWith("release.")) throw new Error("auditoria fora");
          return target.auditLog.create(args);
        } };
      } });
      return registerLegacyCheckInTx(guarded, {
        ...parseLegacyCheckBody(confirmed("2026-06-14", { note: "conferido no balcão", ...posted([removal]) })),
        tenantId: own.tenantId, processId, actor: own.actor, now: NOW,
      });
    });
    const untouched = await snapshot(processId);
    await assert.rejects(run(role.client, true), /auditoria fora/);
    assert.equal(await snapshot(processId), untouched, "sem auditoria, nem o registro nem a cobrança ficam");

    const first = await run(role.client, false);
    const removalId = (await lines(processId))[0]!.id;
    const [row] = await audits(processId);
    assert.deepEqual([row!.tenant_id, row!.actor_user_id, row!.entity_id, row!.action], [own.tenantId, own.userId, first.id, "release.legacy_billed_period.registered"]);
    assert.deepEqual(row!.metadata, {
      processId, status: "confirmed", previousStatus: null, legacyBilledThrough: "2026-06-14", previousLegacyBilledThrough: null, prepaid: false,
      otherCharges: "posted", otherChargeIds: [removalId], reversedDailies: 0,
    });
    assert.equal((await checks(processId))[0]!.note, "conferido no balcão");
    await assert.rejects(service.register(own.actor, processId, { status: "divergent", expected_check_id: first.id }), reasonIs("note_required"));
    await assert.rejects(service.register(own.actor, processId, confirmed("2026-06-13", { expected_check_id: first.id })), reasonIs("note_required"));
    assert.equal((await checks(processId)).length, 1);
  });

  test("registro db: outras cobrancas do antigo", async () => {
    const processId = await seed();
    const first = await service.register(own.actor, processId, confirmed("2026-06-14", posted([removal])));
    assert.equal((await erp(processId)).total, "375.00");
    // Repetir o envio não cria outra cobrança.
    await assert.rejects(service.register(own.actor, processId, confirmed("2026-06-14", posted([removal]))), reasonIs("legacy_billed_period_changed"));
    // Corrigir a data digitando o mesmo reboque, como reboque ou como adicional, também não.
    const correction = { expected_check_id: first.id, note: "data errada" };
    const correct = (other: Record<string, unknown>) => service.register(own.actor, processId, confirmed("2026-06-13", { ...correction, ...other }));
    await assert.rejects(correct(posted([removal])), reasonIs("removal_already_charged"));
    await assert.rejects(correct(posted([{ ...removal, kind: "ADDITIONAL" }])), reasonIs("legacy_other_charge_already_posted"));
    // De "há" para "nenhuma" com a cobrança em pé.
    await assert.rejects(correct({}), reasonIs("legacy_other_charges_still_open"));
    // Diária e cobrança que não é deste processo não valem como "já lançada".
    const daily = (await lines(processId)).find((line) => line.kind === "DAILY")!.id;
    for (const id of [daily, randomUUID()]) await assert.rejects(correct(posted([], [id])), reasonIs("existing_charge_invalid"));
    assert.deepEqual([(await checks(processId)).length, (await erp(processId)).total], [1, "375.00"], "nenhuma recusa grava");
    const removalId = (await lines(processId)).find((line) => line.kind === "REMOVAL")!.id;
    await correct(posted([], [removalId]));
    assert.deepEqual((await checks(processId)).at(-1)!.other_charge_ids, [removalId]);
    assert.equal((await erp(processId)).total, "420.00", "6 diárias e o mesmo reboque");

    await assert.rejects(leave(processId), reasonIs("release_debts_unsettled"), "o reboque devido segura a saída");
    await settle(processId);
    assert.equal(await leave(processId), "COMPLETED");

    // Reboque estornado: a mensagem diz o caminho, e o caminho funciona.
    const reversed = await seed();
    const charged = await service.register(own.actor, reversed, confirmed("2026-06-14", posted([removal])));
    await repo.createManualCharge({
      tenantId: own.tenantId, processId: reversed, kind: "ADJUSTMENT", quantity: "1.00", unitAmount: "150.00", totalAmount: "-150.00", currency: "BRL",
      adjustmentOfChargeId: (await lines(reversed)).find((line) => line.kind === "REMOVAL")!.id, actorId: own.userId, occurredAt: NOW,
    });
    const again = { expected_check_id: charged.id, note: "relançar" };
    await assert.rejects(
      service.register(own.actor, reversed, confirmed("2026-06-14", { ...again, ...posted([removal]) })),
      (error: Refusal) => error.reason === "removal_already_charged" && /adicional.*Reboque/.test(error.message),
    );
    await service.register(own.actor, reversed, confirmed("2026-06-14", { ...again, ...posted([{ ...removal, kind: "ADDITIONAL" }]) }));
    assert.equal((await erp(reversed)).total, "375.00");

    // A carga dos itens antigos pergunta aqui se o processo já foi respondido.
    const answered = (id: string) => role.client.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT set_config('app.current_tenant_id', ${own.tenantId}, true)`;
      return legacyOtherChargesAnsweredTx(tx, own.tenantId, id);
    });
    assert.deepEqual([await answered(processId), await answered(await seed())], [true, false]);
  });

  test("registro db: catalogo usa preço da entrada e rollback de todos os itens", async () => {
    const org = await createOrg();
    const foreignService = await admin.serviceCatalog.create({ data: { tenant_id: other.tenantId, name: "Serviço externo" } });
    const serviceItem = await admin.serviceCatalog.create({ data: {
      tenant_id: org.tenantId, name: "Distância", free_allowance: 1, quantity_cap: 3,
    } });
    const tow = await admin.serviceCatalog.create({ data: { tenant_id: org.tenantId, name: "Remoção", custody_profile_id: org.profileId } });
    const branch = await admin.branch.create({ data: { tenant_id: org.tenantId, name: "Filial de entrada", code: "entrada" } });
    const destinationBranch = await admin.branch.create({ data: { tenant_id: org.tenantId, name: "Filial de destino", code: "destino" } });
    await admin.yard.update({ where: { id: org.yards[0] }, data: { branch_id: branch.id } });
    await admin.yard.update({ where: { id: org.yards[1] }, data: { branch_id: destinationBranch.id } });
    const oldTable = await admin.priceTable.create({ data: {
      tenant_id: org.tenantId, name: "Tabela na entrada", branch_id: branch.id, status: "published", valid_from: new Date("2026-06-01T00:00:00Z"), valid_to: new Date("2026-06-15T00:00:00Z"),
    } });
    const newTable = await admin.priceTable.create({ data: {
      tenant_id: org.tenantId, name: "Tabela posterior", branch_id: branch.id, status: "published", valid_from: new Date("2026-06-16T00:00:00Z"),
    } });
    const oldTariff = await admin.tariff.create({ data: { tenant_id: org.tenantId, price_table_id: oldTable.id, service_catalog_id: serviceItem.id, unit_price: "45.00", billing_mode: "DISTANCE", origin: "test" } });
    const towTariff = await admin.tariff.create({ data: { tenant_id: org.tenantId, price_table_id: oldTable.id, service_catalog_id: tow.id, unit_price: "20.00", billing_mode: "UNIT", origin: "test" } });
    await admin.tariff.create({ data: { tenant_id: org.tenantId, price_table_id: newTable.id, service_catalog_id: serviceItem.id, unit_price: "90.00", billing_mode: "DISTANCE", origin: "test" } });
    const destinationTable = await admin.priceTable.create({ data: { tenant_id: org.tenantId, name: "Tabela do destino", branch_id: destinationBranch.id, status: "published", valid_from: new Date("2026-06-01T00:00:00Z") } });
    await admin.tariff.create({ data: { tenant_id: org.tenantId, price_table_id: destinationTable.id, service_catalog_id: serviceItem.id, unit_price: "70.00", billing_mode: "DISTANCE", origin: "test" } });
    const yardUser = await createUser(org.tenantId, { scope_type: "YARD", yard_id: org.yards[1] });
    const actor = { ...actorOf(org.tenantId, yardUser), permissions: ["charging:settle", "release:process"] } as ChargeActorContext;
    const api = buildService({ accrueProcess: async () => ({ examined: true, accrued: 0, errors: 0 }) });
    const processId = await seedUnpaid(org);
    // Recebimento de troca A→B: a filial atual é B, mas a tarifa continua a da entrada em A.
    const area = await admin.yardArea.create({ data: { tenant_id: org.tenantId, yard_id: org.yards[1], kind: "BLOCK", name: "Área destino" } });
    const spot = await admin.yardSpot.create({ data: { tenant_id: org.tenantId, area_id: area.id, code: "A1" } });
    const document = await admin.attachment.create({ data: { tenant_id: org.tenantId, entity_type: "impound_process", entity_id: processId, file_url: "documento", metadata: {} } });
    await admin.yardTransfer.create({ data: { tenant_id: org.tenantId, process_id: processId, from_yard_id: org.yards[0], to_yard_id: org.yards[1], to_spot_id: spot.id, status: "RECEIVED", authorization_document_id: document.id, authorization_document_kind: "RELEASE_DOCUMENT", authorization_reference: "autorização", created_by: org.userId, closed_by: org.userId, closed_at: new Date("2026-06-12T12:00:00Z"), plate_confirmed: true } });
    await admin.impoundProcess.update({ where: { id: processId }, data: { yard_id: org.yards[1] } });
    const item = { service_catalog_id: serviceItem.id, quantity: "5", seen_unit_price_cents: 4500 };
    const mixedProcess = await seedUnpaid(org);
    const manual = { kind: "ADDITIONAL", description: "  DISTANCIA  ", amount: "90.00" };
    const mixedBefore = await snapshot(mixedProcess);
    for (const items of [[manual, item], [item, manual], [manual, { ...manual, description: "Distância" }]]) {
      await assert.rejects(api.register(org.actor, mixedProcess, confirmed("2026-06-14", posted(items))), (error: Refusal) => error.statusCode === 422);
      assert.equal(await snapshot(mixedProcess), mixedBefore);
    }
    const manualProcess = await seedUnpaid(org);
    const manualCheck = await api.register(org.actor, manualProcess, confirmed("2026-06-14", posted([manual])));
    const manualBefore = await snapshot(manualProcess);
    await assert.rejects(api.register(org.actor, manualProcess, confirmed("2026-06-14", { ...posted([item]), expected_check_id: manualCheck.id, note: "revisão" })), (error: Refusal) => error.statusCode === 422);
    assert.equal(await snapshot(manualProcess), manualBefore);
    const catalogProcess = await seedUnpaid(org);
    const catalogCheck = await api.register(org.actor, catalogProcess, confirmed("2026-06-14", posted([item])));
    const catalogBefore = await snapshot(catalogProcess);
    await assert.rejects(api.register(org.actor, catalogProcess, confirmed("2026-06-14", { ...posted([manual]), expected_check_id: catalogCheck.id, note: "revisão" })), (error: Refusal) => error.statusCode === 422);
    assert.equal(await snapshot(catalogProcess), catalogBefore);
    const before = await snapshot(processId);
    await assert.rejects(api.register(actor, processId, confirmed("2026-06-14", posted([item, { ...item, service_catalog_id: foreignService.id }]))), (error: Refusal) => error.statusCode === 404 && error.reason === "service_not_found");
    assert.equal(await snapshot(processId), before, "o primeiro lançamento também é desfeito");
    await assert.rejects(api.register(actor, processId, confirmed("2026-06-14", posted([{ ...item, seen_unit_price_cents: 7000 }]))), (error: Refusal & { currentUnitPriceCents?: number }) => error.statusCode === 409 && error.currentUnitPriceCents === 4500);
    assert.equal(await snapshot(processId), before);
    const registered = await api.register(actor, processId, confirmed("2026-06-14", posted([item])));
    const line = (await lines(processId)).find((row) => row.service_catalog_id === serviceItem.id)!;
    assert.ok(line);
    assert.deepEqual([line.kind, line.tariff_id, line.billing_mode, line.informed_quantity?.toString(), line.quantity.toString(), line.unit_amount.toString(), line.total_amount.toString(), line.created_by],
      ["ADDITIONAL", oldTariff.id, "DISTANCE", "5", "3", "45", "135", yardUser]);
    assert.deepEqual((await checks(processId))[0]!.other_charge_ids, [line.id]);
    assert.equal(registered.status, "confirmed");
    const afterFirst = await snapshot(processId);
    await assert.rejects(api.register(actor, processId, confirmed("2026-06-14", { ...posted([{ ...item, quantity: "6" }]), expected_check_id: registered.id, note: "corrigir quantidade" })),
      (error: Refusal & { existingChargeId?: string }) => error.statusCode === 409 && error.reason === "legacy_catalog_charge_already_posted" && error.existingChargeId === line.id);
    assert.equal(await snapshot(processId), afterFirst, "nem cobrança nem conferência ou auditoria adicionais");
    await api.register(actor, processId, confirmed("2026-06-14", { ...posted([], [line.id]), expected_check_id: registered.id, note: "preservar o item" }));
    assert.equal((await lines(processId)).filter((row) => row.service_catalog_id === serviceItem.id).length, 1);
    const towProcess = await seedUnpaid(org);
    await api.register(org.actor, towProcess, confirmed("2026-06-14", posted([{ service_catalog_id: tow.id, quantity: "1", seen_unit_price_cents: 2000 }])));
    const towLine = (await lines(towProcess)).find((row) => row.service_catalog_id === tow.id)!;
    assert.deepEqual([towLine.kind, towLine.tariff_id, towLine.total_amount.toString()], ["REMOVAL", towTariff.id, "20"]);

    // O mesmo serviço de R$ 90,00 não pode virar duas cobranças ao corrigir a conferência.
    const uncapped = await admin.serviceCatalog.create({ data: { tenant_id: org.tenantId, name: "Sem franquia" } });
    await admin.tariff.create({ data: { tenant_id: org.tenantId, price_table_id: oldTable.id, service_catalog_id: uncapped.id, unit_price: "45.00", billing_mode: "DISTANCE", origin: "test" } });
    const duplicateProcess = await seedUnpaid(org);
    const uncappedItem = { service_catalog_id: uncapped.id, quantity: "2", seen_unit_price_cents: 4500 };
    const first = await api.register(org.actor, duplicateProcess, confirmed("2026-06-14", posted([uncappedItem])));
    const original = (await lines(duplicateProcess)).find((row) => row.service_catalog_id === uncapped.id)!;
    assert.equal(original.total_amount.toString(), "90");
    const duplicateBefore = await snapshot(duplicateProcess);
    for (const quantity of ["2", "3"]) {
      await assert.rejects(api.register(org.actor, duplicateProcess, confirmed("2026-06-14", { ...posted([{ ...uncappedItem, quantity }]), expected_check_id: first.id, note: "revisão" })),
        (error: Refusal & { existingChargeId?: string }) => error.statusCode === 409 && error.reason === "legacy_catalog_charge_already_posted" && error.existingChargeId === original.id);
      assert.equal(await snapshot(duplicateProcess), duplicateBefore);
    }
    assert.deepEqual((await lines(duplicateProcess)).filter((row) => row.service_catalog_id === uncapped.id).map((row) => row.total_amount.toString()), ["90"]);

    // O total ultrapassa DECIMAL(12,2), embora a quantidade caiba nessa coluna.
    const oversizedProcess = await seedUnpaid(org);
    const oversizedBefore = await snapshot(oversizedProcess);
    await assert.rejects(api.register(org.actor, oversizedProcess, confirmed("2026-06-14", posted([{ ...uncappedItem, quantity: "9999999999.99" }]))),
      (error: Refusal) => error.statusCode === 422 && error.reason === "item_total_out_of_range");
    assert.equal(await snapshot(oversizedProcess), oversizedBefore);

    // O UPDATE fica aberto antes da resolução: a leitura enxerga 45, a trava espera e a releitura enxerga 80.
    const raceProcess = await seedUnpaid(org);
    const raceBefore = await snapshot(raceProcess);
    const monitor = new pg.Client({ connectionString: url });
    await monitor.connect();
    let operation: ReturnType<typeof api.register> | undefined;
    try {
      await withTenantRlsBudget(role.client, org.tenantId, { maxWait: 5_000, timeout: 25_000 }, async (writer) => {
        const edited = await new PrismaTariffRepository(writer).update({ tenantId: org.tenantId, tariffId: oldTariff.id, unitPrice: 80 });
        assert.equal(edited?.unitPrice, 80);
        operation = api.register(org.actor, raceProcess, confirmed("2026-06-14", posted([item])));
        operation.catch(() => undefined);
        let blocked = 0;
        for (let attempt = 0; attempt < 5000 && blocked === 0; attempt++) {
          const result = await monitor.query("SELECT count(*)::int AS n FROM pg_stat_activity WHERE application_name = $1 AND cardinality(pg_blocking_pids(pid)) > 0 AND query LIKE 'SELECT pg_advisory_xact_lock_shared%'", [APP]);
          blocked = Number(result.rows[0].n);
          await new Promise(setImmediate);
        }
        assert.equal(blocked, 1, "lançamento deve esperar a edição da tarifa");
      });
      assert.ok(operation);
      await assert.rejects(operation, (error: Refusal & { currentUnitPriceCents?: number }) => error.statusCode === 409 && error.reason === "catalog_price_changed" && error.currentUnitPriceCents === 8000);
      assert.equal(await snapshot(raceProcess), raceBefore);
    } finally {
      await monitor.end();
      await operation?.catch(() => undefined);
    }
  });

  test("registro db: corrige estorna quita e sai", async () => {
    const processId = await seedUnpaid();
    const first = await service.register(own.actor, processId, confirmed("2026-06-14"));
    const second = await service.register(own.actor, processId, confirmed("2026-06-16", { expected_check_id: first.id, note: "recibo novo" }));
    const zeroed = (await lines(processId)).filter((line) => line.settlement_note === "estornada na conferência");
    assert.deepEqual(zeroed.map(dayOf), ["15", "16"]);
    // Só o que é devido se paga: as estornadas já estão carimbadas e não pedem ato de R$ 0,00.
    const net = await erp(processId);
    await settle(processId, (await lines(processId)).filter((line) => line.kind === "DAILY" && net.days.includes(dayOf(line))).map((line) => line.id));
    assert.equal(await leave(processId), "COMPLETED");
    assert.equal((await erp(processId)).total, "135.00");
    await assert.rejects(service.register(own.actor, processId, confirmed("2026-06-12", { expected_check_id: second.id, note: "tarde" })), reasonIs("legacy_billed_period_release_active"));

    // Linha zerada e carimbada não vira "dia já pago" na correção seguinte.
    const again = await seedUnpaid();
    let last = await service.register(own.actor, again, confirmed("2026-06-14"));
    for (const day of ["16", "12", "17"]) last = await service.register(own.actor, again, confirmed(`2026-06-${day}`, { expected_check_id: last.id, note: `até ${day}` }));
    assert.deepEqual(await erp(again), { days: ["18", "19"], total: "90.00" });

    // Pagou os mesmos dias nos dois sistemas: a correção para, e a saída não fica presa.
    const twice = await seedUnpaid();
    const current = await service.register(own.actor, twice, confirmed("2026-06-14"));
    await settle(twice);
    await assert.rejects(
      service.register(own.actor, twice, confirmed("2026-06-16", { expected_check_id: current.id, note: "outro recibo" })),
      (error: Refusal) => String(error.days) === "2026-06-15,2026-06-16" && error.nextStep === "manual_refund",
    );
    assert.equal(await leave(twice), "COMPLETED");
  });

  test("registro db: data de pagamento da fila sai do registro certo da organizacao", async () => {
    const org = await createOrg();
    const neighbour = await createOrg();
    const record = async (owner: Org, key: string, paidOn: string, importedAt: string, table = "veiculos") => (await admin.historicalRecord.create({ data: {
      tenant_id: owner.tenantId, source_system: "patio_legacy", source_table: table, source_key: key, record_class: "work", period_state: "historical",
      payload: { ve_data_pagto: paidOn }, payload_schema_version: `${table}@1`, import_batch_id: owner.batchId, imported_at: new Date(importedAt),
    } })).id;
    const map = (owner: Org, key: string, processId: string) => admin.legacyRecordMap.create({ data: {
      tenant_id: owner.tenantId, source_system: "patio_legacy", source_table: "veiculos", source_key: key, source_key_normalized: key,
      target_model: "ImpoundProcess", target_id: processId, relation_type: "1:1", import_batch_id: owner.batchId,
    } });
    const link = (owner: Org, recordId: string, processId: string) => admin.historicalLink.create({ data: {
      tenant_id: owner.tenantId, historical_record_id: recordId, target_entity_type: "impound_process", target_entity_id: processId,
      relation: "promoted_to_work", match_confidence: "exact", import_batch_id: owner.batchId,
    } });
    const OLD = "2026-12-01T00:00:00Z";
    const NEW = "2036-12-02T00:00:00Z"; // depois do registro que o seed cria agora

    const plain = await seed(org); // só o registro do seed: 2026-06-15
    const remapped = await seed(org); // dois mapas: vale o registro importado por último
    await record(org, "novo", "2026-07-01", NEW);
    await map(org, "novo", remapped);
    const both = await seed(org); // mapa e vínculo do arquivo: também vale o mais novo
    await link(org, await record(org, "vinculo", "2026-07-02", NEW), both);
    const stale = await seed(org); // registro mais velho, ou de outra tabela do antigo, não muda nada
    await record(org, "velho", "2026-01-01", OLD);
    await map(org, "velho", stale);
    await link(org, await record(org, "conta", "2026-08-08", NEW, "contas"), stale);
    // A vizinha tem a mesma chave de origem e aponta para os processos daqui, com registros mais novos: nada dela entra.
    await record(neighbour, "novo", "2020-01-01", "2037-01-01T00:00:00Z");
    await record(org, "da-vizinha", "2020-01-02", "2037-01-01T00:00:00Z"); // aqui, sem mapa daqui
    await map(neighbour, "da-vizinha", plain);
    await link(neighbour, await record(neighbour, "da-vizinha", "2020-01-03", "2037-01-01T00:00:00Z"), plain);

    const expected = { [plain]: "2026-06-15", [remapped]: "2026-07-01", [both]: "2026-07-02", [stale]: "2026-06-15" };
    // Com o papel sem contorno de RLS, e com o dono do banco: o filtro de organização está na consulta, não só na política.
    for (const client of [role.client, admin]) {
      const direct = new RlsPrismaLegacyCheckRepository(client);
      const queue = await direct.queue(org.actor, { limit: 50, offset: 0 });
      assert.deepEqual(Object.fromEntries(queue.rows.map((row) => [row.processId, row.legacyPaidOn])), expected);
      assert.deepEqual([queue.rows.length, queue.total, queue.counts.pending], [4, 4, 4], "uma linha por veículo, mesmo com dois registros");
      for (const [processId, paidOn] of Object.entries(expected)) assert.equal((await direct.review(org.actor, processId)).legacy.paidOn, paidOn);
    }
  });

  test("registro db: fila e revisao", async () => {
    const org = await createOrg();
    const pending = await seed(org);
    const unanswered = await seed(org, { yard: 1 });
    await admin.legacyBilledPeriodCheck.create({ data: { tenant_id: org.tenantId, impound_process_id: unanswered, status: "confirmed", checked_by: org.userId } });
    const done = await seed(org);
    await service.register(org.actor, done, confirmed("2026-06-14"));
    const divergent = await seed(org);
    await service.register(org.actor, divergent, { status: "divergent", expected_check_id: null, note: "parcial" });
    const promoted = await seed(org, { promoted: true });
    const gone = await seed(org);
    await admin.impoundProcess.update({ where: { id: gone }, data: { status: "RELEASED" } });

    const page = await service.queue(org.actor, {});
    assert.deepEqual(page.meta, {
      total: 5, limit: 50, offset: 0, counts: { pending: 3, divergent: 1, confirmed: 1, promoted: 0 },
      pendingByYard: [{ yardId: org.yards[0], yardName: "Pátio A", count: 2 }, { yardId: org.yards[1], yardName: "Pátio B", count: 1 }],
    });
    assert.deepEqual(Object.fromEntries(page.data.map((row) => [row.processId, row.status])), {
      [pending]: "pending", [unanswered]: "pending", [done]: "confirmed", [divergent]: "divergent", [promoted]: "pending",
    });
    assert.deepEqual([...new Set(page.data.map((row) => row.legacyPaidOn))], ["2026-06-15"], "a data vem do mapa e do vínculo do arquivo");
    assert.equal(/98765|tenant|source_key/.test(JSON.stringify(page)), false, "nem o valor do leilão nem chave interna");
    const only = await service.queue(org.actor, { status: "pending", yard_id: org.yards[1] });
    assert.deepEqual([only.data.map((row) => row.processId), only.meta.total, only.meta.counts.divergent], [[unanswered], 1, 1]);
    const plate = page.data.find((row) => row.processId === done)!.plate!;
    assert.deepEqual((await service.queue(org.actor, { q: plate.toLowerCase() })).data.map((row) => row.processId), [done]);
    assert.equal((await service.queue(org.actor, { q: "%" })).data.length, 0, "curinga é texto");
    assert.equal((await service.queue(org.actor, { limit: "2", offset: "4" })).data.length, 1);
    const emptyPage = await service.queue(org.actor, { limit: "2", offset: "5" });
    assert.deepEqual(emptyPage, { data: [], meta: { ...page.meta, limit: 2, offset: 5 } });

    const review = await service.review(org.actor, done, "2026-06-16");
    assert.deepEqual([review.status, review.blockedReason, review.legacy], ["confirmed", null, { paidOn: "2026-06-15", paidOnIssue: null, items: null }]);
    assert.deepEqual([review.history.length, review.current?.legacyBilledThrough, review.current?.checkedBy], [1, "2026-06-14", "Quem confere"]);
    assert.deepEqual([review.effect?.firstErpDay, review.effect?.dailyCount, review.effect?.total, review.effect?.reversedDailies], ["2026-06-17", 3, "135.00", 0], "pagou no antigo: nenhuma diária foi lançada");
    assert.equal(JSON.stringify(review).includes("98765"), false);
    const archived = await service.review(org.actor, promoted, undefined);
    assert.equal(archived.blockedReason, null);
    assert.equal(archived.legacy.paidOn, "2026-06-15");
    await service.register(org.actor, promoted, confirmed("2026-06-14"));
    assert.equal((await checks(promoted)).length, 1);
  });
}
