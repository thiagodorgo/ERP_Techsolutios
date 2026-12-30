import "dotenv/config";

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test, { after, before } from "node:test";
import type { Request } from "express";

import { PrismaClient, type Prisma } from "@prisma/client";
import { createPgAdapter, createPrismaClient } from "../src/database/pg-connection.js";
import { withTenantRls } from "../src/database/rls.js";
import { RlsPrismaChargeRepository } from "../src/modules/charging/charge-prisma.repository.js";
import { ChargeService } from "../src/modules/charging/charge.service.js";
import type { ChargeActorContext } from "../src/modules/charging/charge.types.js";
import { RlsUserAccessScopeRepository } from "../src/modules/core-saas/repositories/user-access-scope.repository.js";
import { RlsPrismaImpoundRepository } from "../src/modules/impound/impound-prisma.repository.js";
import { ImpoundService } from "../src/modules/impound/impound.service.js";
import { PrismaLegacyImportRepository } from "../src/modules/legacy-import/legacy-import-prisma.repository.js";
import { RlsPrismaLegacyCheckRepository } from "../src/modules/release/legacy-billed-period-check-prisma.repository.js";
import { LegacyBilledPeriodCheckService, type LegacyCheckPorts } from "../src/modules/release/legacy-billed-period-check.service.js";
import { LegacyBilledPeriodCheckController } from "../src/modules/release/release.controller.js";
import { createEphemeralRole, type EphemeralRole } from "./helpers/auth-identity-fixture.js";
import { insertFilialSql } from "./helpers/yard-branch-seed.js";
import { conferenceReload, positiveReceipt, threeDayReceipt, zeroReceipt } from "./helpers/conference-reload-fixture.js";

// B-LEG-M03-CONFERENCIA-PERIODO (F4) — lote no Postgres, em banco só migrado (sem seed de permissão). Tudo é
// semeado aqui, em organizações novas. Reconferir o hash item a item: o que mudou não grava e o resto grava.
const url = process.env.DATABASE_URL;
const ENTRY = new Date("2026-06-10T17:30:00.000Z");
const NOW = new Date("2026-06-20T18:00:00.000Z");
const HASH = "a".repeat(64);

if (!url) {
  test("B-LEG-M03-CONFERENCIA lote db requer DATABASE_URL", { skip: "backend-postgres fornece banco migrado" });
} else {
  const admin = createPrismaClient(url);
  type Org = { tenantId: string; userId: string; yardId: string; profileId: string; calendarProfileId: string; batchId: string; actor: ChargeActorContext };

  let role: EphemeralRole;
  let queueStatement: { readonly sql: string; readonly params: string } | undefined;
  let captureQueueStatement = false;
  let own: Org;
  let charges: ChargeService;
  let service: LegacyBilledPeriodCheckService;

  const actorOf = (tenantId: string, userId: string): ChargeActorContext => ({
    tenantId, userId, roles: ["manager"], permissions: ["charging:settle", "charging:create", "release:process", "legacy_archive:read_financial"],
  });

  async function createOrg(): Promise<Org> {
    const tenantId = randomUUID();
    await admin.tenant.create({ data: { id: tenantId, name: "Conferência lote", slug: `conf-lote-${tenantId.slice(0, 8)}` } });
    const userId = randomUUID();
    await admin.user.create({ data: { id: userId, tenant_id: tenantId, name: "Quem confere", email: `lote-${userId.slice(0, 8)}@example.com` } });
    await admin.userAccessScope.create({ data: { tenant_id: tenantId, user_id: userId, created_by: userId, updated_by: userId, scope_type: "ORGANIZATION" } });
    const catalog = await admin.serviceCatalog.create({ data: { tenant_id: tenantId, name: "Diária" } });
    const profile = await admin.jurisdictionProfile.create({ data: { tenant_id: tenantId, name: "Perfil", scope: "PUBLIC_AGREEMENT", release_requirements: [], daily_service_catalog_id: catalog.id } });
    // O gatilho do regime copia o modelo de diária do PERFIL e descarta o que vier na linha do processo: um perfil por modelo.
    const calendarProfile = await admin.jurisdictionProfile.create({ data: { tenant_id: tenantId, name: "Perfil por data", scope: "PUBLIC_AGREEMENT", daily_model: "CALENDAR", release_requirements: [], daily_service_catalog_id: catalog.id } });
    const branchId = await insertFilialSql(admin, tenantId);
    const yardId = (await admin.yard.create({ data: { tenant_id: tenantId, branch_id: branchId, name: "Pátio", address: "Endereço" } })).id;
    const batchId = (await admin.legacyImportBatch.create({ data: {
      tenant_id: tenantId, source_snapshot: "lote", extractor_version: "1", transformer_version: "1", dictionary_version: "1", scope: "archive",
    } })).id;
    return { tenantId, userId, yardId, profileId: profile.id, calendarProfileId: calendarProfile.id, batchId, actor: actorOf(tenantId, userId) };
  }

  async function seedWithEvidence(
    evidence: Prisma.InputJsonObject | undefined,
    paidOn: string | null = null,
    dailyModel: "ROLLING_24H" | "CALENDAR" = "ROLLING_24H",
    key: string = randomUUID(),
    org = own,
  ): Promise<string> {
    const process = await admin.impoundProcess.create({ data: {
      tenant_id: org.tenantId, profile_id: dailyModel === "CALENDAR" ? org.calendarProfileId : org.profileId, yard_id: org.yardId, origin_authority: "Autoridade",
      vehicle_plate: randomUUID().slice(0, 7).toUpperCase(), vehicle_brand: "Marca", vehicle_model: "Modelo", status: "ACTIVE_CUSTODY", entered_at: ENTRY,
      regime_scope: "PUBLIC_AGREEMENT", regime_owner_notif_days: 10, regime_notice_edict_day: 30, regime_auction_eligible_day: 60,
      regime_auction_edict_business_days: 15, regime_daily_model: dailyModel, regime_daily_cap: "SIX_MONTHS", regime_release_requirements: [],
    } });
    await admin.historicalRecord.create({ data: {
      tenant_id: org.tenantId, source_system: "patio_legacy", source_table: "veiculos", source_key: key, record_class: "work", period_state: "historical",
      payload: { ve_data_pagto: paidOn, ve_valor_pago: "98765.43" }, payload_schema_version: "veiculos@1", import_batch_id: org.batchId,
    } });
    await admin.legacyRecordMap.create({ data: {
      tenant_id: org.tenantId, source_system: "patio_legacy", source_table: "veiculos", source_key: key, source_key_normalized: key,
      target_model: "ImpoundProcess", target_id: process.id, relation_type: "1:1", import_batch_id: org.batchId,
    } });
    if (evidence !== undefined) await admin.historicalRecord.create({ data: {
      tenant_id: org.tenantId, source_system: "patio_legacy", source_table: "conferencia_evidencia", source_key: key,
      record_class: "historical", period_state: "open", payload_schema_version: "conferencia_evidencia@1", import_batch_id: org.batchId,
      integrity_sha256: HASH, payload: evidence,
    } });
    return process.id;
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
    role = await createEphemeralRole(admin, url, (roleUrl) => {
      const client = new PrismaClient({
        adapter: createPgAdapter(`${roleUrl}${roleUrl.includes("?") ? "&" : "?"}application_name=conferencia-lote`),
        log: [{ emit: "event", level: "query" }],
      });
      client.$on("query", (event) => {
        if (captureQueueStatement && event.query.includes("WITH queue_rows AS MATERIALIZED")) {
          queueStatement = { sql: event.query, params: event.params };
        }
      });
      return client;
    });
    charges = new ChargeService(new RlsPrismaChargeRepository(role.client), async () => ({ id: randomUUID(), unitPrice: 45, currency: "BRL" }) as never);
    service = buildService();
  });

  after(async () => {
    try { await role?.drop(); } finally { await admin.$disconnect(); }
  });

  function checkRequest(org: Org, processId: string, body: unknown): Request {
    return { params: { processId }, body, tenantContext: org.actor } as unknown as Request;
  }

  const checks = (processId: string) => admin.legacyBilledPeriodCheck.findMany({ where: { impound_process_id: processId }, orderBy: { seq: "asc" } });
  const chargesOf = (processId: string) => admin.processCharge.findMany({ where: { process_id: processId }, orderBy: { created_at: "asc" } });

  test("lote db: reconfere o hash item a item; um recusado nao derruba os outros", async () => {
    const clean = { signals: [], frozenUnpaid: false, openCharge: false, batchNothingBilled: true, items: [] };
    const good = await seedWithEvidence(clean);
    const stale = await seedWithEvidence(clean);
    const result = await service.batch(own.actor, {
      items: [{ process_id: good, evidence_hash: HASH }, { process_id: stale, evidence_hash: "b".repeat(64) }],
      acknowledged_count: 2,
    });
    const byProcess = Object.fromEntries(result.results.map((row) => [row.processId, row]));
    assert.equal(byProcess[good]!.accepted, true);
    assert.equal(byProcess[good]!.verdict, "nothing_billed");
    assert.equal(byProcess[stale]!.accepted, false);
    assert.equal(byProcess[stale]!.reason, "legacy_billed_period_evidence_changed");
    assert.equal(byProcess[stale]!.statusCode, 409);
    assert.equal((await checks(good)).length, 1, "o item com hash válido gravou");
    assert.equal((await checks(stale)).length, 0, "o item com hash velho NÃO gravou");
  });

  test("J1-01 db: recarga de 61.75 para 61.80 invalida a lista e marca a decisão anterior para revisão", async () => {
    const packageHash = "d".repeat(64);
    const paidOn = "2026-06-15";
    const keys = ["610075", "610080"];
    const openId = await seedWithEvidence(undefined, paidOn, "CALENDAR", keys[0]!);
    const decidedId = await seedWithEvidence(undefined, paidOn, "CALENDAR", keys[1]!);
    const batch = await admin.legacyImportBatch.create({ data: {
      tenant_id: own.tenantId, source_snapshot: packageHash, extractor_version: "1", transformer_version: "1", dictionary_version: "1", scope: "archive",
    } });
    for (const sourceKey of keys) {
      await admin.historicalRecord.update({
        where: { tenant_id_source_table_source_key: { tenant_id: own.tenantId, source_table: "veiculos", source_key: sourceKey } },
        data: {
          import_batch_id: batch.id, payload_schema_version: "veiculos@2",
          payload: { ve_id: sourceKey, ve_empresa: "1", ve_apagado: "N", ve_data_saida: null, ve_data_entrada: "2026-06-10", ve_data_pagto: paidOn },
        },
      });
    }
    const repo = new PrismaLegacyImportRepository(role.client);
    const load = (unit: string, total: string) => {
      const rows = {
        veiculos_itens: keys.map((key) => ({
          vei_id_veic: key, vei_empresa: "1", vei_apagado: "N", vei_selecionado: "S", vei_travado: "S",
          vei_tipo_cobranca: "Diária", vei_inicio: null, vei_final: paidOn, vei_quant_cobrada: "5.00", vei_valunit: unit, vei_valtotal: total,
        })),
        contas: keys.map((key) => ({
          ct_docto: key, ct_empresa: "1", ct_receber_pagar: "R", ct_apagado: "N", ct_canc: "N", ct_quitado: "S", ct_valorpago: total,
        })),
        conta_corrente: [],
        documentos_fiscais: [],
      };
      const sources = (["veiculos_itens", "contas", "conta_corrente", "documentos_fiscais"] as const).map((source) => ({
        source, rows: rows[source], completeness: { source, packageSha256: packageHash, fileSha256: packageHash, declaredRows: rows[source].length },
      }));
      return repo.projectM03ConferenceEvidence(own.tenantId, { importBatchId: batch.id, sourceSystem: "patio_legacy", actorUserId: own.userId, sources });
    };
    const read = (processId: string) => service.review(own.actor, processId, undefined);
    const body = (hash: string, expectedCheckId: string | null = null) => ({
      status: "confirmed", legacy_billed_through: "2026-06-14", other_charges: { answer: "none" },
      expected_check_id: expectedCheckId, evidence_hash: hash,
      ...(expectedCheckId === null ? {} : { note: "Valor atualizado pela recarga do sistema antigo" }),
    });
    const controller = new LegacyBilledPeriodCheckController(async () => service);

    await load("12.35", "61.75");
    const open = await read(openId);
    const decided = await read(decidedId);
    assert.equal(open.evidence?.settledAmount, "61.75");
    assert.equal(decided.evidence?.settledAmount, "61.75");
    const saved = await service.register(own.actor, decidedId, body(decided.evidence!.hash));
    const savedCharges = await chargesOf(decidedId);
    const openCharges = await chargesOf(openId);
    const storedDecision = (await read(decidedId)).current;

    await load("12.36", "61.80");
    const latest = await read(openId);
    assert.equal(latest.evidence?.settledAmount, "61.80");
    assert.notEqual(latest.evidence?.hash, open.evidence!.hash);
    const staleItem = { process_id: openId, evidence_hash: open.evidence!.hash };
    const staleBatch = await controller.batch(checkRequest(own, openId, { items: [staleItem], acknowledged_count: 1 }));
    assert.equal(staleBatch.status, 409);
    assert.equal(staleBatch.body.data.results[0]?.statusCode, 409);
    assert.equal(staleBatch.body.data.results[0]?.currentSettledAmount, "61.80");
    const staleIndividual = await controller.register(checkRequest(own, openId, body(open.evidence!.hash)));
    assert.equal(staleIndividual.status, 409);
    const conflict = staleIndividual.body.error;
    assert.ok(conflict && "currentSettledAmount" in conflict);
    assert.equal(conflict.reason, "legacy_billed_period_evidence_changed");
    assert.equal(conflict.currentSettledAmount, "61.80");
    assert.deepEqual(await checks(openId), []);
    assert.deepEqual(await chargesOf(openId), openCharges);

    const flagged = await read(decidedId);
    assert.deepEqual(flagged.current, storedDecision);
    assert.deepEqual(flagged.evidenceReview, { previousSettledAmount: "61.75" });
    assert.equal(flagged.evidence?.settledAmount, "61.80");
    const queueQuery = { status: "confirmed", limit: "100" };
    const queued = (await service.queue(own.actor, queueQuery)).data.find(({ processId }) => processId === decidedId);
    assert.equal(queued?.needsEvidenceReview, true);
    const withoutFinance = { ...own.actor, permissions: own.actor.permissions.filter((key) => key !== "legacy_archive:read_financial") };
    const masked = (await service.queue(withoutFinance, queueQuery)).data.find(({ processId }) => processId === decidedId);
    assert.ok(masked);
    assert.equal(masked.needsEvidenceReview, undefined);
    assert.deepEqual(await chargesOf(decidedId), savedCharges);
    const [constraint] = await admin.$queryRaw<Array<{ definition: string }>>`
      SELECT pg_get_constraintdef(oid) AS definition
      FROM pg_constraint
      WHERE conrelid = 'legacy_billed_period_checks'::regclass
        AND conname = 'legacy_billed_period_checks_previous_evidence_nonnegative'
    `;
    assert.equal(
      constraint?.definition.replace(/::numeric|[()]/g, "").replace(/\s+/g, " ").trim(),
      "CHECK previous_evidence_settled_amount >= 0",
    );
    await assert.rejects(
      withTenantRls(role.client, own.tenantId, (tx) => tx.$executeRaw`
        UPDATE legacy_billed_period_checks
        SET previous_evidence_settled_amount = -0.01
        WHERE tenant_id = ${own.tenantId}::uuid AND id = ${saved.id}::uuid
      `),
      /legacy_billed_period_checks_previous_evidence_nonnegative/,
    );
    assert.deepEqual((await read(decidedId)).evidenceReview, flagged.evidenceReview);
    const summaries = () => admin.historicalRecord.findMany({
      where: { tenant_id: own.tenantId, source_table: "conferencia_evidencia", source_key: { in: keys } }, orderBy: { source_key: "asc" },
    });
    const snapshot = await summaries();
    await load("12.36", "61.80");
    assert.deepEqual(await summaries(), snapshot);
    assert.deepEqual((await read(decidedId)).evidenceReview, flagged.evidenceReview);

    await load("12.37", "61.85");
    const secondChange = await read(decidedId);
    assert.equal(secondChange.evidence?.settledAmount, "61.85");
    assert.deepEqual(secondChange.evidenceReview, flagged.evidenceReview);
    await service.register(own.actor, decidedId, body(secondChange.evidence!.hash, saved.id));
    assert.equal((await read(decidedId)).evidenceReview, undefined, "só uma nova decisão explícita encerra a revisão");
    assert.equal((await service.queue(own.actor, queueQuery)).data.find(({ processId }) => processId === decidedId)?.needsEvidenceReview, undefined);
  });

  const reloadCases = [
    { label: "positivo para zero explícito", before: positiveReceipt, after: zeroReceipt, previous: "61.75", next: "0.00", verdict: "individual" },
    { label: "positivo para título ausente na carga completa", before: positiveReceipt, after: "no-title", previous: "61.75", next: undefined, verdict: "individual" },
    { label: "positivo para linhas ausentes na carga completa", before: positiveReceipt, after: "no-rows", previous: "61.75", next: undefined, verdict: "individual" },
    { label: "zero para positivo", before: zeroReceipt, after: positiveReceipt, previous: "0.00", next: "61.75", verdict: "billed_and_received" },
    { label: "nada cobrado para recibo em zero", before: "no-rows", after: zeroReceipt, previous: "0.00", next: "0.00", verdict: "individual" },
    { label: "recibo em zero para nada cobrado", before: zeroReceipt, after: "no-rows", previous: "0.00", next: undefined, verdict: "nothing_billed" },
    { label: "carga parcial", before: positiveReceipt, after: "partial", previous: undefined, next: "61.75", verdict: "billed_and_received" },
  ] as const;
  for (const scenario of reloadCases) {
    test(`recarga db: ${scenario.label}`, async () => {
      const org = await createOrg();
      const keys = ["610075", "610080"];
      const openId = await seedWithEvidence(undefined, null, "CALENDAR", keys[0]!, org);
      const decidedId = await seedWithEvidence(undefined, null, "CALENDAR", keys[1]!, org);
      const repo = new PrismaLegacyImportRepository(role.client);
      async function load(reload: Parameters<typeof conferenceReload>[2], hashChar: string) {
        const packageHash = hashChar.repeat(64);
        const batch = await admin.legacyImportBatch.create({ data: {
          tenant_id: org.tenantId, source_snapshot: packageHash, extractor_version: "1",
          transformer_version: "1", dictionary_version: "1", scope: "archive",
        } });
        const rows = keys.map((key) => conferenceReload(key, packageHash, reload));
        if (reload !== "partial") {
          for (const [index, sourceKey] of keys.entries()) {
            await admin.historicalRecord.update({
              where: { tenant_id_source_table_source_key: { tenant_id: org.tenantId, source_table: "veiculos", source_key: sourceKey } },
              data: {
                import_batch_id: batch.id, payload_schema_version: "veiculos@2",
                payload: rows[index]!.vehicles[0] as Prisma.InputJsonValue,
              },
            });
          }
        }
        const sources = rows[0]!.sources.map((source, index) => {
          const combined = [...source.rows, ...rows[1]!.sources[index]!.rows];
          return { ...source, rows: combined, completeness: source.completeness && { ...source.completeness, declaredRows: combined.length } };
        });
        const replay = () => repo.projectM03ConferenceEvidence(org.tenantId, {
          importBatchId: batch.id, sourceSystem: "patio_legacy", actorUserId: org.userId, sources,
        });
        await replay();
        return replay;
      }
      const read = (id: string) => service.review(org.actor, id, undefined);
      const summaries = () => admin.historicalRecord.findMany({
        where: { tenant_id: org.tenantId, source_table: "conferencia_evidencia" }, orderBy: { source_key: "asc" },
      });
      const pending = { status: "pending", batch_candidates: "1", limit: "100" };
      const candidate = async () => (await service.queue(org.actor, pending)).meta.batchCandidates?.find((item) => item.processId === openId);

      await load(scenario.before, "a");
      const opened = await read(openId);
      const deciding = await read(decidedId);
      assert.ok(opened.evidence && deciding.evidence);
      const saved = await service.register(org.actor, decidedId, {
        status: "confirmed", ...((scenario.before === zeroReceipt || scenario.before === "no-rows") ? { nothing_billed: true } : { legacy_billed_through: "2026-06-14" }),
        other_charges: { answer: "none" }, expected_check_id: null, evidence_hash: deciding.evidence.hash,
      });
      const decisionBefore = await read(decidedId);
      const chargesBefore = await chargesOf(decidedId);
      const openChargesBefore = await chargesOf(openId);
      const summaryBefore = await summaries();

      const replay = await load(scenario.after, "b");
      const current = await read(openId);
      assert.ok(current.evidence);
      assert.equal(current.evidence.settledAmount, scenario.next);
      const nextCandidate = await candidate();
      assert.equal(nextCandidate?.verdict ?? "individual", scenario.verdict);
      if (scenario.verdict === "nothing_billed") assert.equal(nextCandidate?.settledAmount, "0.00");

      const assessment = await read(decidedId);
      assert.deepEqual(assessment.history, decisionBefore.history);
      assert.equal(assessment.current?.id, saved.id);
      const [stored] = await checks(decidedId);
      assert.equal(stored?.checked_by, org.userId);
      assert.equal(stored?.checked_at.toISOString(), NOW.toISOString());
      assert.deepEqual(await chargesOf(decidedId), chargesBefore);

      if (scenario.previous === undefined) {
        assert.deepEqual(await summaries(), summaryBefore);
        assert.equal(current.evidence.hash, opened.evidence.hash);
        assert.equal(nextCandidate?.evidenceHash, opened.evidence.hash);
        assert.equal(assessment.evidenceReview, undefined);
        const issues = await admin.legacyImportIssue.findMany({ where: { tenant_id: org.tenantId, source_table: "conferencia_evidencia" } });
        assert.deepEqual(issues.map((issue) => issue.reason), ["conferencia_fonte_incompleta:prova_ausente_ou_invalida:contas"]);
      } else {
        assert.notEqual(current.evidence.hash, opened.evidence.hash);
        assert.deepEqual(assessment.evidenceReview, {
          previousSettledAmount: scenario.previous,
          ...(scenario.before === positiveReceipt ? { largerProof: { settledAmount: "61.75", billedThrough: "2026-06-14" } } : {}),
        });
        const reviewed = (await service.queue(org.actor, { status: "confirmed", limit: "100" })).data.find(({ processId }) => processId === decidedId);
        assert.equal(reviewed?.needsEvidenceReview, true);
        const controller = new LegacyBilledPeriodCheckController(async () => service);
        const refused = await controller.batch(checkRequest(org, openId, {
          items: [{ process_id: openId, evidence_hash: opened.evidence.hash }], acknowledged_count: 1,
        }));
        assert.equal(refused.status, 409);
        const item = refused.body.data.results[0];
        assert.ok(item && !item.accepted);
        assert.equal(item.reason, "legacy_billed_period_evidence_changed");
        const expectedAmount = scenario.after === "no-rows" ? "0.00" : scenario.next;
        assert.equal(item.currentSettledAmount, expectedAmount);
        const individual = await controller.register(checkRequest(org, openId, {
          status: "confirmed", legacy_billed_through: "2026-06-14", other_charges: { answer: "none" },
          expected_check_id: null, evidence_hash: opened.evidence.hash,
        }));
        assert.equal(individual.status, 409);
        const conflict = individual.body.error;
        assert.ok(conflict && "currentSettledAmount" in conflict);
        assert.equal(conflict.currentSettledAmount, expectedAmount);
        assert.deepEqual(await checks(openId), []);
        assert.deepEqual(await chargesOf(openId), openChargesBefore);
      }

      const summaryAfter = await summaries();
      const decisionsAfter = await checks(decidedId);
      await replay();
      assert.deepEqual(await summaries(), summaryAfter);
      assert.deepEqual(await checks(decidedId), decisionsAfter);
    });
  }

  test("CA-13 db: carga menor guarda a versão, mantém os dias pagos e só uma decisão com motivo reconhece menos", async () => {
    const org = await createOrg();
    const key = "610090";
    const processId = await seedWithEvidence(undefined, null, "CALENDAR", key, org);
    const repo = new PrismaLegacyImportRepository(role.client);
    const batches: string[] = [];
    async function load(reload: Parameters<typeof conferenceReload>[2], hashChar: string) {
      const packageHash = hashChar.repeat(64);
      const batch = await admin.legacyImportBatch.create({ data: {
        tenant_id: org.tenantId, source_snapshot: packageHash, extractor_version: "1", transformer_version: "1", dictionary_version: "1", scope: "archive",
      } });
      batches.push(batch.id);
      const { vehicles, sources } = conferenceReload(key, packageHash, reload);
      await admin.historicalRecord.update({
        where: { tenant_id_source_table_source_key: { tenant_id: org.tenantId, source_table: "veiculos", source_key: key } },
        data: { import_batch_id: batch.id, payload_schema_version: "veiculos@2", payload: vehicles[0] as Prisma.InputJsonValue },
      });
      const run = () => repo.projectM03ConferenceEvidence(org.tenantId, { importBatchId: batch.id, sourceSystem: "patio_legacy", actorUserId: org.userId, sources });
      await run();
      await run();
    }
    const summary = () => admin.historicalRecord.findFirstOrThrow({ where: { tenant_id: org.tenantId, source_table: "conferencia_evidencia" } });
    const versions = () => admin.historicalRecordVersion.findMany({ where: { tenant_id: org.tenantId }, orderBy: { seq: "asc" } });
    const firstDue = async () => {
      const repository = new RlsPrismaChargeRepository(role.client);
      const accrual = await repository.loadAccrualContext(org.tenantId, processId);
      return accrual?.legacyBilledThrough ?? null;
    };
    const body = (through: string | null, expected: string | null, hash: string | undefined, note?: string) => ({
      status: "confirmed", ...(through ? { legacy_billed_through: through } : { nothing_billed: true }), other_charges: { answer: "none" },
      expected_check_id: expected, ...(hash ? { evidence_hash: hash } : {}), ...(note ? { note } : {}),
    });

    await load("no-rows", "a");
    const empty = await summary();
    const first = await service.register(org.actor, processId, body(null, null, empty.integrity_sha256!));
    await load(positiveReceipt, "b");
    const five = await summary();
    // Pago no último dia cobrado: com pagamento posterior a conta pararia no dia do pagamento (LEGACY_PAID_STOP_MAX).
    await load({ ...threeDayReceipt, paidOn: "2026-06-12" }, "c");
    const three = await summary();
    const kept = await versions();
    assert.deepEqual(kept.map((row) => [row.historical_record_id, row.integrity_sha256, row.payload, row.import_batch_id]), [
      [three.id, empty.integrity_sha256, empty.payload, batches[0]],
      [three.id, five.integrity_sha256, five.payload, batches[1]],
    ], "uma versão por troca; a repetição não escreve");
    assert.equal(three.import_batch_id, batches[2]);
    assert.equal(await firstDue(), "2026-06-14", "13 e 14/06 seguem pagos");

    const review = await service.review(org.actor, processId, undefined);
    assert.deepEqual(review.evidenceReview, { previousSettledAmount: "0.00", largerProof: { settledAmount: "61.75", billedThrough: "2026-06-14" } });
    const withoutFinance = { ...org.actor, permissions: org.actor.permissions.filter((permission) => permission !== "legacy_archive:read_financial") };
    assert.equal((await service.review(withoutFinance, processId, undefined)).evidenceReview, undefined);
    await assert.rejects(service.register(withoutFinance, processId, body("2026-06-12", first.id, undefined, "Recibo confere")), { reason: "legacy_billed_period_larger_proof" });
    assert.equal((await checks(processId)).length, 1);

    await service.register(org.actor, processId, body("2026-06-12", first.id, three.integrity_sha256!, "Recibo confere"));
    assert.equal(await firstDue(), "2026-06-12", "a decisão com motivo vale");
    assert.equal((await checks(processId)).at(-1)?.evidence_version_seen, kept.at(-1)!.seq);
    assert.equal((await service.review(org.actor, processId, undefined)).evidenceReview, undefined);

    await assert.rejects(admin.$executeRaw`UPDATE historical_record_versions SET integrity_sha256 = integrity_sha256 WHERE tenant_id = ${org.tenantId}::uuid`, /historical_record_version_immutable/);
    await assert.rejects(admin.$executeRaw`DELETE FROM historical_record_versions WHERE tenant_id = ${org.tenantId}::uuid`, /historical_record_version_immutable/);
    const foreign = await withTenantRls(role.client, own.tenantId, (tx) => tx.$queryRaw<Array<{ n: number }>>`
      SELECT count(*)::int AS n FROM historical_record_versions WHERE tenant_id = ${org.tenantId}::uuid
    `);
    assert.equal(foreign[0]?.n, 0, "outra organização não vê as versões");
  });

  test("lote db: cobrado e recebido sem diaria nem titulo conciliado NAO confirma e nao usa a data de pagamento", async () => {
    const processId = await seedWithEvidence({ signals: ["paid_date"], frozenUnpaid: false, openCharge: false, items: [] }, "2026-06-15");
    const result = await service.batch(own.actor, {
      items: [{ process_id: processId, evidence_hash: HASH }], acknowledged_count: 1,
    });
    assert.equal(result.results[0]!.accepted, false);
    assert.equal(result.results[0]!.reason, "legacy_billed_period_partial_receipt");
    assert.equal("legacyBilledThrough" in result.results[0]!, false, "não há último dia cobrado");
    assert.equal((await checks(processId)).length, 0, "o item sem prova NÃO gravou conferência");
    assert.equal((await chargesOf(processId)).length, 0, "não gravou cobrança");
  });

  test("CA-13 db: resumo anterior sem prova de ausência de cobrança vai para conferência individual", async () => {
    const processId = await seedWithEvidence({ signals: [], items: [], openCharge: false, frozenUnpaid: false });
    const result = await service.batch(own.actor, {
      items: [{ process_id: processId, evidence_hash: HASH }],
      acknowledged_count: 1,
    });
    assert.equal(result.results[0]!.accepted, false);
    assert.equal(result.results[0]!.reason, "legacy_billed_period_load_incomplete");
    assert.equal((await checks(processId)).length, 0);
    assert.equal((await chargesOf(processId)).length, 0);
  });

  test("lote db: nada cobrado com reboque em aberto lanca a cobranca (nenhum dia perdido)", async () => {
    const processId = await seedWithEvidence({
      signals: [], frozenUnpaid: false, openCharge: false, batchNothingBilled: true,
      items: [
        { kind: "REMOVAL", description: "Acionamento de guincho", quantity: "1", unitAmount: "164.00", amount: "164.00" },
        { kind: "ADDITIONAL", description: "Taxa isenta", quantity: "1", unitAmount: "0.00", amount: "0.00" },
      ],
    });
    const result = await service.batch(own.actor, { items: [{ process_id: processId, evidence_hash: HASH }], acknowledged_count: 1 });
    assert.equal(result.results[0]!.accepted, true);
    assert.equal(result.results[0]!.verdict, "nothing_billed");
    const [check] = await checks(processId);
    assert.equal(check!.status, "confirmed");
    assert.equal(check!.other_charges, "posted");
    const removals = (await chargesOf(processId)).filter((line) => line.kind === "REMOVAL");
    assert.equal(removals.length, 1, "reboque lançado uma vez");
    assert.equal(removals[0]!.total_amount.toString(), "164");
    assert.equal((await chargesOf(processId)).some((line) => line.kind === "ADDITIONAL"), false);
  });

  test("CA-13 db: registra a data quitada somente quando a quantidade bate com o motor", async () => {
    const evidence = {
      signals: ["paid_date", "title_settled"], frozenUnpaid: false, openCharge: false, items: [],
    };
    const entryDay = "2026-06-10";
    const billedThrough = "2026-06-14";
    const acceptedId = await seedWithEvidence({
      ...evidence, batchReceipt: { entryDay, billedThrough, dailyCount: 5, settledAmount: "61.75" },
    }, "2026-06-15", "CALENDAR");
    const divergentId = await seedWithEvidence({
      ...evidence, batchReceipt: { entryDay, billedThrough, dailyCount: 4 },
    }, "2026-06-15", "CALENDAR");
    const withoutAmountId = await seedWithEvidence({
      ...evidence, batchReceipt: { entryDay, billedThrough, dailyCount: 5 },
    }, "2026-06-15", "CALENDAR");
    const nothingBilledId = await seedWithEvidence({
      signals: [], items: [], openCharge: false, frozenUnpaid: false, batchNothingBilled: true,
    });
    const query = { status: "pending", batch_candidates: "1", limit: "100" };
    const preview = await service.queue(own.actor, query);
    assert.equal(preview.meta.canReviewBatch, true);
    assert.deepEqual(preview.meta.batchCandidates?.find((item) => item.processId === acceptedId), {
      processId: acceptedId, evidenceHash: HASH, verdict: "billed_and_received",
      paidThrough: billedThrough, settledAmount: "61.75",
    });
    assert.deepEqual(preview.meta.batchCandidates?.find((item) => item.processId === nothingBilledId), {
      processId: nothingBilledId, evidenceHash: HASH, verdict: "nothing_billed",
      paidThrough: null, settledAmount: "0.00",
    });
    assert.equal(preview.meta.batchCandidates?.some((item) => item.processId === divergentId), false);
    assert.equal(preview.meta.batchCandidates?.some((item) => item.processId === withoutAmountId), false);
    assert.equal((await checks(acceptedId)).length, 0, "a lista não registra a conferência");
    const withoutFinancialRead = {
      ...own.actor, permissions: own.actor.permissions.filter((permission) => permission !== "legacy_archive:read_financial"),
    };
    const restricted = await service.queue(withoutFinancialRead, query);
    assert.equal(restricted.meta.canReviewBatch, false);
    assert.equal(restricted.meta.batchCandidates, undefined);
    const result = await service.batch(own.actor, {
      items: [acceptedId, divergentId, withoutAmountId].map((process_id) => ({ process_id, evidence_hash: HASH })),
      acknowledged_count: 3,
    });
    assert.equal(result.results[0]!.verdict, "billed_and_received");
    assert.equal((await checks(acceptedId))[0]?.legacy_billed_through?.toISOString().slice(0, 10), billedThrough);
    assert.equal(result.results[1]!.accepted, false);
    assert.equal((await checks(divergentId)).length, 0);
    assert.equal((await chargesOf(divergentId)).length, 0);
    assert.equal(result.results[2]!.accepted, false);
    assert.equal(result.results[2]!.reason, "legacy_billed_period_individual");
    assert.equal((await checks(withoutAmountId)).length, 0);
    assert.equal((await chargesOf(withoutAmountId)).length, 0);
    const after = await service.queue(own.actor, query);
    assert.equal(after.meta.batchCandidates?.some((item) => item.processId === acceptedId), false);
  });

  test("lote db: sem charging:create o item que lancaria cobranca digitada NAO grava nada", async () => {
    const processId = await seedWithEvidence({
      signals: [], frozenUnpaid: false, openCharge: false, batchNothingBilled: true,
      items: [{ kind: "REMOVAL", description: "Reboque", quantity: "1", unitAmount: "164.00", amount: "164.00" }],
    });
    // Mesma pessoa e mesmo recorte (organização inteira), mas sem a permissão de lançar cobrança nova.
    const noCreate = { ...own.actor, permissions: own.actor.permissions.filter((permission) => permission !== "charging:create") };
    const result = await service.batch(noCreate, { items: [{ process_id: processId, evidence_hash: HASH }], acknowledged_count: 1 });
    assert.equal(result.results[0]!.accepted, false);
    assert.equal(result.results[0]!.reason, "charge_permission_required");
    assert.equal((await checks(processId)).length, 0, "sem a permissão não gravou conferência");
    assert.equal((await chargesOf(processId)).length, 0, "sem a permissão não gravou cobrança");
  });

  test("CA-13 db: lote encaminha tipo sem prova à conferência individual sem gravar", async () => {
    const processId = await seedWithEvidence({
      signals: [], frozenUnpaid: false, openCharge: false, batchNothingBilled: true,
      items: [{ kind: null, description: "Reboque", quantity: "1", unitAmount: "164.00", amount: "164.00" }],
    });
    const result = await service.batch(own.actor, {
      items: [{ process_id: processId, evidence_hash: HASH }],
      acknowledged_count: 1,
    });
    assert.equal(result.results[0]!.accepted, false);
    assert.equal(result.acceptedCount, 0);
    assert.equal((await checks(processId)).length, 0);
    assert.equal((await chargesOf(processId)).length, 0);
  });

  test("lote db: número do lote fica na auditoria de cada item", async () => {
    const first = await seedWithEvidence({ signals: [], frozenUnpaid: false, openCharge: false, batchNothingBilled: true, items: [] });
    const second = await seedWithEvidence({ signals: [], frozenUnpaid: false, openCharge: false, batchNothingBilled: true, items: [] });
    const result = await service.batch(own.actor, {
      items: [{ process_id: first, evidence_hash: HASH }, { process_id: second, evidence_hash: HASH }], acknowledged_count: 2,
    });
    assert.equal(result.results.every((row) => row.accepted), true);
    const auditOf = (processId: string) => admin.auditLog.findMany({
      where: { action: "release.legacy_billed_period.registered", metadata: { path: ["processId"], equals: processId } },
    });
    const [auditFirst] = await auditOf(first);
    const [auditSecond] = await auditOf(second);
    const metaFirst = auditFirst!.metadata as Record<string, unknown>;
    const metaSecond = auditSecond!.metadata as Record<string, unknown>;
    assert.equal(typeof metaFirst.batchId, "string", "auditoria do primeiro item tem o número do lote");
    assert.equal(metaFirst.batchId, metaSecond.batchId, "os dois itens do mesmo lote levam o mesmo número");
  });

  test("lote db: idempotente — reprocessar o mesmo processo nao duplica", async () => {
    const processId = await seedWithEvidence({ signals: [], frozenUnpaid: false, openCharge: false, batchNothingBilled: true, items: [] });
    const body = { items: [{ process_id: processId, evidence_hash: HASH }], acknowledged_count: 1 };
    const first = await service.batch(own.actor, body);
    assert.equal(first.results[0]!.accepted, true);
    const second = await service.batch(own.actor, body);
    assert.equal(second.results[0]!.accepted, false, "já conferido não regrava por cima");
    assert.equal(second.results[0]!.reason, "legacy_billed_period_changed");
    assert.equal((await checks(processId)).length, 1);
  });

  test("lote db: corpo inválido devolve 422 antes de tocar o banco", async () => {
    const item = () => ({ process_id: randomUUID(), evidence_hash: HASH });
    await assert.rejects(
      service.batch(own.actor, { items: Array.from({ length: 101 }, item), acknowledged_count: 101 }),
      (error: { statusCode?: number; reason?: string }) => error.statusCode === 422 && error.reason === "invalid_items",
    );
    await assert.rejects(
      service.batch(own.actor, { items: [item()], acknowledged_count: 2 }),
      (error: { statusCode?: number; reason?: string }) => error.statusCode === 422 && error.reason === "invalid_acknowledged_count",
    );
  });

  test("fila rápida db: no volume da virada, 25 linhas em até 500 ms na mediana e 8 pessoas sem recusa", async (t) => {
    const org = await createOrg();
    const activeVehicles = 10_509;
    const openInLegacy = 13_378;
    const archiveRecords = 98_672;
    const pageSize = 25;
    const yardName = "Pátio";
    const through = "2026-06-14";
    const active = Array.from({ length: activeVehicles }, (_, index) => ({
      processId: randomUUID(),
      plate: `TST${index.toString(36).toUpperCase().padStart(4, "0")}`,
      enteredAt: new Date(ENTRY.getTime() + index * 1_000),
      sourceKey: String(index + 1),
      paidOn: index < 41 ? "2026-06-15" : null,
      status: index < 10 ? "divergent" as const : index < 18 ? "confirmed" as const : "pending" as const,
    }));

    // Os veículos apagados no antigo e os já encerrados compõem o volume do acervo, sem entrar na fila viva.
    // O carregamento em blocos fica fora do cronômetro e respeita o limite de parâmetros de cada INSERT.
    const chunkSize = 500;
    for (let offset = 0; offset < archiveRecords; offset += chunkSize) {
      const size = Math.min(chunkSize, archiveRecords - offset);
      await admin.historicalRecord.createMany({ data: Array.from({ length: size }, (_, i) => {
        const index = offset + i;
        return {
          tenant_id: org.tenantId, source_system: "patio_legacy", source_table: "veiculos", source_key: String(index + 1),
          record_class: index < activeVehicles ? "work" : "historical",
          period_state: "historical", import_batch_id: org.batchId, payload_schema_version: "veiculos@1",
          payload: {
            ve_data_pagto: active[index]?.paidOn ?? null,
            ve_apagado: index >= activeVehicles && index < openInLegacy ? "S" : "N",
            ve_data_saida: index >= openInLegacy ? "2026-05-27" : null,
          },
        };
      }) });
    }
    for (let offset = 0; offset < active.length; offset += chunkSize) {
      const chunk = active.slice(offset, offset + chunkSize);
      await admin.impoundProcess.createMany({ data: chunk.map((vehicle) => ({
        id: vehicle.processId, tenant_id: org.tenantId, profile_id: org.profileId, yard_id: org.yardId,
        origin_authority: "Autoridade", vehicle_plate: vehicle.plate, vehicle_brand: "Marca", vehicle_model: "Modelo",
        status: "ACTIVE_CUSTODY", entered_at: vehicle.enteredAt, regime_scope: "PUBLIC_AGREEMENT",
        regime_owner_notif_days: 10, regime_notice_edict_day: 30, regime_auction_eligible_day: 60,
        regime_auction_edict_business_days: 15, regime_daily_model: "ROLLING_24H", regime_daily_cap: "SIX_MONTHS",
        regime_release_requirements: [],
      })) });
      await admin.legacyRecordMap.createMany({ data: chunk.map((vehicle) => ({
        tenant_id: org.tenantId, source_system: "patio_legacy", source_table: "veiculos", source_key: vehicle.sourceKey,
        source_key_normalized: vehicle.sourceKey, target_model: "ImpoundProcess", target_id: vehicle.processId,
        relation_type: "1:1", import_batch_id: org.batchId,
      })) });
    }

    await admin.legacyBilledPeriodCheck.createMany({ data: active.filter(({ status }) => status !== "pending").map((vehicle) => ({
      tenant_id: org.tenantId, impound_process_id: vehicle.processId, status: vehicle.status,
      legacy_billed_through: vehicle.status === "confirmed" ? new Date(through) : null,
      checked_at: NOW, checked_by: org.userId, other_charges: vehicle.status === "confirmed" ? "none" : null,
      note: vehicle.status === "divergent" ? "Recibo divergente" : null,
    })) });

    const readers = [org.actor, ...Array.from({ length: 7 }, () => actorOf(org.tenantId, randomUUID()))];
    await admin.user.createMany({ data: readers.slice(1).map(({ userId }) => ({
      tenant_id: org.tenantId, id: userId, name: "Conferente", email: `fila-${userId}@example.com`,
    })) });
    await admin.userAccessScope.createMany({ data: readers.slice(1).map(({ userId }) => ({
      tenant_id: org.tenantId, user_id: userId, scope_type: "ORGANIZATION", created_by: org.userId, updated_by: org.userId,
    })) });
    assert.equal(await admin.historicalRecord.count({ where: { tenant_id: org.tenantId, source_table: "veiculos" } }), archiveRecords);

    // A carga em massa deixa a estatística do banco velha, e o plano estimava 1 linha onde há milhares. O autovacuum a
    // atualiza sozinho, em instante incerto: aqui ela é atualizada antes de medir.
    for (const table of ["historical_records", "impound_processes", "legacy_record_maps", "legacy_billed_period_checks"]) {
      await admin.$executeRawUnsafe(`ANALYZE ${table}`);
    }

    const pending = active.filter(({ status }) => status === "pending");
    const counts = {
      pending: pending.length, divergent: active.filter(({ status }) => status === "divergent").length,
      confirmed: active.filter(({ status }) => status === "confirmed").length, promoted: 0,
    };
    const queueQuery = { status: "pending", limit: String(pageSize), batch_access: "1" };
    const expected = {
      data: pending.slice(0, pageSize).map((vehicle) => ({
        processId: vehicle.processId, plate: vehicle.plate, vehicle: "Marca Modelo", yardId: org.yardId, yardName,
        enteredAt: vehicle.enteredAt.toISOString(), status: "pending",
        legacyBilledThrough: null, checkedAt: null, legacyPaidOn: vehicle.paidOn,
      })),
      meta: {
        total: pending.length, limit: pageSize, offset: 0, counts, canReviewBatch: true,
        pendingByYard: [{ yardId: org.yardId, yardName, count: pending.length }],
      },
    };

    const samples = [];
    for (let read = 0; read < 7; read += 1) {
      const start = performance.now();
      const reply = await service.queue(org.actor, queueQuery);
      samples.push(performance.now() - start);
      assert.deepEqual(reply, expected, "paridade de linhas, ordem, datas e contagens com a massa conhecida");
    }
    samples.sort((left, right) => left - right);
    const median = samples[3]!;

    const started = performance.now();
    const simultaneous = await Promise.allSettled(readers.map((actor) => service.queue(actor, queueQuery)));
    t.diagnostic(`acervo=${archiveRecords} em-pátio=${activeVehicles} linhas=${pageSize} mediana=${median.toFixed(1)}ms; 8 leitores=${(performance.now() - started).toFixed(1)}ms`);
    assert.equal(simultaneous.filter(({ status }) => status === "fulfilled").length, readers.length,
      simultaneous.map((result) => result.status === "rejected" ? String(result.reason) : result.status).join(" | "));
    for (const result of simultaneous) {
      if (result.status === "fulfilled") assert.deepEqual(result.value, expected);
    }
    // Rodada diagnóstica fora do cronômetro, com o SELECT real e seus parâmetros da massa sintética.
    captureQueueStatement = true;
    try {
      assert.deepEqual(await service.queue(org.actor, queueQuery), expected);
    } finally {
      captureQueueStatement = false;
    }
    assert.ok(queueStatement, "o diagnóstico capturou o SELECT da fila");
    const { sql, params } = queueStatement;
    const values = JSON.parse(params) as unknown[];
    // Isola na consulta atual a troca da leitura correlacionada (de5d3f677) pela leitura da página
    // (eaed36139). A base, o recorte, a paginação e os parâmetros são compartilhados pelos dois planos.
    const previousJoin = /LEFT JOIN \(\s*SELECT DISTINCT ON \(found\.process_id\)[\s\S]+?hl\.target_entity_type = (\$\d+)\s+AND hl\.relation = (\$\d+)[\s\S]+?\) paid ON paid\.process_id = page\.id/;
    assert.match(sql, previousJoin, "a consulta capturada contém a leitura de pagamento da página");
    const previousSql = sql.replace(previousJoin, (_current, targetType: string, relation: string) => `
      LEFT JOIN LATERAL (
        SELECT hr.payload ->> 've_data_pagto' AS paid_on FROM historical_records hr
        WHERE hr.tenant_id = page.tenant_id AND hr.source_table = 'veiculos' AND (
          hr.source_key IN (
            SELECT lrm.source_key FROM legacy_record_maps lrm
            WHERE lrm.tenant_id = page.tenant_id AND lrm.source_system = 'patio_legacy' AND lrm.source_table = 'veiculos'
              AND lrm.target_model = 'ImpoundProcess' AND lrm.target_id = page.id
          )
          OR hr.id IN (
            SELECT hl.historical_record_id FROM historical_links hl
            WHERE hl.tenant_id = page.tenant_id AND hl.target_entity_type = ${targetType}
              AND hl.relation = ${relation} AND hl.target_entity_id = page.id
          )
        )
        ORDER BY hr.imported_at DESC, hr.id LIMIT 1
      ) paid ON true
    `);
    await withTenantRls(role.client, org.tenantId, async (tx) => {
      type QueuePlanRow = Record<string, unknown> & { summary: readonly Prisma.JsonValue[] };
      const comparable = (rows: readonly QueuePlanRow[]) => rows.map((row) => ({
        ...row,
        // O jsonb_agg não ordena os grupos. A página, em contraste, tem ordem contratual.
        summary: [...row.summary].sort((left, right) => JSON.stringify(left).localeCompare(JSON.stringify(right))),
      }));
      const previousRows = await tx.$queryRawUnsafe<QueuePlanRow[]>(previousSql, ...values);
      const currentRows = await tx.$queryRawUnsafe<QueuePlanRow[]>(sql, ...values);
      assert.deepEqual(comparable(previousRows), comparable(currentRows), "paridade de linhas, ordem, datas e totais");
      for (const [label, statement] of [["anterior", previousSql], ["atual", sql]] as const) {
        const plan = await tx.$queryRawUnsafe<Array<{ "QUERY PLAN": Prisma.JsonValue }>>(
          `EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON) ${statement}`, ...values,
        );
        assert.equal(plan.length, 1);
        const explained = plan[0]?.["QUERY PLAN"];
        assert.ok(Array.isArray(explained) && explained.length === 1);
        const summary = explained[0];
        assert.ok(summary && typeof summary === "object" && !Array.isArray(summary));
        assert.equal(typeof summary["Execution Time"], "number");
        t.diagnostic(`EXPLAIN da fila (${label}): ${JSON.stringify(explained)}`);
      }
    }, { isolationLevel: "ReadCommitted", timeout: 30_000 });
    assert.ok(median <= 500, `a mediana da fila foi ${median.toFixed(1)} ms; a meta é 500 ms`);
  });
}
