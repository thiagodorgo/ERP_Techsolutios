import "dotenv/config";

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test, { after, before, mock } from "node:test";
import type { Prisma, PrismaClient } from "@prisma/client";

import { createPrismaClient } from "../src/database/pg-connection.js";
import { setTenantRlsContext } from "../src/database/rls.js";
import { PrismaChargeRepository, PrismaSettlementUnitRunner, RlsPrismaChargeRepository } from "../src/modules/charging/charge-prisma.repository.js";
import { ChargeService } from "../src/modules/charging/charge.service.js";
import type { ChargeActorContext } from "../src/modules/charging/charge.types.js";
import { RlsUserAccessScopeRepository } from "../src/modules/core-saas/repositories/user-access-scope.repository.js";
import { RlsPrismaImpoundRepository } from "../src/modules/impound/impound-prisma.repository.js";
import { ImpoundService } from "../src/modules/impound/impound.service.js";
import { registerLegacyCheckInTx, RlsPrismaLegacyCheckRepository } from "../src/modules/release/legacy-billed-period-check-prisma.repository.js";
import { LegacyBilledPeriodCheckService } from "../src/modules/release/legacy-billed-period-check.service.js";
import { readLegacyPaidOnTx } from "../src/modules/release/release-legacy-billed-period.js";
import { RlsPrismaReleaseRepository } from "../src/modules/release/release-prisma.repository.js";
import { createEphemeralRole, type EphemeralRole } from "./helpers/auth-identity-fixture.js";

// B-PAGOU-PARA-DIARIA (F2) — quem pagou tudo no sistema antigo para de gerar diária, no PostgreSQL real e sob papel SEM
// contorno de RLS. Prévia, registro e motor têm de dizer o mesmo. Tudo é semeado aqui, em organizações novas.
// Entrada em 10/06 e relógio em 20/06 (10 diárias de R$ 45,00); último dia cobrado no antigo: 14/06.
const url = process.env.DATABASE_URL;
const ENTRY = new Date("2026-06-10T17:30:00.000Z"); // 14:30 no pátio
const NOW = new Date("2026-06-20T18:00:00.000Z"); // 15:00 no pátio
const THROUGH = "2026-06-14";
const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const plus = (ms: number): Date => new Date(NOW.getTime() + ms);

if (!url) {
  test("B-PAGOU-PARA-DIARIA legado db requer DATABASE_URL", { skip: "backend-postgres fornece banco migrado" });
} else {
  const admin = createPrismaClient(url);
  type Org = { tenantId: string; userId: string; yardId: string; profileId: string; batchId: string; actor: ChargeActorContext };
  type Seed = { readonly paidOn?: string | null; readonly key?: string; readonly importedAt?: string };
  let role: EphemeralRole;
  let own: Org;
  let charges: ChargeService;
  let repo: RlsPrismaChargeRepository;

  before(async () => {
    role = await createEphemeralRole(admin, url);
    assert.deepEqual(await role.client.$queryRawUnsafe("SELECT rolsuper, rolbypassrls FROM pg_roles WHERE rolname = current_user"), [{ rolsuper: false, rolbypassrls: false }]);
    repo = new RlsPrismaChargeRepository(role.client);
    charges = new ChargeService(repo, async () => ({ id: randomUUID(), unitPrice: 45, currency: "BRL" }) as never,
      undefined, undefined, async () => new PrismaSettlementUnitRunner(role.client), undefined, undefined, (actor, id) => impoundUnderRole().get(actor, id)); // o portão de pátio lê o mesmo banco
    own = await createOrg();
  });
  after(async () => {
    try { await role?.drop(); } finally { await admin.$disconnect(); }
  });

  // ── semente ───────────────────────────────────────────────────────────────────────────────────────────────────
  async function createOrg(): Promise<Org> {
    const tenantId = randomUUID();
    const userId = randomUUID();
    await admin.tenant.create({ data: { id: tenantId, name: "Pagou no antigo", slug: `pagou-ant-${tenantId.slice(0, 8)}` } });
    await admin.user.create({ data: { id: userId, tenant_id: tenantId, name: "Quem confere", email: `pagou-${userId.slice(0, 8)}@example.com` } });
    await admin.userAccessScope.create({ data: { tenant_id: tenantId, user_id: userId, scope_type: "ORGANIZATION", created_by: userId, updated_by: userId } });
    const catalog = await admin.serviceCatalog.create({ data: { tenant_id: tenantId, name: "Diária" } });
    const profile = await admin.jurisdictionProfile.create({ data: {
      tenant_id: tenantId, name: "Perfil", scope: "PUBLIC_AGREEMENT", release_requirements: [], daily_service_catalog_id: catalog.id,
    } });
    const yard = await admin.yard.create({ data: { tenant_id: tenantId, branch_id: await (await import("./helpers/yard-branch-seed.js")).insertFilialSql(admin, tenantId), name: "Pátio A", address: "Endereço" } });
    const batch = await admin.legacyImportBatch.create({ data: {
      tenant_id: tenantId, source_snapshot: "pagou", extractor_version: "1", transformer_version: "1", dictionary_version: "1", scope: "archive",
    } });
    const actor: ChargeActorContext = { tenantId, userId, roles: ["manager"], permissions: ["charging:settle", "charging:create", "release:process"] };
    return { tenantId, userId, yardId: yard.id, profileId: profile.id, batchId: batch.id, actor };
  }

  const record = async (org: Org, key: string, paidOn: string | null, importedAt?: string): Promise<string> => (await admin.historicalRecord.create({ data: {
    tenant_id: org.tenantId, source_system: "patio_legacy", source_table: "veiculos", source_key: key, record_class: "work", period_state: "historical",
    payload: { ve_data_pagto: paidOn }, payload_schema_version: "veiculos@1", import_batch_id: org.batchId, ...(importedAt ? { imported_at: new Date(importedAt) } : {}),
  } })).id;
  const map = (org: Org, key: string, processId: string) => admin.legacyRecordMap.create({ data: {
    tenant_id: org.tenantId, source_system: "patio_legacy", source_table: "veiculos", source_key: key, source_key_normalized: key,
    target_model: "ImpoundProcess", target_id: processId, relation_type: "1:1", import_batch_id: org.batchId,
  } });
  const link = (org: Org, recordId: string, processId: string) => admin.historicalLink.create({ data: {
    tenant_id: org.tenantId, historical_record_id: recordId, target_entity_type: "impound_process", target_entity_id: processId,
    relation: "promoted_to_work", match_confidence: "exact", import_batch_id: org.batchId,
  } });

  async function seed(org: Org = own, { paidOn = "2026-06-14", key = randomUUID(), importedAt }: Seed = {}): Promise<string> {
    const process = await admin.impoundProcess.create({ data: {
      owner_name: "Pessoa proprietária",
      vehicle_color: "Prata",
      tenant_id: org.tenantId, profile_id: org.profileId, yard_id: org.yardId, origin_authority: "Autoridade",
      vehicle_plate: randomUUID().slice(0, 7).toUpperCase(), vehicle_brand: "Marca", vehicle_model: "Modelo", status: "ACTIVE_CUSTODY", entered_at: ENTRY,
      regime_scope: "PUBLIC_AGREEMENT", regime_owner_notif_days: 10, regime_notice_edict_day: 30, regime_auction_eligible_day: 60,
      regime_auction_edict_business_days: 15, regime_daily_model: "ROLLING_24H", regime_daily_cap: "SIX_MONTHS", regime_release_requirements: [],
    } });
    await record(org, key, paidOn, importedAt);
    await map(org, key, process.id);
    return process.id;
  }

  // ── atos ──────────────────────────────────────────────────────────────────────────────────────────────────────
  function impoundUnderRole(): ImpoundService {
    return new ImpoundService(new RlsPrismaImpoundRepository(role.client), undefined, new RlsUserAccessScopeRepository(role.client));
  }
  function serviceAt(clock: Date): LegacyBilledPeriodCheckService {
    const accessScopes = new RlsUserAccessScopeRepository(role.client);
    return new LegacyBilledPeriodCheckService({
      repository: new RlsPrismaLegacyCheckRepository(role.client),
      getProcess: (actor, id) => impoundUnderRole().get(actor, id),
      accessScopes,
      accrueProcess: (...args) => charges.accrueProcess(...args),
      resolveTariff: async () => ({ id: randomUUID(), unitPrice: 45, currency: "BRL" }) as never,
      clock: () => clock,
    });
  }
  const register = (org: Org, processId: string, previous: string | null = null, clock = NOW) => serviceAt(clock).register(org.actor, processId, {
    status: "confirmed", legacy_billed_through: THROUGH, other_charges: { answer: "none" }, expected_check_id: previous,
    ...(previous ? { note: "conferido de novo" } : {}),
  });
  const review = (org: Org, processId: string, answer: string | undefined = "none", clock = NOW) => serviceAt(clock).review(org.actor, processId, THROUGH, answer);
  const sweep = async (org: Org, processId: string, now = NOW): Promise<number> => {
    const { accrued, errors } = await charges.accrueProcess(org.tenantId, processId, now);
    assert.equal(errors, 0);
    return accrued;
  };
  const charge = async (processId: string, amount: string, kind: "REMOVAL" | "ADDITIONAL" = "REMOVAL"): Promise<string> => (await repo.createManualCharge({
    tenantId: own.tenantId, processId, kind, quantity: "1.00", unitAmount: amount, totalAmount: amount, currency: "BRL", actorId: own.userId, occurredAt: NOW,
  })).id;
  const settle = (processId: string, ids: readonly string[], occurredAt: Date) =>
    repo.settleProcess({ tenantId: own.tenantId, processId, estornos: [], note: "balcão", actorId: own.userId, occurredAt, onlyChargeIds: ids });
  // O mesmo UPDATE do estorno de quitação do ERP. O ato inteiro, com recibo, está em b-pagou-para-diaria-db.
  const unsettle = (id: string) => admin.processCharge.update({ where: { id }, data: { settled_at: null, settlement_note: null } });
  // O reajuste da remoção na saída nasce pela rotina do produto, com origem no reboque e liquidação própria.
  const raiseRemoval = async (processId: string, amount: string): Promise<string> => {
    await repo.reconcileRemovalExit({ tenantId: own.tenantId, processId, releaseId: randomUUID(), occurredAt: NOW, actorId: own.userId }, async () => ({ amount, tariffId: randomUUID(), currency: "BRL" }));
    return (await lines(processId)).find((line) => line.kind === "ADJUSTMENT" && line.client_action_id !== null)!.id;
  };

  // ── leituras ──────────────────────────────────────────────────────────────────────────────────────────────────
  const lines = (processId: string) => admin.processCharge.findMany({ where: { process_id: processId }, orderBy: [{ ref_date: "asc" }, { created_at: "asc" }] });
  const checks = (processId: string) => admin.legacyBilledPeriodCheck.findMany({ where: { impound_process_id: processId }, orderBy: { seq: "asc" } });
  /** Dias com diária de valor em pé, e a soma das diárias lida do banco. */
  async function dailies(processId: string): Promise<[string[], string]> {
    const rows = await admin.$queryRaw<Array<{ day: string; net: string }>>`
      SELECT to_char(d.ref_date, 'DD') AS day, (d.total_amount + COALESCE((SELECT SUM(a.total_amount) FROM process_charges a WHERE a.adjustment_of_charge_id = d.id), 0))::text AS net
      FROM process_charges d WHERE d.process_id = ${processId}::uuid AND d.kind = 'DAILY' ORDER BY d.ref_date`;
    return [rows.filter((row) => Number(row.net) !== 0).map((row) => row.day), rows.reduce((sum, row) => sum + Number(row.net), 0).toFixed(2)];
  }
  async function engineStop(org: Org, processId: string): Promise<string | null> {
    const context = (await repo.loadAccrualContext(org.tenantId, processId))!;
    return context.legacyPaidStopAt ? context.legacyBilledThrough ?? null : null;
  }

  /** Prévia, registro e motor dizem o mesmo; devolve o id da conferência. `stopDay` nulo = a diária corre como hoje. */
  async function agree(org: Org, processId: string, stopDay: string | null, label: string, openAmount = "0.00"): Promise<string> {
    const { effect } = await review(org, processId);
    assert.deepEqual([effect!.paidStopDay, effect!.dailyCount, effect!.total, effect!.openAmount], stopDay ? [stopDay, 0, "0.00", openAmount] : [null, 5, "225.00", openAmount], `${label}: prévia`);
    const registered = await register(org, processId);
    assert.deepEqual(registered.effect, { reversedDailies: 0, postedDailies: stopDay ? 0 : 5, postingBlocked: false }, `${label}: registro`);
    assert.equal(await engineStop(org, processId), stopDay, `${label}: motor`);
    assert.equal((await review(org, processId)).currentPaidStop?.paidStopDay, stopDay, `${label}: aba`);
    return registered.id;
  }

  // ── testes ────────────────────────────────────────────────────────────────────────────────────────────────────
  test("T-06 registrar estorna as diárias em pé e recusa quando há diária paga", async () => {
    // Conferência antiga, de antes de a data de pagamento valer: a varredura já tinha lançado de 15 a 19.
    const old = async () => {
      const key = randomUUID();
      const processId = await seed(own, { paidOn: null, key });
      const { id } = await register(own, processId);
      assert.deepEqual(await dailies(processId), [["15", "16", "17", "18", "19"], "225.00"]);
      await admin.historicalRecord.updateMany({ where: { tenant_id: own.tenantId, source_key: key }, data: { payload: { ve_data_pagto: "2026-06-16" } } });
      return { processId, id };
    };
    const standing = await old();
    assert.equal(await sweep(own, standing.processId, plus(5 * DAY)), 0, "a conferência antiga já para a conta");
    assert.deepEqual((await dailies(standing.processId))[1], "225.00", "e não mexe no que já estava lançado");
    const seen = await review(own, standing.processId);
    assert.equal(seen.effect!.reversedDailies, 5, "a prévia avisa do estorno");
    assert.equal(seen.currentPaidStop!.openAmount, "225.00", "e a aba não diz que não há nada a pagar");
    const counterBefore = await charges.getSettlementPreview(own.actor, standing.processId, NOW);
    assert.deepEqual([counterBefore.kind, counterBefore.amount, counterBefore.reversedDailyCount],
      ["reconciliation", "0.00", 5], "o balcão indica acerto, sem cobrar de novo o que o antigo recebeu");
    const corrected = await register(own, standing.processId, standing.id);
    assert.deepEqual(corrected.effect, { reversedDailies: 5, postedDailies: 0, postingBlocked: false });
    assert.deepEqual(await dailies(standing.processId), [[], "0.00"], "inclusive as de depois do dia da parada");
    const counterAfter = await charges.getSettlementPreview(own.actor, standing.processId, NOW);
    assert.deepEqual([counterAfter.amount, counterAfter.reversedDailyCount], ["0.00", 0]);
    assert.equal(await sweep(own, standing.processId, plus(60 * DAY)), 0);

    const paid = await old();
    await settle(paid.processId, [(await lines(paid.processId)).at(-1)!.id], NOW); // o dia 19
    const before = JSON.stringify([await lines(paid.processId), await checks(paid.processId)], (_key, value) => (typeof value === "bigint" ? String(value) : value));
    await assert.rejects(register(own, paid.processId, paid.id), (error: { reason?: string; days?: readonly string[] }) =>
      error.reason === "legacy_billed_period_days_settled" && String(error.days) === "2026-06-19");
    assert.equal(JSON.stringify([await lines(paid.processId), await checks(paid.processId)], (_key, value) => (typeof value === "bigint" ? String(value) : value)), before, "nada muda");
  });

  test("T-07 a prévia segue a resposta em edição e não a gravada", async () => {
    const processId = await seed();
    const view = async (answer?: "none" | "posted") => {
      const { effect } = await serviceAt(NOW).review(own.actor, processId, THROUGH, answer);
      return [effect!.paidStopDay, effect!.dailyCount, effect!.total, effect!.firstErpDay, effect!.remainingCapDays];
    };
    const running = [null, 5, "225.00", "2026-06-15", 170];
    assert.deepEqual([await view("none"), await view("posted"), await view()], [["2026-06-14", 0, "0.00", null, 0], running, running]);
    await register(own, processId);
    assert.deepEqual([await view("posted"), await view()], [running, running], "a parada gravada não entra na conta da resposta em edição");
    assert.deepEqual(await view("none"), ["2026-06-14", 0, "0.00", null, 0]);
    assert.equal((await review(own, processId, "posted")).currentPaidStop?.paidStopDay, "2026-06-14", "e a parada de hoje continua dita");
  });

  // Consuma a liberação com o estado do livro que o serviço de liberação usaria.
  async function leave(org: Org, processId: string, now: Date): Promise<string> {
    await admin.impoundProcess.update({ where: { id: processId }, data: { status: "RELEASE_IN_PROGRESS", frozen_at: now } });
    const release = await admin.impoundRelease.create({ data: {
      tenant_id: org.tenantId, process_id: processId, kind: "STANDARD", status: "AUTHORIZED", recipient_name: "Quem retira", recipient_phone: "11987654321", recipient_street: "Rua Um",
      authority_approved_at: new Date(), authority_approved_by: org.userId,
    } });
    const state = await charges.getReleaseChargeState(org.tenantId, processId, now);
    const view = await new RlsPrismaReleaseRepository(role.client).consumeReleaseAtomic({
      tenantId: org.tenantId, processId, releaseId: release.id, expectedFrom: "RELEASE_IN_PROGRESS", settledTotal: state!.settledTotal,
      overAccruedDailyIds: state!.overAccruedDailyIds, eventPayload: { event: "RELEASE" }, actorId: org.userId, occurredAt: now,
      chargeBasis: { expectedDailyCount: state!.nAccrueAtFreeze, enteredAt: ENTRY, frozenAt: now },
    });
    return view.release.status;
  }

  test("T-08 34 processos: duas varreduras, zero a pagar, liberação aceita e outra organização intacta", async () => {
    const [org, neighbour] = [await createOrg(), await createOrg()];
    const fleet: string[] = [];
    for (let index = 0; index < 34; index += 1) fleet.push(await seed(org, { paidOn: `2026-06-${10 + (index % 11)}` }));
    // Mesma chave de origem nas duas organizações: aqui pagou, na vizinha não. E o contrário.
    const [mine, theirs] = [await seed(org, { key: "chave-1", paidOn: "2026-06-15" }), await seed(neighbour, { key: "chave-1", paidOn: null, importedAt: "2036-12-02T00:00:00Z" })];
    const [mineOpen, theirsPaid] = [await seed(org, { key: "chave-2", paidOn: null }), await seed(neighbour, { key: "chave-2", paidOn: "2026-06-17", importedAt: "2036-12-02T00:00:00Z" })];
    for (const processId of fleet) assert.deepEqual((await register(org, processId)).effect, { reversedDailies: 0, postedDailies: 0, postingBlocked: false });
    await agree(org, mine, "2026-06-15", "daqui, paga");
    await agree(org, mineOpen, null, "daqui, sem data");
    await agree(neighbour, theirs, null, "da vizinha, sem data");
    await agree(neighbour, theirsPaid, "2026-06-17", "da vizinha, paga");
    const intact = async () => [await dailies(theirs), await dailies(theirsPaid)];
    const before = await intact();

    for (const [now, accrued] of [[NOW, 0], [plus(60 * DAY), 60]] as const) {
      const scan = await charges.accrueTenantScan(org.tenantId, now);
      assert.deepEqual([scan.processed, scan.accrued, scan.errors], [36, accrued, 0], "só o que não pagou continua correndo");
    }
    const later = plus(60 * DAY);
    for (const processId of fleet) {
      assert.equal((await charges.getSettlementPreview(org.actor, processId, later)).amount, "0.00");
      assert.equal(await leave(org, processId, later), "COMPLETED");
      assert.equal((await lines(processId)).length, 0, "sai sem cobrança nova");
    }
    assert.deepEqual(await intact(), before, "a varredura daqui não toca a vizinha");

    // O filtro de organização está na CONSULTA: com o dono do banco, que contorna a política, a leitura é a mesma.
    const paidOn = (client: PrismaClient, tenantId: string, processId: string) => client.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT set_config('app.current_tenant_id', ${tenantId}, true)`;
      return readLegacyPaidOnTx(tx, tenantId, processId);
    });
    const plain = await seed(org, { paidOn: "2026-06-13" });
    await record(org, "da-vizinha", "2020-01-02", "2037-01-01T00:00:00Z"); // aqui, sem mapa daqui
    await map(neighbour, "da-vizinha", plain);
    await link(neighbour, await record(neighbour, "vinculo-da-vizinha", "2020-01-03", "2037-01-01T00:00:00Z"), plain);
    for (const client of [role.client, admin]) {
      assert.equal(await paidOn(client, org.tenantId, plain), "2026-06-13", "mapa e vínculo da vizinha não valem aqui");
      assert.deepEqual([await paidOn(client, org.tenantId, mine), await paidOn(client, org.tenantId, mineOpen)], ["2026-06-15", null]);
      assert.deepEqual([await paidOn(client, neighbour.tenantId, theirs), await paidOn(client, neighbour.tenantId, theirsPaid)], [null, "2026-06-17"]);
      assert.equal(await paidOn(client, org.tenantId, theirsPaid), null, "processo da vizinha não é lido daqui");
    }
    for (const attempt of [() => review(org, theirsPaid), () => register(org, theirsPaid)]) {
      await assert.rejects(attempt(), (error: { statusCode?: number }) => error.statusCode === 404);
    }
  });

  test("T-10 dívida do ERP na hora da conferência: prévia, registro e motor dizem o mesmo", async () => {
    const running = async (processId: string, label: string, openAmount: string) => {
      const { effect } = await review(own, processId);
      assert.equal(effect!.paidStopBlockedBy, "erp_charges_open", `${label}: a prévia diz por que não parou`);
      return agree(own, processId, null, label, openAmount);
    };
    // (a) reboque em aberto: sem parada. (c) pago depois: não apaga diária nem para sozinho.
    const late = await seed();
    const lateRemoval = await charge(late, "150.00");
    const first = await running(late, "(a) reboque em aberto", "150.00");
    await settle(late, [lateRemoval], plus(DAY));
    assert.equal(await sweep(own, late, plus(2 * DAY)), 2, "(c) segue correndo");
    assert.deepEqual([await engineStop(own, late), (await dailies(late))[1]], [null, "315.00"], "(c)");
    const tab = (await review(own, late, "none", plus(2 * DAY))).currentPaidStop!;
    assert.deepEqual([tab.paidStopDay, tab.openAmount], [null, "0.00"], "(c) a aba não promete quitado enquanto o motor cobra");
    // Só uma nova conferência reavalia, e então estorna.
    assert.equal((await register(own, late, first, plus(2 * DAY))).effect.reversedDailies, 7);
    assert.deepEqual([await engineStop(own, late), await dailies(late)], [THROUGH, [[], "0.00"]]);

    // (b) reboque pago antes: para. (d) quitação estornada: volta a correr. (g) refeita depois da conferência: segue até a correção.
    const redone = await seed();
    const removal = await charge(redone, "150.00");
    await settle(redone, [removal], plus(-HOUR));
    const check = await agree(own, redone, THROUGH, "(b) reboque pago antes");
    await unsettle(removal);
    assert.equal(await engineStop(own, redone), null, "(d) o veículo não quitou tudo");
    assert.equal(await sweep(own, redone), 5, "(d)");
    await settle(redone, [removal], plus(DAY));
    assert.equal(await sweep(own, redone, plus(2 * DAY)), 2, "(g) segue correndo");
    assert.equal((await register(own, redone, check, plus(2 * DAY))).effect.reversedDailies, 7, "(g) a correção reavalia");
    assert.equal(await sweep(own, redone, plus(60 * DAY)), 0, "(g)");

    // (e) reboque quitado e reajuste da saída em aberto: a diferença é dívida, e a tela mostra o valor dela.
    const raised = await seed();
    const base = await charge(raised, "150.00");
    await settle(raised, [base], plus(-HOUR));
    await raiseRemoval(raised, "190.00");
    await running(raised, "(e) só o reajuste em aberto", "40.00");
    // (f) reboque e reajuste quitados: para.
    const cleared = await seed();
    const removalPaid = await charge(cleared, "150.00");
    await settle(cleared, [removalPaid, await raiseRemoval(cleared, "190.00")], plus(-HOUR));
    await agree(own, cleared, THROUGH, "(f) os dois quitados");

    // (h) a cobrança lançada logo antes conta; a lançada depois da conferência não religa a conta.
    const fresh = await seed();
    await charge(fresh, "30.00", "ADDITIONAL");
    await running(fresh, "(h) lançada antes", "30.00");
    const after = await seed();
    await agree(own, after, THROUGH, "(h) sem dívida");
    await charge(after, "80.00", "ADDITIONAL");
    assert.deepEqual([await engineStop(own, after), await sweep(own, after, plus(60 * DAY))], [THROUGH, 0], "(h) lançada depois");
    const current = (await review(own, after)).currentPaidStop!;
    assert.deepEqual([current.paidStopDay, current.openAmount], [THROUGH, "80.00"], "(h) a aba mostra o que se deve");
  });

  test("T-11 mapa e vínculo com datas diferentes: a mesma fonte em todo lugar", async () => {
    for (const [mapDate, linkDate, stopDay] of [["2026-06-15", null, null], [null, "2026-06-16", "2026-06-16"], ["2026-06-15", "2026-06-18", "2026-06-18"]] as const) {
      const processId = await seed(own, { paidOn: mapDate });
      await link(own, await record(own, randomUUID(), linkDate, "2036-12-02T00:00:00Z"), processId); // importado por último: é ele que vale
      const label = `mapa ${mapDate}, vínculo ${linkDate}`;
      assert.equal((await review(own, processId)).legacy.paidOn, linkDate, label);
      await agree(own, processId, stopDay, label);
    }
  });

  test("T-12 data impossível ou futura não é pagamento", async () => {
    const org = await createOrg();
    for (const [paidOn, issue] of [["2026-06-31", "invalid"], ["2030-06-15", "future"]] as const) {
      const processId = await seed(org, { paidOn });
      const queued = async () => (await serviceAt(NOW).queue(org.actor, {})).data.find((row) => row.processId === processId)!.legacyPaidOn;
      assert.equal(await queued(), null, `${paidOn}: fila antes da conferência`);
      const { legacy } = await review(org, processId);
      assert.deepEqual([legacy.paidOn, legacy.paidOnIssue], [null, issue], paidOn);
      await agree(org, processId, null, paidOn);
      // Em 2031 o dia já chegou, mas na conferência ele era futuro: não passa a valer sozinho.
      mock.timers.enable({ apis: ["Date"], now: new Date("2031-01-10T15:00:00.000Z") });
      try {
        assert.equal(await engineStop(org, processId), null, `${paidOn}: relógio depois de 2030`);
      } finally {
        mock.timers.reset();
      }
      const afterwards = await serviceAt(new Date("2031-01-10T15:00:00.000Z")).queue(org.actor, {});
      assert.equal(afterwards.data.find((row) => row.processId === processId)!.legacyPaidOn, null, `${paidOn}: fila depois da conferência`);
    }
  });

  // ── corrida conferência × cobrança ────────────────────────────────────────────────────────────────────────────
  type Act = (tx: Prisma.TransactionClient) => Promise<unknown>;
  const checkAct = (processId: string): Act => (tx) => registerLegacyCheckInTx(tx, {
    tenantId: own.tenantId, processId, actor: own.actor, now: NOW, status: "confirmed", legacyBilledThrough: THROUGH, prepaid: false,
    otherCharges: { answer: "none", newItems: [], existingChargeIds: [] }, note: null, expectedCheckId: null,
  });
  const chargeAct = (processId: string): Act => (tx) => new PrismaChargeRepository(tx).createManualCharge({
    tenantId: own.tenantId, processId, kind: "ADDITIONAL", quantity: "1.00", unitAmount: "80.00", totalAmount: "80.00", currency: "BRL", actorId: own.userId, occurredAt: NOW,
  });

  /** `loser` abre a transação ANTES, mas pega a trava do processo DEPOIS: só é solto com `winner` já dono dela, e espera de fato. */
  async function raceAgainstStartOrder(winner: Act, loser: Act): Promise<void> {
    const gate = () => { let open!: () => void; const opened = new Promise<void>((resolve) => { open = resolve; }); return { open, opened }; };
    const [loserStarted, winnerLocked] = [gate(), gate()];
    const start: { loser?: Date; winner?: Date; loserPid?: number } = {};
    const begin = async (tx: Prisma.TransactionClient) => {
      await setTenantRlsContext(tx, own.tenantId);
      return (await tx.$queryRaw<Array<{ pid: number; started: Date }>>`SELECT pg_backend_pid() AS pid, now() AS started`)[0]!;
    };
    const waitsForLock = async (): Promise<boolean> => (await admin.$queryRaw<Array<{ waits: boolean }>>`
      SELECT cardinality(pg_blocking_pids(${start.loserPid!}::int)) > 0 AS waits`)[0]!.waits;
    const options = { maxWait: 10_000, timeout: 30_000 };
    const late = role.client.$transaction(async (tx) => {
      const mine = await begin(tx);
      [start.loser, start.loserPid] = [mine.started, mine.pid];
      loserStarted.open();
      await winnerLocked.opened;
      await loser(tx);
    }, options);
    const early = loserStarted.opened.then(() => new Promise((resolve) => setTimeout(resolve, 20))).then(() => role.client.$transaction(async (tx) => {
      start.winner = (await begin(tx)).started;
      await winner(tx);
      winnerLocked.open();
      const deadline = Date.now() + 15_000;
      while (!(await waitsForLock())) {
        assert.ok(Date.now() < deadline, "a segunda transação tem de esperar pela trava da primeira");
        await new Promise((resolve) => setTimeout(resolve, 10));
      }
    }, options));
    await Promise.all([late, early]);
    assert.ok(start.loser!.getTime() < start.winner!.getTime(), "quem perdeu a trava começou antes");
  }

  test("T-13 a conferência que esperou a trava conhece a cobrança que viu, mesmo tendo começado antes dela", async () => {
    const processId = await seed();
    await raceAgainstStartOrder(chargeAct(processId), checkAct(processId));
    assert.equal(await engineStop(own, processId), null, "havia dívida na hora da conferência");
    assert.equal(await sweep(own, processId), 5, "a diária corre");
    assert.equal((await review(own, processId)).currentPaidStop?.paidStopDay, null, "aba");
  });

  test("T-14 a cobrança que esperou a trava da conferência é posterior a ela, mesmo tendo começado antes", async () => {
    const processId = await seed();
    await raceAgainstStartOrder(checkAct(processId), chargeAct(processId));
    assert.equal(await engineStop(own, processId), THROUGH, "não havia dívida na hora da conferência");
    assert.equal(await sweep(own, processId, plus(60 * DAY)), 0, "a cobrança nova não religa a diária");
    assert.equal((await review(own, processId)).currentPaidStop?.paidStopDay, THROUGH, "aba");
  });

  // P-1223-A1 — quitação do reboque registrada DEPOIS da conferência com data informada ANTERIOR a ela: o
  // settled_at é a data informada (véspera), mas a parada olha a HORA DO REGISTRO (updated_at da linha, posterior
  // ao created_at da conferência). Sem essa régua, quitar o reboque em aberto confirma a parada sozinha: as 5
  // diárias já lançadas viram sobre-acumuladas (devido 0.00) e a conta morre com o veículo ainda no pátio.
  test("T-15 quitação registrada depois da conferência com data anterior não liga a parada nem zera diária lançada", async () => {
    const processId = await seed(); // pago no antigo em 14/06
    const removalId = await charge(processId, "150.00"); // reboque em aberto na conferência
    await register(own, processId); // conferência em 20/06 15:00: com dívida no ERP não há parada; lança 15 a 19
    assert.deepEqual(await dailies(processId), [["15", "16", "17", "18", "19"], "225.00"]);
    assert.equal(await engineStop(own, processId), null);
    // dias depois, pela API, quita só o reboque dizendo que o pagamento caiu na véspera da conferência
    // (19/06 no fim do expediente de São Paulo = 2026-06-20T02:59:59.999Z)
    await settle(processId, [removalId], new Date("2026-06-20T02:59:59.999Z"));
    assert.equal(await engineStop(own, processId), null, "a parada olha a hora do registro, não a data informada");
    assert.deepEqual(await dailies(processId), [["15", "16", "17", "18", "19"], "225.00"], "a diária já lançada não é zerada");
    assert.equal(await sweep(own, processId, plus(5 * DAY)), 5, "a conta segue: 20 a 24");
    assert.deepEqual(await dailies(processId), [["15", "16", "17", "18", "19", "20", "21", "22", "23", "24"], "450.00"]);
  });

  test("P-1223-A1: o registro da baixa usa a hora da escrita, mesmo em transação iniciada antes da conferência", async () => {
    const processId = await seed();
    const removalId = await charge(processId, "150.00");
    await role.client.$transaction(async (tx) => {
      await setTenantRlsContext(tx, own.tenantId);
      await register(own, processId);
      await new PrismaChargeRepository(tx).settleProcess({
        tenantId: own.tenantId, processId, estornos: [], actorId: own.userId,
        occurredAt: plus(-DAY), onlyChargeIds: [removalId],
      });
      const [row] = await tx.$queryRaw<Array<{ registeredAfterTransactionStart: boolean }>>`
        SELECT updated_at > transaction_timestamp() AS "registeredAfterTransactionStart"
        FROM process_charges WHERE tenant_id = ${own.tenantId}::uuid AND id = ${removalId}::uuid
      `;
      assert.equal(row?.registeredAfterTransactionStart, true);
    });
    assert.equal(await engineStop(own, processId), null);
    assert.deepEqual(await dailies(processId), [["15", "16", "17", "18", "19"], "225.00"]);
  });
}
