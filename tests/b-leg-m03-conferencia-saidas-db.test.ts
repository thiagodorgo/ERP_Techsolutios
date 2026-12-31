import { insertFilialSql } from "./helpers/yard-branch-seed.js";
import { localDateStr } from "../src/modules/charging/charge.accrual.js";
import "dotenv/config";

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test, { after, before } from "node:test";
import pg from "pg";

import { createPrismaClient } from "../src/database/pg-connection.js";
import { RlsPrismaChargeRepository } from "../src/modules/charging/charge-prisma.repository.js";
import { ChargeService } from "../src/modules/charging/charge.service.js";
import { RlsPrismaAuctionSettlementRepository } from "../src/modules/auction/auction-settlement-prisma.repository.js";
import { distributeCascade } from "../src/modules/auction/auction.settlement.repository.js";
import { RlsPrismaAuctionRepository } from "../src/modules/auction/auction-prisma.repository.js";
import { ImpoundExitService } from "../src/modules/impound/impound.exit.service.js";
import { RlsPrismaImpoundRepository } from "../src/modules/impound/impound-prisma.repository.js";
import { ImpoundService } from "../src/modules/impound/impound.service.js";
import type { ImpoundActorContext } from "../src/modules/impound/impound.types.js";
import { createEphemeralRole, type EphemeralRole } from "./helpers/auth-identity-fixture.js";
import { createPrismaLegacyBilledPeriodReader, isLegacyPaidInFull } from "../src/modules/release/release-legacy-billed-period.js";
import { authorizedExit, exitAuthorization, judicialMandado } from "./helpers/exit-authorization.js";

// B-LEG-M03-CONFERENCIA-PERIODO (F1) — T-22: veículo do sistema antigo não sai sem conferência, e o conferido sai com as
// diárias até o instante. Semeadura própria (banco só migrado); papel SEM contorno de RLS.
const url = process.env.DATABASE_URL;
const APP = "conferencia-saidas-svc";
const DAY = 86_400_000;

if (!url) {
  test("B-LEG-M03-CONFERENCIA saidas db requer DATABASE_URL", { skip: "backend-postgres fornece banco migrado" });
} else {
  const admin = createPrismaClient(url);
  const tenantId = randomUUID();
  const userId = randomUUID();
  const actor: ImpoundActorContext = {
    tenantId, userId, roles: ["manager"], permissions: ["impound:read", "impound:transition", "release:process", "release:approve"] as ImpoundActorContext["permissions"],
  };
  let role: EphemeralRole;
  let repository: RlsPrismaImpoundRepository;
  let charges: ChargeService;
  let impound: ImpoundService;
  let profileId = "";
  let batchId = "";
  let tariffId = "";
  let priced = true;
  let yardId = "";
  let areaId = "";
  let destinationYardId = "";
  let destinationAreaId = "";

  type Origin = "mapped" | "promoted" | "common";
  type Seeded = { readonly id: string; readonly enteredAt: Date; readonly spotId: string };

  async function confer(processId: string, status: "confirmed" | "divergent", through?: string): Promise<void> {
    await admin.legacyBilledPeriodCheck.create({ data: {
      tenant_id: tenantId, impound_process_id: processId, status, checked_by: userId,
      legacy_billed_through: through ? new Date(`${through}T00:00:00.000Z`) : null, other_charges: status === "confirmed" ? "none" : null,
    } });
  }

  async function seed(origin: Origin, days = 6): Promise<Seeded> {
    const enteredAt = new Date(Date.now() - (days * DAY + 3_600_000));
    const process = await admin.impoundProcess.create({ data: {
      tenant_id: tenantId, profile_id: profileId, yard_id: yardId, origin_authority: "Autoridade", vehicle_plate: randomUUID().slice(0, 7),
      status: "ACTIVE_CUSTODY", entered_at: enteredAt, regime_scope: "PUBLIC_AGREEMENT", regime_owner_notif_days: 10,
      regime_notice_edict_day: 30, regime_auction_eligible_day: 60, regime_auction_edict_business_days: 15,
      regime_daily_model: "ROLLING_24H", regime_daily_cap: "SIX_MONTHS", regime_release_requirements: [],
    } });
    const key = randomUUID();
    const spot = await admin.yardSpot.create({ data: { tenant_id: tenantId, area_id: areaId, code: key.slice(0, 8), status: "OCCUPIED", current_process_id: process.id } });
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
    return { id: process.id, enteredAt, spotId: spot.id };
  }

  async function snapshot(seeded: Seeded) {
    const where = { tenant_id: tenantId, process_id: seeded.id };
    const [process, spot, exits, events, posted, linked] = await Promise.all([
      admin.impoundProcess.findUniqueOrThrow({ where: { id: seeded.id } }),
      admin.yardSpot.findUniqueOrThrow({ where: { id: seeded.spotId } }),
      admin.processExit.count({ where }),
      admin.custodyEvent.count({ where }),
      admin.processCharge.count({ where }),
      admin.impoundProcess.count({ where: { tenant_id: tenantId, origin_process_id: seeded.id } }),
    ]);
    return { status: process.status, frozen: process.frozen_at, head: process.custody_hash_head, spot: spot.current_process_id, exits, events, posted, linked };
  }

  const otherDestination = async (processId: string) => impound.exitToOtherDestination(actor, processId, {
    destination_type: "OTHER", exit_at: new Date().toISOString(), reason: "Saída de teste", ...(await authorizedExit({ tenantId }, processId, admin)),
    same_person_reason: "Quem conferiu estava só no plantão",
  });

  // As duas saídas direto no repositório: a trava que vale é a de dentro da transação.
  const lockedOtherDestination = async (processId: string) => repository.performOtherDestinationExit({
    tenantId, processId, destinationType: "OTHER", exitAt: new Date(), reason: "Saída de teste", actorId: userId, recordedAt: new Date(),
    authorization: { ...(await exitAuthorization({ tenantId }, processId, admin)), samePersonReason: "Quem conferiu estava só no plantão" },
  });
  const lockedJudicial = async (processId: string) => repository.performJudicialExit({
    tenantId, processId, courtCaseNumber: "0001234-56.2026.8.26.0100", courtName: "1ª Vara Cível", officerName: "Oficial de Justiça",
    officerFunctionalId: "FUNC-1", orderReference: "Ofício 1/2026", exitAt: new Date(),
    orderDocumentId: (await judicialMandado({ tenantId }, processId, admin)).document_id,
    debtOpenAmount: "270.00", debtSnapshot: {}, actorId: userId, recordedAt: new Date(),
  });

  const reasonIs = (reason: string) => (error: unknown): boolean =>
    (error as { statusCode?: number }).statusCode === 409 && (error as { reason?: string }).reason === reason;
  const localDay = (instant: Date): string => new Intl.DateTimeFormat("en-CA", { timeZone: "America/Sao_Paulo" }).format(instant);
  const dailies = (processId: string) => admin.processCharge.count({ where: { tenant_id: tenantId, process_id: processId, kind: "DAILY" } });

  before(async () => {
    await admin.tenant.create({ data: { id: tenantId, name: "Conferência saídas", slug: `conf-saidas-${tenantId.slice(0, 8)}` } });
    await admin.user.create({ data: { id: userId, tenant_id: tenantId, name: "Quem confere", email: `saidas-${userId.slice(0, 8)}@example.com` } });
    await admin.userAccessScope.create({ data: { tenant_id: tenantId, user_id: userId, scope_type: "ORGANIZATION", created_by: userId, updated_by: userId } });
    const catalog = await admin.serviceCatalog.create({ data: { tenant_id: tenantId, name: "Diária" } });
    profileId = (await admin.jurisdictionProfile.create({ data: {
      tenant_id: tenantId, name: "Perfil", scope: "PUBLIC_AGREEMENT", release_requirements: [], daily_service_catalog_id: catalog.id,
    } })).id;
    const table = await admin.priceTable.create({ data: { tenant_id: tenantId, name: "Tabela", currency: "BRL", status: "published", is_active: true } });
    tariffId = (await admin.tariff.create({ data: {
      tenant_id: tenantId, price_table_id: table.id, service_catalog_id: catalog.id, name: "Diária", billing_mode: "DAILY", unit_price: "45.00",
      currency: "BRL", origin: "test", status: "active", is_active: true,
    } })).id;
    yardId = (await admin.yard.create({ data: { tenant_id: tenantId, branch_id: await insertFilialSql(admin, tenantId), name: "Pátio origem", address: "Endereço origem" } })).id;
    destinationYardId = (await admin.yard.create({ data: { tenant_id: tenantId, branch_id: await insertFilialSql(admin, tenantId), name: "Pátio destino", address: "Endereço destino" } })).id;
    areaId = (await admin.yardArea.create({ data: { tenant_id: tenantId, yard_id: yardId, kind: "BLOCK", name: "Origem" } })).id;
    destinationAreaId = (await admin.yardArea.create({ data: { tenant_id: tenantId, yard_id: destinationYardId, kind: "BLOCK", name: "Destino" } })).id;
    batchId = (await admin.legacyImportBatch.create({ data: {
      tenant_id: tenantId, source_snapshot: "saidas", extractor_version: "1", transformer_version: "1", dictionary_version: "1", scope: "archive",
    } })).id;
    role = await createEphemeralRole(admin, url, (roleUrl) => createPrismaClient(`${roleUrl}${roleUrl.includes("?") ? "&" : "?"}application_name=${APP}`));
    repository = new RlsPrismaImpoundRepository(role.client);
    charges = new ChargeService(new RlsPrismaChargeRepository(role.client), async () => (priced ? { id: tariffId, unitPrice: 45, currency: "BRL" } : undefined) as never);
    impound = new ImpoundService(repository, undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined,
      (tenant, processId, exitAt, actorId) => charges.closeLegacyDailiesForExit(tenant, processId, exitAt, actorId));
  });

  after(async () => {
    try { await role?.drop(); } finally { await admin.$disconnect(); }
  });

  test("saidas db: pendente nao sai por outro destino nem por ordem judicial", async () => {
    for (const status of ["pending", "divergent"] as const) {
      const seeded = await seed("mapped");
      if (status === "divergent") await confer(seeded.id, "divergent", localDay(new Date()));
      const untouched = await snapshot(seeded);
      for (const [label, exit] of [
        ["outro destino", otherDestination],
        ["outro destino, sob a trava", lockedOtherDestination], ["ordem judicial, sob a trava", lockedJudicial],
      ] as const) {
        await assert.rejects(exit(seeded.id), reasonIs("legacy_billed_period_unconfirmed"), `${status}: ${label}`);
        assert.deepEqual(await snapshot(seeded), untouched, `${status}: ${label} não grava nada`);
      }
    }
  });

  test("saidas db: conferido sai com as diarias ate o instante; sem tarifa nao sai", async () => {
    // Conferido, com a varredura atrasada: nenhuma diária no livro. O antigo cobrou os 2 primeiros dias; o ERP deve 4.
    const seeded = await seed("mapped");
    await confer(seeded.id, "confirmed", localDay(new Date(seeded.enteredAt.getTime() + DAY)));
    const untouched = await snapshot(seeded);
    priced = false;
    try {
      await assert.rejects(otherDestination(seeded.id), reasonIs("legacy_daily_charges_unpostable"));
      assert.deepEqual(await snapshot(seeded), untouched);
    } finally {
      priced = true;
    }
    assert.equal((await otherDestination(seeded.id)).process.status, "TRANSFERRED_OUT");
    assert.equal(await dailies(seeded.id), 4);
  });

  test("saidas db: divergente registrado enquanto a saida espera a trava", async () => {
    // Leilão: a conta foi feita com "nada cobrado" (6 diárias no livro) e é idêntica depois de virar divergente; só o
    // estado relido sob a trava pode recusar. Um caso por ato, cada um com o controle sem corrida.
    const now = new Date();
    const auction = new RlsPrismaAuctionRepository(role.client);
    const settlements = new RlsPrismaAuctionSettlementRepository(role.client);
    // Quem vende não é quem confirma o pagamento.
    const sellerId = (await admin.user.create({ data: { tenant_id: tenantId, name: "Quem vendeu", email: `venda-${randomUUID().slice(0, 8)}@example.com` } })).id;
    const act = (seeded: Seeded) => ({
      tenantId, processId: seeded.id, actorId: userId, occurredAt: now,
      chargeBasis: { expectedDailyCount: 6, enteredAt: seeded.enteredAt, frozenAt: now },
    });
    const place = (seeded: Seeded, status: string, frozen = false) =>
      admin.impoundProcess.update({ where: { id: seeded.id }, data: { status, ...(frozen ? { frozen_at: now } : {}) } });
    const edict = (seeded: Seeded, round: number, status: string) => admin.auctionEdict.create({ data: {
      tenant_id: tenantId, process_id: seeded.id, round_number: round, classification: "CONSERVED", appraisal_amount: "10000.00", min_bid_amount: "5000.00",
      edict_reference: `EDITAL-${round}`, published_at: new Date(now.getTime() - 30 * DAY), business_days: 15, status,
    } });
    const attempt = (seeded: Seeded, round: number, outcome: "SOLD" | "DESERTED") => admin.auctionAttempt.create({ data: {
      tenant_id: tenantId, process_id: seeded.id, round_number: round, outcome,
      ...(outcome === "SOLD" ? { winner_ref: "Arrematante", sold_amount: "8000.00", sale_note_reference: "NOTA-1", recorded_by: sellerId } : {}),
    } });
    const claims = [
      { kind: "AUCTION_COST", claimCents: 0 }, { kind: "REMOVAL_STORAGE", claimCents: 27_000 }, { kind: "VEHICLE_TAXES", claimCents: 0 },
      { kind: "PRIORITY_CREDITORS", claimCents: 0 }, { kind: "REALIZING_AGENCY_FINES", claimCents: 0 }, { kind: "OTHER_SNT_FINES", claimCents: 0 },
      { kind: "OTHER_DEBITS", claimCents: 0 },
    ] as const;

    type Race = { name: string; from: string; to: string; refusal: string; days?: number; prepare?: (seeded: Seeded) => Promise<unknown>; exit: (seeded: Seeded) => Promise<unknown> };
    const races: readonly Race[] = [
      { name: "outro destino", from: "ACTIVE_CUSTODY", to: "TRANSFERRED_OUT", refusal: "legacy_billed_period_unconfirmed", exit: (s) => lockedOtherDestination(s.id) },
      { name: "ordem judicial", from: "ACTIVE_CUSTODY", to: "RELEASED_BY_COURT", refusal: "legacy_billed_period_unconfirmed", exit: (s) => lockedJudicial(s.id) },
      { name: "reciclagem por inservível", from: "ACTIVE_CUSTODY", to: "DIRECT_RECYCLING", days: 70,
        // As diárias se fecham dentro do próprio ato: o divergente relido sob a trava já recusa nesse fechamento.
        refusal: "auction_daily_charges_unpostable",
        // O prazo legal corre do aviso de recebimento: entrada há 70 dias, aviso no dia seguinte.
        prepare: async (s) => {
          const issuedAt = new Date(s.enteredAt.getTime() + 3_600_000);
          const notice = await admin.processNotification.create({ data: { tenant_id: tenantId, process_id: s.id, kind: "OWNER_INITIAL", status: "ISSUED", channel: "POSTAL", due_at: issuedAt, issued_at: issuedAt } });
          await admin.processNotificationDispatch.create({ data: {
            tenant_id: tenantId, process_id: s.id, notification_id: notice.id, sequence: 1, channel: "POSTAL", recipient_label: "Destinatário sintético", ar_number: "AR-1",
            sent_at: issuedAt, returned_at: new Date(s.enteredAt.getTime() + DAY), result: "REFUSED", returned_by: userId, created_by: userId,
          } });
        },
        exit: (s) => auction.reclassifyUnrecoverableAtomic({ ...act(s), expectedFrom: "ACTIVE_CUSTODY", legalAct: { legalBasis: "UNRECOVERABLE", authorityReference: "Ato de destinação sintético", reason: "Laudo sintético" } }) },
      { name: "reciclagem de sucata", from: "AUCTION_ELIGIBLE", to: "DIRECT_RECYCLING", refusal: "auction_gate_unresolved",
        prepare: async (s) => {
          for (const round of [1, 2]) { await edict(s, round, "DESIGNATED"); await attempt(s, round, "DESERTED"); }
          await place(s, "AUCTION_ELIGIBLE");
        },
        exit: (s) => auction.reclassifyScrapAtomic({ ...act(s), expectedFrom: "AUCTION_ELIGIBLE", maxAttempts: 2 }) },
      { name: "venda", from: "LOTTED", to: "AUCTIONED", refusal: "auction_gate_unresolved",
        prepare: async (s) => { await edict(s, 1, "LOTTED"); await place(s, "LOTTED"); },
        exit: (s) => auction.recordSaleAtomic({ ...act(s), expectedFrom: "LOTTED", roundNumber: 1, winnerRef: "Arrematante", soldAmount: "8000.00", saleNoteReference: "NOTA-1", auctionOn: localDateStr(now, "America/Sao_Paulo") }) },
      { name: "fechamento", from: "AUCTIONED", to: "AUCTION_CLOSED", refusal: "auction_gate_unresolved",
        prepare: async (s) => { await edict(s, 1, "LOTTED"); await attempt(s, 1, "SOLD"); await place(s, "AUCTIONED", true); },
        exit: (s) => auction.closeAuctionAtomic({ ...act(s), expectedFrom: "AUCTIONED", roundNumber: 1 }) },
      { name: "distribuição", from: "AUCTION_CLOSED", to: "AUCTION_CLOSED", refusal: "settlement_gate_unresolved",
        prepare: async (s) => { await attempt(s, 1, "SOLD"); await place(s, "AUCTION_CLOSED", true); },
        exit: (s) => settlements.distributeSettlementAtomic({
          ...act(s), expectedFrom: "AUCTION_CLOSED", soldRound: 1, hammerCents: 800_000, ...distributeCascade(800_000, claims),
          auctionCostCents: 0, removalStorageCents: 27_000, currency: "BRL", ownerNotifyDueAt: new Date(now.getTime() + 30 * DAY), ownerClaimExpiresAt: new Date(now.getTime() + 1_825 * DAY),
        }) },
    ];
    const ready = async (race: Race): Promise<Seeded> => {
      const seeded = await seed("mapped", race.days);
      // Com entrada mais antiga, o sistema antigo cobrou tudo menos os 6 últimos dias.
      await confer(seeded.id, "confirmed", race.days ? localDay(new Date(seeded.enteredAt.getTime() + (race.days - 7) * DAY)) : undefined);
      assert.equal((await charges.accrueProcess(tenantId, seeded.id, now)).accrued, 6, race.name);
      await race.prepare?.(seeded);
      return seeded;
    };

    for (const race of races) {
      const control = await ready(race);
      await race.exit(control);
      assert.equal((await snapshot(control)).status, race.to, `${race.name}: sem a corrida, o conferido segue`);

      const seeded = await ready(race);
      const untouched = await snapshot(seeded);
      const writer = new pg.Client({ connectionString: url });
      const monitor = new pg.Client({ connectionString: url });
      await Promise.all([writer.connect(), monitor.connect()]);
      let open = false;
      try {
        await writer.query("BEGIN");
        open = true;
        const pid = Number((await writer.query("SELECT pg_backend_pid() AS pid")).rows[0].pid);
        await writer.query("SELECT id FROM impound_processes WHERE tenant_id = $1::uuid AND id = $2::uuid FOR UPDATE", [tenantId, seeded.id]);
        await writer.query(
          "INSERT INTO legacy_billed_period_checks (tenant_id, impound_process_id, status, checked_by) VALUES ($1::uuid,$2::uuid,'divergent',$3::uuid)",
          [tenantId, seeded.id, userId],
        );
        let settled = false;
        const operation = race.exit(seeded).finally(() => { settled = true; });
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
        assert.equal(blocked, true, `${race.name}: barreira não atingida`);
        await writer.query("COMMIT");
        open = false;
        await assert.rejects(operation, reasonIs(race.refusal), race.name);
        assert.deepEqual(await snapshot(seeded), untouched, `${race.name}: nada foi gravado`);
      } finally {
        if (open) await writer.query("ROLLBACK");
        await Promise.all([writer.end(), monitor.end()]);
      }
    }
  });

  test("saidas db: promovido pendente bloqueia saidas e nao altera o processo", async () => {
    const promoted = await seed("promoted");
    const before = await snapshot(promoted);
    await assert.rejects(lockedOtherDestination(promoted.id), reasonIs("legacy_billed_period_unconfirmed"));
    await assert.rejects(lockedJudicial(promoted.id), reasonIs("legacy_billed_period_unconfirmed"));
    assert.deepEqual(await snapshot(promoted), before);
    await confer(promoted.id, "confirmed", localDay(new Date()));
    assert.equal((await otherDestination(promoted.id)).process.status, "TRANSFERRED_OUT");
  });

  test("saidas db: comum sai como antes, inclusive por ordem judicial", async () => {
    for (const origin of ["common"] as const) {
      const leaving = await seed(origin);
      assert.equal((await otherDestination(leaving.id)).process.status, "TRANSFERRED_OUT", origin);
      assert.equal(await dailies(leaving.id), 6, "a saída lança os dias vencidos de todo veículo: eles entram na dívida gravada");

      const ordered = await seed(origin);
      // T35/EF-2 (devlib2b): a própria saída judicial apura o que falta até a hora do registro — não há pré-apuração
      // aqui; sem o conserto a Porta de diárias fica shortfall e recusa 409 (controle vermelho→verde do conserto).
      const judicial = new ImpoundExitService(repository, (t, p, now) => charges.getReleaseChargeState(t, p, now), (t, p) => charges.getPublicSummary(t, p), (t, p, now, actorId) => charges.accrueProcess(t, p, now, actorId));
      const process = await repository.findProcessById(tenantId, ordered.id);
      const result = await judicial.exitByCourtOrder(actor, process!, {
        court_case_number: "0001234-56.2026.8.26.0100", court_name: "1ª Vara Cível", officer_name: "Oficial de Justiça",
        officer_functional_id: "FUNC-1", order_reference: "Ofício 1/2026", exit_at: new Date().toISOString(),
        ...(await judicialMandado({ tenantId }, ordered.id, admin)),
      });
      assert.equal(result.process.status, "RELEASED_BY_COURT", origin);
      assert.equal(result.exit.debtOpenAmount, "270.00", origin);
      assert.equal(await dailies(ordered.id), 6, "a saída judicial lança os dias vencidos até a hora do registro");
    }
  });

  // G3 P-JUDICIAL-PAGO-NO-ANTIGO — quem pagou TUDO no sistema antigo sai por ordem judicial SEM cobrar de novo:
  // zero cobrança lançada e débito zero deixam de recusar quando o processo é "pago no antigo" (conferido + through +
  // sem outras cobranças + sem diária esperada). A ficha antiga registra o pagamento em ve_data_pagto.
  test("saidas db: pago no antigo sai por ordem judicial sem cobrar de novo (G3)", async () => {
    const seeded = await seed("mapped");
    const map = await admin.legacyRecordMap.findFirstOrThrow({ where: { target_id: seeded.id } });
    await admin.historicalRecord.create({ data: {
      tenant_id: tenantId, source_system: "patio_legacy", source_table: "veiculos", source_key: map.source_key,
      record_class: "work", period_state: "historical",
      payload: { ve_data_pagto: localDay(new Date()) }, payload_schema_version: "veiculos@1", import_batch_id: batchId,
    } });
    await confer(seeded.id, "confirmed", localDay(new Date()));

    const legacyPaidInFullPort = async (tenant: string, processId: string, expectedDailyCount: number) =>
      isLegacyPaidInFull(await createPrismaLegacyBilledPeriodReader(role.client)(tenant, processId), expectedDailyCount);

    const judicial = new ImpoundExitService(
      repository,
      (t, p, now) => charges.getReleaseChargeState(t, p, now),
      (t, p) => charges.getPublicSummary(t, p),
      (t, p, now, aid) => charges.accrueProcess(t, p, now, aid),
      legacyPaidInFullPort,
    );
    const process = await repository.findProcessById(tenantId, seeded.id);
    const result = await judicial.exitByCourtOrder(actor, process!, {
      court_case_number: "0001234-56.2026.8.26.0100", court_name: "1ª Vara Cível", officer_name: "Oficial de Justiça",
      officer_functional_id: "FUNC-1", order_reference: "Ofício 1/2026", exit_at: new Date().toISOString(),
      ...(await judicialMandado({ tenantId }, seeded.id, admin)),
    });
    assert.equal(result.process.status, "RELEASED_BY_COURT");
    assert.equal(result.exit.debtOpenAmount, "0.00", "pago no antigo sai sem cobrar de novo");
    assert.equal(await dailies(seeded.id), 0, "não lança diária nova");
  });
}
