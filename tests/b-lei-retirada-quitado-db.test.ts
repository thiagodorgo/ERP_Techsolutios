// B-LEI-RETIRADA-QUITADO — T-01/T-04/T-05/T-06/T-09 (banco): quem quitou tudo sai do lote.
// Núcleo `withdrawAfterFullSettlementAtomic` (porta da quitação) e `withdrawSettledAtomic` (retirada à mão),
// mais a trava de inclusão (`addLot`/`addLots` recusam quitado) e os leitores de lote ativo.
import { localDateStr } from "../src/modules/charging/charge.accrual.js";
import "dotenv/config";

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test, { after } from "node:test";

const connectionString = process.env.DATABASE_URL;

if (!connectionString) {
  test("b-lei-retirada-quitado-db exige DATABASE_URL", { skip: "Defina DATABASE_URL para executar a suíte -db." });
} else {
  process.env.CORE_SAAS_PERSISTENCE = "prisma";
  process.env.LOG_LEVEL ??= "silent";

  const { createPrismaClient } = await import("../src/database/pg-connection.js");
  const { withTenantRls } = await import("../src/database/rls.js");
  const { PrismaAuctionRepository, RlsPrismaAuctionEventRepository } = await import("../src/modules/auction/auction-prisma.repository.js");
  const { createEphemeralRole } = await import("./helpers/auth-identity-fixture.js");

  const admin = createPrismaClient(connectionString);
  const url = connectionString; // estreito para string (fecha a cláusula dentro dos helpers).
  const tenantIds: string[] = [];
  let role: Awaited<ReturnType<typeof createEphemeralRole>> | undefined;
  let roleReady: Promise<Awaited<ReturnType<typeof createEphemeralRole>>> | undefined;

  async function ephemeralRole() {
    roleReady ??= createEphemeralRole(admin, url);
    role = await roleReady;
    return role;
  }

  after(async () => {
    if (tenantIds.length > 0) {
      const tables = await admin.$queryRaw<Array<{ table_name: string }>>`
        SELECT DISTINCT c.table_name FROM information_schema.columns c
        JOIN information_schema.tables t ON t.table_schema = c.table_schema AND t.table_name = c.table_name AND t.table_type = 'BASE TABLE'
        WHERE c.table_schema = 'public' AND c.column_name = 'tenant_id' AND c.data_type = 'uuid' AND c.table_name <> 'tenants'`;
      await admin.$transaction(async (tx) => {
        await tx.$executeRawUnsafe("SET LOCAL session_replication_role = replica");
        for (const { table_name: table } of tables) {
          await tx.$executeRawUnsafe(`DELETE FROM "${table}" WHERE tenant_id = ANY($1::uuid[])`, tenantIds);
        }
        await tx.$executeRawUnsafe("DELETE FROM tenants WHERE id = ANY($1::uuid[])", tenantIds);
      }, { timeout: 120_000 });
    }
    await role?.drop();
    await admin.$disconnect();
  });

  async function createTenant(): Promise<string> {
    const slug = `lq-db-${randomUUID().slice(0, 8)}`;
    const tenant = await admin.tenant.create({ data: { name: `Retirada Quitação ${slug}`, slug } });
    tenantIds.push(tenant.id);
    return tenant.id;
  }

  async function createUser(tenantId: string): Promise<string> {
    const user = await admin.user.create({ data: { tenant_id: tenantId, name: "Operador", email: `lq-db-${randomUUID().slice(0, 8)}@test.invalid`, status: "active" } });
    return user.id;
  }

  async function createProfile(tenantId: string): Promise<string> {
    const profile = await admin.jurisdictionProfile.create({
      data: { tenant_id: tenantId, name: `Perfil ${randomUUID().slice(0, 8)}`, scope: "PUBLIC_AGREEMENT",
        daily_model: "ROLLING_24H", daily_cap: "SIX_MONTHS" },
    });
    return profile.id;
  }

  // Abertura de processo pelo SQL (o regime NOT NULL é estampado pelo gatilho impound_process_regime_stamp).
  async function createProcess(tenantId: string, profileId: string, status: string): Promise<string> {
    const rows = await admin.$queryRawUnsafe<Array<{ id: string }>>(
      `INSERT INTO impound_processes (tenant_id, profile_id, origin_authority, vehicle_unidentified, unidentified_reason,
         status, entered_at, custody_seq_head, custody_hash_head)
       VALUES ($1::uuid, $2::uuid, 'Autoridade', true, 'Sem id', $3, now() - interval '90 day', 0, NULL) RETURNING id`,
      tenantId, profileId, status,
    );
    return rows[0].id;
  }

  async function createEvent(tenantId: string, userId: string, auctionOnExpr: string): Promise<string> {
    const rows = await admin.$queryRawUnsafe<Array<{ id: string }>>(
      `INSERT INTO auction_events (tenant_id, name, auction_on, status, version, client_action_id, created_by, updated_by)
       VALUES ($1::uuid, $2, ${auctionOnExpr}, 'DRAFT', 1, gen_random_uuid(), $3::uuid, $3::uuid) RETURNING id`,
      tenantId, `Leilão ${randomUUID().slice(0, 8)}`, userId,
    );
    return rows[0].id;
  }

  // Uma exigível quitada (kind <> ADJUSTMENT e settled_at preenchido) satisfaz areDebtsSettled.
  async function settleCharge(tenantId: string, processId: string, userId: string): Promise<void> {
    await admin.$executeRawUnsafe(
      `INSERT INTO process_charges (tenant_id, process_id, kind, period_seq, ref_date, quantity, unit_amount, total_amount, settled_at, created_by, updated_by)
       VALUES ($1::uuid, $2::uuid, 'DAILY', 1, CURRENT_DATE, 1, 100.00, 100.00, now(), $3::uuid, $3::uuid)`,
      tenantId, processId, userId,
    );
  }

  async function createLot(tenantId: string, eventId: string, processId: string, userId: string): Promise<string> {
    const rows = await admin.$queryRawUnsafe<Array<{ id: string }>>(
      `INSERT INTO auction_lots (tenant_id, event_id, process_id, status, created_by, updated_by)
       VALUES ($1::uuid, $2::uuid, $3::uuid, 'PLANNED', $4::uuid, $4::uuid) RETURNING id`,
      tenantId, eventId, processId, userId,
    );
    return rows[0].id;
  }

  async function lotRow(lotId: string) {
    const rows = await admin.$queryRawUnsafe<Array<{ status: string; withdrawn_at: unknown; withdraw_reason: string | null }>>(
      "SELECT status, withdrawn_at, withdraw_reason FROM auction_lots WHERE id = $1::uuid", lotId,
    );
    return rows[0];
  }

  async function processStatus(processId: string): Promise<string> {
    const rows = await admin.$queryRawUnsafe<Array<{ status: string }>>(
      "SELECT status FROM impound_processes WHERE id = $1::uuid", processId,
    );
    return rows[0].status;
  }

  async function chainOf(tenantId: string, processId: string): Promise<Array<{ type: string }>> {
    return admin.$queryRawUnsafe<Array<{ type: string }>>(
      "SELECT type FROM custody_events WHERE tenant_id = $1::uuid AND process_id = $2::uuid ORDER BY seq", tenantId, processId,
    );
  }

  async function withdrawAfter(tenantId: string, processId: string, actorId: string) {
    return withTenantRls(role!.client, tenantId, (tx) =>
      new PrismaAuctionRepository(tx).withdrawAfterFullSettlementAtomic({ tenantId, processId, actorId, occurredAt: new Date() }));
  }

  test("T-01 quitou tudo: em custódia e em preparação, lote retirado e um registro na cadeia íntegra", async () => {
    await ephemeralRole();
    const tenantId = await createTenant();
    const userId = await createUser(tenantId);
    const profileId = await createProfile(tenantId);

    // (a) ACTIVE_CUSTODY — situação NÃO muda; um ADJUSTMENT na cadeia.
    const custody = await createProcess(tenantId, profileId, "ACTIVE_CUSTODY");
    const eventA = await createEvent(tenantId, userId, "now() + interval '30 day'");
    const lotA = await createLot(tenantId, eventA, custody, userId);
    await settleCharge(tenantId, custody, userId);
    const resultA = await withdrawAfter(tenantId, custody, userId);
    assert.equal(resultA.withdrawn, true);
    assert.deepEqual(resultA.lotIds, [lotA]);
    const rowA = await lotRow(lotA);
    assert.equal(rowA.status, "PLANNED", "status continua PLANNED");
    assert.ok(rowA.withdrawn_at !== null, "withdrawn_at preenchido");
    assert.equal(rowA.withdraw_reason, "owner_settled_before_auction");
    assert.equal(await processStatus(custody), "ACTIVE_CUSTODY", "situação não muda em custódia");
    const chainA = await chainOf(tenantId, custody);
    assert.equal(chainA.length, 1, "um único registro na cadeia");
    assert.equal(chainA[0].type, "ADJUSTMENT");

    // (b) AUCTION_PREP — volta à custódia normal e registra STATUS_CHANGE, mesmo sem lote a marcar.
    const prep = await createProcess(tenantId, profileId, "AUCTION_PREP");
    const eventB = await createEvent(tenantId, userId, "now() + interval '30 day'");
    await createLot(tenantId, eventB, prep, userId);
    await settleCharge(tenantId, prep, userId);
    const resultB = await withdrawAfter(tenantId, prep, userId);
    assert.equal(resultB.withdrawn, true);
    assert.equal(await processStatus(prep), "ACTIVE_CUSTODY", "volta à custódia normal");
    const chainB = await chainOf(tenantId, prep);
    assert.equal(chainB.length, 1);
    assert.equal(chainB[0].type, "STATUS_CHANGE");
  });

  test("T-04 sai do leilão futuro e o passado não muda, em custódia e em preparação", async () => {
    await ephemeralRole();
    const tenantId = await createTenant();
    const userId = await createUser(tenantId);
    const profileId = await createProfile(tenantId);

    // Custódia — leilão FUTURO: sai (corte por data deixa passar).
    const custodyFuture = await createProcess(tenantId, profileId, "ACTIVE_CUSTODY");
    const evFuture = await createEvent(tenantId, userId, "now() + interval '10 day'");
    const lotFuture = await createLot(tenantId, evFuture, custodyFuture, userId);
    await settleCharge(tenantId, custodyFuture, userId);
    const r1 = await withdrawAfter(tenantId, custodyFuture, userId);
    assert.equal(r1.withdrawn, true);
    assert.ok((await lotRow(lotFuture)).withdrawn_at !== null, "lote de leilão FUTURO sai");

    // Custódia — leilão JÁ ACONTECEU: NÃO é reescrito (corte por data barra), nenhum registro na cadeia.
    const custodyPast = await createProcess(tenantId, profileId, "ACTIVE_CUSTODY");
    const evPast = await createEvent(tenantId, userId, "now() - interval '10 day'");
    const lotPast = await createLot(tenantId, evPast, custodyPast, userId);
    await settleCharge(tenantId, custodyPast, userId);
    const r2 = await withdrawAfter(tenantId, custodyPast, userId);
    assert.equal(r2.withdrawn, false, "leilão passado não é marcado em custódia");
    assert.deepEqual(r2.lotIds, []);
    assert.equal((await lotRow(lotPast)).withdrawn_at, null, "lote passado continua ativo");
    assert.equal((await chainOf(tenantId, custodyPast)).length, 0, "sem registro na cadeia sem lote a marcar");

    // Preparação — leilão JÁ ACONTECEU: o lote não sai, mas a situação volta à custódia (STATUS_CHANGE).
    const prepPast = await createProcess(tenantId, profileId, "AUCTION_PREP");
    const evPrepPast = await createEvent(tenantId, userId, "now() - interval '10 day'");
    const lotPrepPast = await createLot(tenantId, evPrepPast, prepPast, userId);
    await settleCharge(tenantId, prepPast, userId);
    const r3 = await withdrawAfter(tenantId, prepPast, userId);
    assert.equal(r3.withdrawn, false, "leilão passado não é marcado em preparação");
    assert.equal((await lotRow(lotPrepPast)).withdrawn_at, null);
    assert.equal(await processStatus(prepPast), "ACTIVE_CUSTODY");
    const chainPrep = await chainOf(tenantId, prepPast);
    assert.equal(chainPrep.length, 1);
    assert.equal(chainPrep[0].type, "STATUS_CHANGE");
  });

  test("T-05 quitação e inclusão juntas nunca deixam quitado em lote ativo", async () => {
    await ephemeralRole();
    const tenantId = await createTenant();
    const userId = await createUser(tenantId);
    const profileId = await createProfile(tenantId);

    const solo = await createProcess(tenantId, profileId, "ACTIVE_CUSTODY");
    const mass = await createProcess(tenantId, profileId, "ACTIVE_CUSTODY");
    const eventId = await createEvent(tenantId, userId, "now() + interval '30 day'");
    await settleCharge(tenantId, solo, userId);
    await settleCharge(tenantId, mass, userId);

    const eventRepo = new RlsPrismaAuctionEventRepository(role!.client);
    await assert.rejects(
      () => eventRepo.addLot(tenantId, eventId, solo, userId, null, null),
      (error: unknown) => (error as { statusCode?: number; reason?: string }).statusCode === 422
        && (error as { reason?: string }).reason === "process_not_eligible",
      "addLot recusa quitado",
    );
    await assert.rejects(
      () => eventRepo.addLots(tenantId, eventId, [mass], userId, new Map([[mass, { balanceSnapshot: "10.00", balanceAsOf: "2026-12-20", balanceAsOfSource: "requested" }]])),
      (error: unknown) => (error as { statusCode?: number; reason?: string }).statusCode === 422
        && (error as { reason?: string }).reason === "process_not_eligible",
      "addLots recusa quitado",
    );
    const rows = await admin.$queryRawUnsafe<Array<{ id: string }>>(
      "SELECT id FROM auction_lots WHERE tenant_id = $1::uuid AND event_id = $2::uuid AND withdrawn_at IS NULL", tenantId, eventId,
    );
    assert.equal(rows.length, 0, "nenhum quitado entra em lote ativo");
  });

  test("T-06 retirado não conta em nenhum leitor e volta ao mesmo leilão depois do estorno", async () => {
    await ephemeralRole();
    const tenantId = await createTenant();
    const userId = await createUser(tenantId);
    const profileId = await createProfile(tenantId);

    const processId = await createProcess(tenantId, profileId, "ACTIVE_CUSTODY");
    const eventId = await createEvent(tenantId, userId, "now() + interval '30 day'");
    await createLot(tenantId, eventId, processId, userId);
    await settleCharge(tenantId, processId, userId);

    const eventRepo = new RlsPrismaAuctionEventRepository(role!.client);
    assert.equal(await eventRepo.hasActiveLot(tenantId, processId), true, "antes, lote ativo");

    await withdrawAfter(tenantId, processId, userId);
    assert.equal(await eventRepo.hasActiveLot(tenantId, processId), false, "retirado não conta como ativo");

    // "Estorno": a dívida volta a ficar em aberto; o mesmo veículo pode ser marcado de novo no MESMO leilão.
    await admin.$executeRawUnsafe(
      "UPDATE process_charges SET settled_at = NULL WHERE tenant_id = $1::uuid AND process_id = $2::uuid", tenantId, processId,
    );
    const relot = await eventRepo.addLot(tenantId, eventId, processId, userId, null, null);
    assert.equal(relot.created, true, "reinclusão no mesmo leilão volta a criar lote (índice comum)");
    assert.equal(await eventRepo.hasActiveLot(tenantId, processId), true);
  });

  test("T-10 arremate efetivo de hoje preserva lote; não arrematado de hoje sai", async () => {
    await ephemeralRole();
    const tenantId = await createTenant();
    const userId = await createUser(tenantId);
    const profileId = await createProfile(tenantId);
    const eventId = await createEvent(tenantId, userId, "(now() AT TIME ZONE 'America/Sao_Paulo')::date");
    const soldProcess = await createProcess(tenantId, profileId, "AUCTIONED");
    const normalProcess = await createProcess(tenantId, profileId, "ACTIVE_CUSTODY");
    const soldLot = await createLot(tenantId, eventId, soldProcess, userId);
    const normalLot = await createLot(tenantId, eventId, normalProcess, userId);
    await admin.$executeRawUnsafe(
      "INSERT INTO auction_attempts (tenant_id, process_id, round_number, outcome, sold_amount) VALUES ($1::uuid, $2::uuid, 1, 'SOLD', 100)",
      tenantId, soldProcess,
    );
    await settleCharge(tenantId, soldProcess, userId);
    await settleCharge(tenantId, normalProcess, userId);
    const snapshot = async () => (await admin.$queryRawUnsafe<Array<{ lot: unknown }>>(
      "SELECT row_to_json(l) AS lot FROM auction_lots l WHERE tenant_id = $1::uuid AND id = $2::uuid", tenantId, soldLot,
    ))[0].lot;
    const before = await snapshot();
    const soldResult = await withdrawAfter(tenantId, soldProcess, userId);
    assert.equal(soldResult.withdrawn, false);
    assert.deepEqual(soldResult.lotIds, []);
    assert.deepEqual(await snapshot(), before, "o lote arrematado deve ficar integralmente intacto");
    assert.equal(await processStatus(soldProcess), "AUCTIONED");
    const normalResult = await withdrawAfter(tenantId, normalProcess, userId);
    assert.equal(normalResult.withdrawn, true);
    assert.deepEqual(normalResult.lotIds, [normalLot]);
    assert.ok((await lotRow(normalLot)).withdrawn_at !== null);

    // Uma SOLD superada por NO_PAYMENT não é arremate efetivo e não deve bloquear retirada posterior.
    const defaultedProcess = await createProcess(tenantId, profileId, "ACTIVE_CUSTODY");
    const defaultedLot = await createLot(tenantId, eventId, defaultedProcess, userId);
    await admin.$executeRawUnsafe(
      "INSERT INTO auction_attempts (tenant_id, process_id, round_number, outcome, sold_amount) VALUES ($1::uuid, $2::uuid, 1, 'SOLD', 100)", tenantId, defaultedProcess,
    );
    await admin.$executeRawUnsafe(
      "INSERT INTO auction_attempts (tenant_id, process_id, round_number, outcome, defaulted_sale_round) VALUES ($1::uuid, $2::uuid, 2, 'NO_PAYMENT', 1)", tenantId, defaultedProcess,
    );
    await settleCharge(tenantId, defaultedProcess, userId);
    const defaultedResult = await withdrawAfter(tenantId, defaultedProcess, userId);
    assert.equal(defaultedResult.withdrawn, true);
    assert.deepEqual(defaultedResult.lotIds, [defaultedLot]);
  });

  // Arremate e quitação disputam a MESMA trava (a linha do processo). Uma transação fica aberta com a trava, a outra é
  // observada esperando no banco e só então a primeira confirma: quem espera tem de enxergar o que foi confirmado.
  test("T-12 arremate e retirada ao mesmo tempo: quem espera a trava enxerga o que a outra confirmou", async () => {
    const { client, roleName } = await ephemeralRole();
    const { setTenantRlsContext } = await import("../src/database/rls.js");
    type Tx = Parameters<Parameters<typeof withTenantRls>[2]>[0];
    const inTx = <T>(tenantId: string, work: (tx: Tx) => Promise<T>): Promise<T> =>
      client.$transaction(async (tx) => {
        await setTenantRlsContext(tx, tenantId);
        return work(tx);
      }, { timeout: 60_000, maxWait: 30_000 });
    const waitingForLock = async (): Promise<boolean> => {
      for (let i = 0; i < 200; i += 1) {
        const rows = await admin.$queryRaw<Array<{ n: number }>>`
          SELECT count(*)::int AS n FROM pg_stat_activity WHERE usename = ${roleName} AND wait_event_type = 'Lock'`;
        if (rows[0].n === 1) return true;
        await new Promise((resolve) => setTimeout(resolve, 50));
      }
      return false;
    };
    // Roda `first` até o fim sem confirmar, solta `second`, prova que `second` espera a trava e só então confirma `first`.
    const race = async <A, B>(tenantId: string, first: (tx: Tx) => Promise<A>, second: (tx: Tx) => Promise<B>) => {
      let release!: () => void;
      let ready!: () => void;
      const gate = new Promise<void>((resolve) => { release = resolve; });
      const done = new Promise<void>((resolve) => { ready = resolve; });
      const holder = inTx(tenantId, async (tx) => {
        const value = await first(tx);
        ready();
        await gate;
        return value;
      });
      await Promise.race([done, holder]);
      const waiter = inTx(tenantId, second);
      const settled = Promise.allSettled([holder, waiter]);
      const waited = await waitingForLock();
      release();
      const [a, b] = await settled;
      assert.equal(waited, true, "a segunda transação espera a trava da primeira");
      return [a, b] as const;
    };
    const arrange = async () => {
      const tenantId = await createTenant();
      const userId = await createUser(tenantId);
      const processId = await createProcess(tenantId, await createProfile(tenantId), "LOTTED");
      // Entrada há 2 h: nenhuma diária devida, então o registro do arremate não depende de cobrança em atraso.
      const [{ entered_at: enteredAt }] = await admin.$queryRawUnsafe<Array<{ entered_at: Date }>>(
        "UPDATE impound_processes SET entered_at = date_trunc('milliseconds', now() - interval '2 hour') WHERE id = $1::uuid RETURNING entered_at", processId,
      );
      const eventId = await createEvent(tenantId, userId, "(now() AT TIME ZONE 'America/Sao_Paulo')::date");
      const lotId = await createLot(tenantId, eventId, processId, userId);
      await admin.$executeRawUnsafe(
        `INSERT INTO process_charges (tenant_id, process_id, kind, quantity, unit_amount, total_amount, settled_at, created_by, updated_by)
         VALUES ($1::uuid, $2::uuid, 'REMOVAL', 1, 100.00, 100.00, now(), $3::uuid, $3::uuid)`, tenantId, processId, userId,
      );
      await admin.$executeRawUnsafe(
        `INSERT INTO auction_edicts (tenant_id, process_id, round_number, classification, appraisal_amount, min_bid_amount, edict_reference, published_at, business_days, status)
         VALUES ($1::uuid, $2::uuid, 1, 'CONSERVED', 200, 100, 'EDITAL-T12', now(), 15, 'LOTTED')`, tenantId, processId,
      );
      const now = new Date();
      const sell = (tx: Tx) => new PrismaAuctionRepository(tx).recordSaleAtomic({
        tenantId, processId, eventId, expectedFrom: "LOTTED", roundNumber: 1, winnerRef: "Arrematante", soldAmount: "150.00",
        saleNoteReference: "NOTA-T12", actorId: userId, occurredAt: now, auctionOn: localDateStr(now, "America/Sao_Paulo"),
        chargeBasis: { expectedDailyCount: 0, enteredAt, frozenAt: now },
      });
      const withdraw = (tx: Tx) => new PrismaAuctionRepository(tx).withdrawAfterFullSettlementAtomic({ tenantId, processId, actorId: userId, occurredAt: now });
      const soldCount = async () => (await admin.$queryRawUnsafe<Array<{ n: number }>>(
        "SELECT count(*)::int AS n FROM auction_attempts WHERE tenant_id = $1::uuid AND outcome = 'SOLD'", tenantId))[0].n;
      return { tenantId, processId, lotId, sell, withdraw, soldCount };
    };

    // (a) O arremate segura a trava: a retirada espera, enxerga a venda confirmada e não toca o lote.
    const a = await arrange();
    const [saleA, withdrawA] = await race(a.tenantId, a.sell, a.withdraw);
    assert.equal(saleA.status, "fulfilled", String((saleA as PromiseRejectedResult).reason));
    assert.deepEqual(withdrawA, { status: "fulfilled", value: { withdrawn: false, lotIds: [] } });
    assert.equal((await lotRow(a.lotId)).withdrawn_at, null, "lote arrematado segue intacto");
    assert.equal(await processStatus(a.processId), "AUCTIONED");
    assert.equal(await a.soldCount(), 1);

    // (b) A retirada segura a trava: o arremate espera, enxerga o lote retirado e é recusado sem gravar venda.
    const b = await arrange();
    const [withdrawB, saleB] = await race(b.tenantId, b.withdraw, b.sell);
    assert.deepEqual(withdrawB, { status: "fulfilled", value: { withdrawn: true, lotIds: [b.lotId] } });
    assert.equal(saleB.status, "rejected", "o arremate de lote retirado é recusado");
    assert.equal((saleB as PromiseRejectedResult).reason?.reason, "LOT_NOT_IN_EVENT");
    assert.equal(await b.soldCount(), 0, "nenhuma venda gravada");
  });

  test("T-09 outra organização e outro pátio: 404 e nenhum lote alterado", async () => {
    await ephemeralRole();
    const tenantA = await createTenant();
    const tenantB = await createTenant();
    const userA = await createUser(tenantA);
    const userB = await createUser(tenantB);
    const profileA = await createProfile(tenantA);
    await createProfile(tenantB);
    const processId = await createProcess(tenantA, profileA, "ACTIVE_CUSTODY");
    const eventId = await createEvent(tenantA, userA, "now() + interval '30 day'");
    const lotId = await createLot(tenantA, eventId, processId, userA);
    await settleCharge(tenantA, processId, userA);

    // Papel sem bypass (RLS ativo): sob o tenant B o processo/lote de A não existe; a porta não muda nada.
    const result = await withTenantRls(role!.client, tenantB, (tx) =>
      new PrismaAuctionRepository(tx).withdrawAfterFullSettlementAtomic({ tenantId: tenantB, processId, actorId: userB, occurredAt: new Date() }));
    assert.equal(result.withdrawn, false);
    assert.deepEqual(result.lotIds, []);
    assert.equal((await lotRow(lotId)).withdrawn_at, null, "lote da org A permanece intacto");

    // Retirada à mão sob tenant B: 404, sem tocar o lote.
    await assert.rejects(
      () => withTenantRls(role!.client, tenantB, (tx) =>
        new PrismaAuctionRepository(tx).withdrawSettledAtomic({ tenantId: tenantB, processId, expectedFrom: "AUCTION_PREP", actorId: userB, occurredAt: new Date() })),
      (error: unknown) => (error as { statusCode?: number }).statusCode === 404,
      "retirada à mão de outro pátio dá 404",
    );
    assert.equal((await lotRow(lotId)).withdrawn_at, null);
  });
}