import "dotenv/config";

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test, { after, before } from "node:test";
import type { Prisma, PrismaClient } from "@prisma/client";
import pg from "pg";

import { createPrismaClient } from "../src/database/pg-connection.js";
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
import { createEphemeralRole, type EphemeralRole } from "./helpers/auth-identity-fixture.js";
import { insertFilialSql } from "./helpers/yard-branch-seed.js";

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
    tenantId, userId, roles: ["manager"], permissions: ["charging:settle", "charging:create", "release:process", "legacy_archive:read_financial"],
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
    const yard = async (name: string) => (await admin.yard.create({ data: { tenant_id: tenantId, branch_id: await insertFilialSql(admin, tenantId), name, address: "Endereço" } })).id;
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

  test("sugestao db: so a pessoa grava e o resumo e conferido", async () => {
    const processId = await seedUnpaid();
    const map = await admin.legacyRecordMap.findFirstOrThrow({ where: {
      tenant_id: own.tenantId, target_model: "ImpoundProcess", target_id: processId, source_table: "veiculos",
    } });
    const item = { kind: null, kindReason: "source_unspecified", description: "Reboque", quantity: "1", unitAmount: "164.00", amount: "164.00" };
    const evidence = await admin.historicalRecord.create({ data: {
      tenant_id: own.tenantId, source_system: "patio_legacy", source_table: "conferencia_evidencia", source_key: map.source_key,
      record_class: "historical", period_state: "open", payload_schema_version: "conferencia_evidencia@1", import_batch_id: own.batchId,
      integrity_sha256: "a".repeat(64), payload: { signals: [], frozenUnpaid: false, openCharge: false, items: [item] },
    } });
    const beforeReview = await snapshot(processId);
    const review = await service.review(own.actor, processId, undefined);
    assert.equal(await snapshot(processId), beforeReview, "a revisão não grava cobranças, registros nem auditorias");
    assert.equal(review.evidence?.hash, "a".repeat(64));
    assert.deepEqual(review.evidence?.items, [item]);
    assert.equal(review.suggestion, "person", "tipo sem fonte exige decisão manual");
    const noFinancial = { ...own.actor, permissions: own.actor.permissions.filter((permission) => permission !== "legacy_archive:read_financial") };
    const limited = await service.review(noFinancial, processId, undefined);
    assert.equal(limited.evidence, null);
    assert.equal(limited.suggestion, "person");
    const yardUser = await createUser(own.tenantId, { scope_type: "YARD", yard_id: own.yards[0] });
    const yardReview = await service.review(actorOf(own.tenantId, yardUser), processId, undefined);
    assert.equal(yardReview.evidence, null);
    await assert.rejects(service.register(noFinancial, processId, confirmed(null, { evidence_hash: "a".repeat(64) })),
      (error: Refusal) => error.statusCode === 403 && error.reason === "financial_permission_required");
    assert.equal(await snapshot(processId), beforeReview);

    await admin.historicalRecord.update({ where: { id: evidence.id }, data: { integrity_sha256: "b".repeat(64) } });
    const stale = confirmed(null, { evidence_hash: review.evidence!.hash, ...posted([{ kind: "REMOVAL", description: "Reboque", amount: "164.00" }]) });
    await assert.rejects(service.register(own.actor, processId, stale), (error: Refusal) =>
      error.statusCode === 409 && error.reason === "legacy_billed_period_evidence_changed");
    assert.equal(await snapshot(processId), beforeReview, "recusa não grava nada");
    const refreshed = await service.review(own.actor, processId, undefined);
    assert.equal(refreshed.evidence?.hash, "b".repeat(64));
    const saved = await service.register(own.actor, processId, { ...stale, evidence_hash: refreshed.evidence!.hash });
    assert.equal(saved.status, "confirmed");
    const removals = (await lines(processId)).filter((line) => line.kind === "REMOVAL");
    assert.equal(removals.length, 1);
    assert.equal(removals[0]!.total_amount.toString(), "164");
    assert.equal((await checks(processId)).length, 1);
    const otherOpen = (await lines(processId)).filter((line) => line.kind !== "REMOVAL" && line.settled_at === null);
    if (otherOpen.length > 0) await settle(processId, otherOpen.map((line) => line.id));
    const beforeLeave = await lines(processId);
    assert.ok(beforeLeave.filter((line) => line.kind !== "REMOVAL").every((line) => line.settled_at !== null));
    assert.equal(beforeLeave.find((line) => line.id === removals[0]!.id)?.settled_at, null);
    await assert.rejects(leave(processId), "não sai com o reboque em aberto");
    await settle(processId, [removals[0]!.id]);
    assert.equal(await leave(processId), "COMPLETED");
  });
}
