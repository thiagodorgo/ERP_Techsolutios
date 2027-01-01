// B-LEG-M03-04a · T-05, T-06 e T-07 — o ATO de quitação manual no balcão sob PostgreSQL 16 REAL.
// A suíte de memória (b-leg-m03-04a-settlement.test.ts) prova o CONTRATO do ato; aqui a autoridade é o
// banco, que é onde o plano (§4) cobra:
//   T-05 atomicidade PELA ROTA — resposta de erro ⇒ banco IDÊNTICO (nenhum título, recebimento, carimbo,
//        evento ou ato órfão), inclusive quando a falha explode DEPOIS das escritas financeiras;
//   T-06 clique duplo (mesma chave de ação ⇒ UM título, UM recebimento, UM ato e o MESMO recibo) e a
//        corrida reajuste × baixa (o ato recalcula SOB o FOR UPDATE do processo; o `amount` do cliente
//        nunca é autoridade);
//   T-07 competência fechada bloqueia ANTES de qualquer carimbo (guard compartilhado com o payTitle) e o
//        saldo restante impede a saída: parcial não libera, o restante libera (A-02/A-04/A-05);
//   T-P5b-1 (Emenda P5b) cobrança nova depois da quitação total: o 2º ato recebe 200 com UM título POR
//        ATO (source_id = id do ato, valor = recebido no ato) — no head e53daee09 morria 422 title_already_paid;
//   R-0  o ATO DE RECONCILIAÇÃO (devido zero) no banco: estorno + carimbo + evento, sem dinheiro nenhum.
// Disciplina do lar: tenant descartável por teste, asserções ESCOPADAS aos ids do próprio teste, teardown
// escopado em ordem de FK, barreira DETERMINÍSTICA pela fila de lock em pg_stat_activity (nunca sleep) e
// nenhum `assert.fail` fixo — todo caso exercita o produto de verdade (o vencedor emulado usa conexão crua
// só para SEGURAR a trava que o produto toma, como em financial-pay-title-atomic-db G1).
import "dotenv/config";

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";

import type { ChargeActorContext, ManualSettlementReceipt, ManualSettlementResult } from "../src/modules/charging/charge.types.js";

import {
  assertApplicationNamePropagated,
  buildApplicationName,
  captureSettled,
  expectAllFulfilled,
  expectRejected,
  waitForOwnBlockedStatement,
  withApplicationName,
} from "./helpers/pg-barrier.js";
import { attachReleaseDocument } from "./helpers/release-approval-document.js";
import { recipientForStart } from "./helpers/release-recipient-start.js";

const connectionString = process.env.DATABASE_URL;
// Nome único desta suíte (um processo por arquivo no `node --test`) — escopo da barreira.
const applicationName = buildApplicationName("m0304a-settlement");
const MS_PER_DAY = 86_400_000;

if (!connectionString) {
  test("quitação manual sob PostgreSQL exige DATABASE_URL", { skip: "Defina DATABASE_URL para executar a suíte -db." });
} else {
  // ANTES de qualquer import da aplicação: o modo fica fixo e o bootstrap o ASSERTA (lição do #357).
  process.env.CORE_SAAS_PERSISTENCE = "prisma";
  process.env.LOG_LEVEL = "silent";
  const connection = withApplicationName(connectionString, applicationName);
  process.env.DATABASE_URL = connection;

  test("D01-T-DB-04 dois recebedores no mesmo caixa e uma única baixa por cobrança", async () => {
    const h = await bootstrap(connection);
    const { resolvePermissionsForRoles } = await import("../src/modules/core-saas/permissions/catalog.js");
    try {
      const indexes = await h.client.$queryRaw<Array<{ indexdef: string }>>`SELECT indexdef FROM pg_indexes WHERE schemaname = 'public' AND indexname = 'financial_cash_sessions_one_open_per_yard_account_key'`;
      assert.equal(indexes.length, 1);
      assert.equal(indexes[0]!.indexdef.replace(/\s+/g, " ").trim(), "CREATE UNIQUE INDEX financial_cash_sessions_one_open_per_yard_account_key ON public.financial_cash_sessions USING btree (tenant_id, yard_id, account_id) WHERE (status = 'open'::text)");
      const s = await seedCustody(h, "d01-compartilhado", new Date(Date.now() - 3_600_000));
      const firstCharge = await seedRemoval(h, s, "1.25");
      const secondCharge = await h.chargeRepository.createManualCharge({ tenantId: s.tenantId, processId: s.processId, kind: "ADDITIONAL", quantity: "1.00", unitAmount: "2.75", totalAmount: "2.75", currency: "BRL", actorId: s.userId, occurredAt: new Date() });
      const accountId = await seedAccount(h, s.tenantId);
      const secondUser = await h.withTenantRls(h.client, s.tenantId, async (tx) => {
        const user = await tx.user.create({ data: { tenant_id: s.tenantId, name: "Segundo recebedor", email: `d01-${randomUUID()}@example.invalid`, status: "active" } });
        const yard = await tx.yard.findFirstOrThrow({ where: { tenant_id: s.tenantId, financial_account_id: accountId } });
        await tx.userAccessScope.create({ data: { tenant_id: s.tenantId, user_id: user.id, scope_type: "YARD", yard_id: yard.id, created_by: user.id, updated_by: user.id } });
        await tx.financialCashSession.updateMany({ where: { tenant_id: s.tenantId, yard_id: yard.id, status: "open" }, data: { opened_by: s.userId } });
        return user.id;
      });
      const office = { ...s.actor, roles: ["operator"], permissions: resolvePermissionsForRoles(["operator"]) } as Actor;
      const finance = { ...s.actor, userId: secondUser, roles: ["legacy_finance"], permissions: resolvePermissionsForRoles(["legacy_finance"]) } as Actor;
      const paid = await Promise.all([
        h.charge.settle(office, s.processId, { account_id: accountId, payment_method: "cash", amount: "1.25", charge_ids: [firstCharge.id], client_action_id: randomUUID() }),
        h.charge.settle(finance, s.processId, { account_id: accountId, payment_method: "cash", amount: "2.75", charge_ids: [secondCharge.id], client_action_id: randomUUID() }),
      ]);
      assert.equal(paid.length, 2);
      await h.withTenantRls(h.client, s.tenantId, async (tx) => {
        const entries = await tx.financialEntry.findMany({ where: { tenant_id: s.tenantId, direction: "in" } });
        const sessions = await tx.financialCashSession.findMany({ where: { tenant_id: s.tenantId, status: "open" } });
        assert.equal(sessions.length, 1);
        assert.equal(entries.length, 2);
        assert.deepEqual(entries.map((entry) => entry.created_by).sort(), [s.userId, secondUser].sort());
        assert.ok(entries.every((entry) => entry.cash_session_id === sessions[0]!.id));
        assert.equal(entries.reduce((total, entry) => total + Number(entry.amount), 0), 4);
      });

      const duplicate = await seedCustody(h, "d01-uma-baixa", new Date(Date.now() - 3_600_000));
      await seedRemoval(h, duplicate, "5.00");
      const duplicateAccount = await seedAccount(h, duplicate.tenantId);
      const results = await Promise.allSettled([1, 2].map(() => h.charge.settle(duplicate.actor, duplicate.processId, { account_id: duplicateAccount, payment_method: "cash", amount: "5.00", client_action_id: randomUUID() })));
      assert.equal(results.filter((result) => result.status === "fulfilled").length, 1);
      const rejected = results.find((result) => result.status === "rejected");
      assert.equal(rejected?.status === "rejected" ? rejected.reason.statusCode : undefined, 409);
      const state = await snapshot(h, duplicate.tenantId, duplicate.processId);
      assert.deepEqual({ entries: state.entries, titles: state.titles, acts: state.acts, paid: state.paid }, { entries: 1, titles: 1, acts: 1, paid: "5.00" });
    } finally {
      await teardown(h);
    }
  });

  test("T-A-DB-01: uma quitação aparece uma vez em Recebidos com as mesmas referências, centavos, conta, meio e data", async () => {
    const h = await bootstrap(connection);
    try {
      const s = await seedCustody(h, "m0405-recebidos", new Date(Date.now() - 3_600_000));
      await seedRemoval(h, s, "123.45");
      const accountId = await seedAccount(h, s.tenantId);
      const body = { account_id: accountId, payment_method: "cash", amount: "123.45", client_action_id: randomUUID() };
      const first = receiptOf(await h.charge.settle(s.actor, s.processId, body), "primeiro");
      const replay = receiptOf(await h.charge.settle(s.actor, s.processId, body), "replay");
      assert.equal(replay.replayed, true);
      assert.equal(replay.receipt.entryId, first.receipt.entryId);
      const { FinancialSettlementService } = await import("../src/modules/financial-entries/financial-settlement.service.js");
      const { RlsPrismaFinancialSettlementRepository } = await import("../src/modules/financial-entries/financial-settlement-prisma.repository.js");
      const service = new FinancialSettlementService(new RlsPrismaFinancialSettlementRepository(h.client));
      const result = await service.list({ tenantId: s.tenantId, userId: s.userId, roles: ["finance"], permissions: ["financial_receivables:read"] }, { view: "received" });
      assert.equal(result.items.length, 1);
      assert.deepEqual(result.aggregate, { count: 1, amountCents: 12345 });
      assert.equal(result.items[0]!.entryId, first.receipt.entryId);
      assert.equal(result.items[0]!.titleId, first.receipt.titleId);
      assert.equal(result.items[0]!.accountId, accountId);
      assert.equal(result.items[0]!.paymentMethod, "cash");
      assert.equal(result.items[0]!.amountCents, 12345);
      assert.equal(result.items[0]!.occurredAt.toISOString(), new Date(first.receipt.paidAt).toISOString());
      await h.withTenantRls(h.client, s.tenantId, async (tx) => {
        const process = await tx.impoundProcess.findFirstOrThrow({ where: { tenant_id: s.tenantId, id: s.processId } });
        const title = await tx.financialTitle.findFirstOrThrow({ where: { tenant_id: s.tenantId, id: first.receipt.titleId } });
        const entry = await tx.financialEntry.findFirstOrThrow({ where: { tenant_id: s.tenantId, id: first.receipt.entryId } });
        assert.ok(process.yard_id);
        assert.equal(title.yard_id, process.yard_id);
        assert.equal(entry.yard_id, process.yard_id);
      });
    } finally {
      await teardown(h);
    }
  });
  test("T-A-DB-05: R$ 0,01 e R$ 123,45 fecham ao centavo entre recibo, título, lançamento e agregado", async () => {
    const h = await bootstrap(connection);
    try {
      for (const [amount, cents] of [["0.01", 1], ["123.45", 12345]] as const) {
        const s = await seedCustody(h, `m0405-centavos-${cents}`, new Date(Date.now() - 3_600_000));
        await seedRemoval(h, s, amount);
        const accountId = await seedAccount(h, s.tenantId);
        const act = receiptOf(await h.charge.settle(s.actor, s.processId, { account_id: accountId, payment_method: "cash", amount, client_action_id: randomUUID() }), amount);
        assert.equal(act.receipt.amount, amount);
        await h.withTenantRls(h.client, s.tenantId, async (tx) => {
          const title = await tx.financialTitle.findFirstOrThrow({ where: { tenant_id: s.tenantId, id: act.receipt.titleId } });
          const entry = await tx.financialEntry.findFirstOrThrow({ where: { tenant_id: s.tenantId, id: act.receipt.entryId } });
          assert.equal(title.amount.toFixed(2), amount);
          assert.equal(entry.amount.toFixed(2), amount);
        });
        const { FinancialSettlementService } = await import("../src/modules/financial-entries/financial-settlement.service.js");
        const { RlsPrismaFinancialSettlementRepository } = await import("../src/modules/financial-entries/financial-settlement-prisma.repository.js");
        const received = await new FinancialSettlementService(new RlsPrismaFinancialSettlementRepository(h.client)).list(
          { tenantId: s.tenantId, userId: s.userId, roles: ["finance"], permissions: ["financial_receivables:read"] }, { view: "received" },
        );
        assert.equal(received.items[0]!.amountCents, cents);
        assert.deepEqual(received.aggregate, { count: 1, amountCents: cents });
      }
    } finally {
      await teardown(h);
    }
  });
  test("T-05/A-04: valor forjado e corte de leilão recusam ANTES de qualquer escrita — banco idêntico", async () => {
    const h = await bootstrap(connection);
    try {
      const s = await seedCustody(h, "t05-pre", new Date(Date.now() - 3_600_000));
      await seedRemoval(h, s, "150.00");
      const accountId = await seedAccount(h, s.tenantId);
      const antes = await snapshot(h, s.tenantId, s.processId);

      // (a) VALOR FORJADO: o devido do servidor é 150.00; 149.99 diverge ⇒ 409 amount_mismatch sem escrita.
      await assert.rejects(
        h.charge.settle(s.actor, s.processId, {
          account_id: accountId,
          payment_method: "cash",
          amount: "149.99",
          client_action_id: randomUUID(),
        }),
        (error: unknown) => isDomainError(error, 409, "amount_mismatch"),
      );
      assert.deepEqual(await snapshot(h, s.tenantId, s.processId), antes, "valor forjado não escreve nada");

      // (b) CORTE DE LEILÃO: processo listado ⇒ 409 settle_after_auction_list ANTES das escritas financeiras.
      await h.client.$executeRawUnsafe(
        "UPDATE impound_processes SET status = 'LOTTED' WHERE tenant_id = $1::uuid AND id = $2::uuid",
        s.tenantId,
        s.processId,
      );
      await assert.rejects(
        h.charge.settle(s.actor, s.processId, {
          account_id: accountId,
          payment_method: "cash",
          amount: "150.00",
          client_action_id: randomUUID(),
        }),
        (error: unknown) => isDomainError(error, 409, "settle_after_auction_list"),
      );
      assert.deepEqual(await snapshot(h, s.tenantId, s.processId), antes, "o corte de leilão não escreve nada");
    } finally {
      await teardown(h);
    }
  });

  test("T-05/A-04: falha DEPOIS das escritas financeiras (linha já baixada) ⇒ 409 e rollback de TUDO", async () => {
    const h = await bootstrap(connection);
    try {
      const s = await seedCustody(h, "t05-pos", new Date(Date.now() - 3_600_000));
      const removal = await seedRemoval(h, s, "150.00");
      const accountId = await seedAccount(h, s.tenantId);
      // FANTASMA: um ato anterior (OUTRA chave de ação) já baixou esta linha — título, recebimento e linha
      // de recibo gravados — enquanto o ledger segue com ela em aberto. É exatamente o estado que o UNIQUE
      // (tenant_id, charge_id) de impound_manual_settlement_lines existe para não deixar pagar 2×. Sob a
      // Emenda P5b o ato real cria o SEU título (source_id = id do próprio ato) e o paga integral — o que
      // este caso mede é a falha na ÚLTIMA escrita da unidade (o UNIQUE da linha): o P2002 desfaz o título
      // e o recebimento recém-criados, e a atomicidade pós-escrita fica provada PELA ROTA.
      await seedPhantomAct(h, s, accountId, removal.id);
      const antes = await snapshot(h, s.tenantId, s.processId);
      assert.equal(antes.acts, 1, "pré-condição: o ato fantasma está gravado");
      assert.equal(antes.lines, 1, "pré-condição: a linha do fantasma baixa o encargo");

      // O ato real cria o título e o recebimento e SÓ ENTÃO esbarra no UNIQUE da linha (última escrita da
      // unidade): o P2002 aborta a transação inteira e o serviço responde 409 duplicate_action.
      await assert.rejects(
        h.charge.settle(s.actor, s.processId, {
          account_id: accountId,
          payment_method: "cash",
          amount: "150.00",
          client_action_id: randomUUID(),
        }),
        (error: unknown) => isDomainError(error, 409, "duplicate_action"),
      );
      const depois = await snapshot(h, s.tenantId, s.processId);
      assert.deepEqual(depois, antes, "P2002 na última escrita desfaz TUDO — nenhum título, recebimento, carimbo, evento ou ato órfão");
      assert.equal(depois.settled, 0, "nenhuma linha carimbada");
      assert.equal(depois.settlementEvents, 0, "nenhum evento SETTLEMENT");
    } finally {
      await teardown(h);
    }
  });

  test("T-05/T-06 (M-01): o predicado `settled_at IS NULL` do carimbo vale no banco — chamada SEM onlyChargeIds não re-baixa linha já quitada", async () => {
    const h = await bootstrap(connection);
    try {
      const s = await seedCustody(h, "t05-predicado", new Date(Date.now() - 3_600_000));
      const first = await seedRemoval(h, s, "150.00");
      const second = await h.charge.createManual(s.actor, s.processId, { kind: "ADDITIONAL", quantity: "1", unit_amount: "40.00" });
      const { createPrismaChargeRepository } = await import("../src/modules/charging/charge-prisma.repository.js");
      const repository = await createPrismaChargeRepository();

      const primeiraBaixa = new Date(Date.now() - 1_800_000);
      const parcial = await repository.settleProcess({
        tenantId: s.tenantId,
        processId: s.processId,
        estornos: [],
        occurredAt: primeiraBaixa,
        actorId: s.userId,
        onlyChargeIds: [first.id],
      });
      assert.deepEqual(parcial.chargeIds, [first.id], "a baixa explícita carimba só a linha selecionada");

      // O contrato do repositório mantém `onlyChargeIds` OPCIONAL (charge.types.ts:236 — undefined = quitação
      // total). Nesse caminho o predicado `settled_at IS NULL` do UPDATE é a ÚNICA trava contra re-carimbar
      // linha já baixada: sem ele o carimbo da primeira linha seria sobrescrito e a contagem traria uma baixa
      // a mais (é exatamente isto que M-01 mede). O serviço do ato sempre congela a seleção, então a rota não
      // alcança o predicado — o contrato do repositório alcança, e é produto.
      const segundaBaixa = new Date();
      const total = await repository.settleProcess({
        tenantId: s.tenantId,
        processId: s.processId,
        estornos: [],
        occurredAt: segundaBaixa,
        actorId: s.userId,
      });
      assert.deepEqual(total.chargeIds, [second.id], "a quitação sem seleção carimba APENAS a linha ainda em aberto");
      assert.equal(total.settledCount, 1, "linha já baixada não entra na contagem");

      const carimbos = await h.client.$queryRaw<Array<{ id: string; settled_at: Date | null }>>`
        SELECT id, settled_at FROM process_charges
        WHERE tenant_id = ${s.tenantId}::uuid AND process_id = ${s.processId}::uuid AND kind <> 'ADJUSTMENT'
        ORDER BY unit_amount DESC`;
      assert.deepEqual(carimbos.map((row) => row.id), [first.id, second.id], "as duas linhas do ledger");
      assert.equal(carimbos[0]!.settled_at?.getTime(), primeiraBaixa.getTime(), "o carimbo da linha já quitada é PRESERVADO");
      assert.equal(carimbos[1]!.settled_at?.getTime(), segundaBaixa.getTime(), "a linha em aberto recebe o carimbo deste ato");
    } finally {
      await teardown(h);
    }
  });

  test("T-A-DB-02: clique duplo concorrente e replay mantêm um título, um lançamento e um vínculo", async () => {
    const h = await bootstrap(connection);
    try {
      const s = await seedCustody(h, "t06-clique", new Date(Date.now() - 3_600_000));
      await seedRemoval(h, s, "150.00");
      const accountId = await seedAccount(h, s.tenantId);
      const body = { account_id: accountId, payment_method: "cash", amount: "150.00", client_action_id: randomUUID() };

      // Os dois cliques saem juntos: quem perde espera no FOR UPDATE do processo e, quando acorda, lê o ato
      // commitado e devolve o MESMO recibo (replay) — nunca um segundo dinheiro.
      const outcomes = await Promise.all([
        captureSettled(h.charge.settle(s.actor, s.processId, body)),
        captureSettled(h.charge.settle(s.actor, s.processId, body)),
      ]);
      expectAllFulfilled(outcomes, "os dois cliques respondem 200 (o perdedor em replay)");
      const receipts = outcomes.map((outcome) => receiptOf(outcome.status === "fulfilled" ? outcome.value : undefined, "clique"));
      const originals = receipts.filter((receipt) => !receipt.replayed);
      const replays = receipts.filter((receipt) => receipt.replayed);
      assert.equal(originals.length, 1, "exatamente UM ato original");
      assert.equal(replays.length, 1, "exatamente UM replay");
      assert.equal(replays[0]!.receipt.settlementId, originals[0]!.receipt.settlementId, "o replay devolve o recibo original");
      assert.equal(replays[0]!.receipt.entryId, originals[0]!.receipt.entryId, "o replay aponta o MESMO recebimento");

      const estado = await snapshot(h, s.tenantId, s.processId);
      assert.deepEqual(
        { titles: estado.titles, entries: estado.entries, acts: estado.acts, lines: estado.lines, settled: estado.settled, settlementEvents: estado.settlementEvents, paid: estado.paid },
        { titles: 1, entries: 1, acts: 1, lines: 1, settled: 1, settlementEvents: 1, paid: "150.00" },
        "dois cliques ⇒ UM título, UM recebimento, UM ato, UMA baixa",
      );
    } finally {
      await teardown(h);
    }
  });

  test("T-06/A-04: corrida reajuste × baixa — o ato bloqueia no FOR UPDATE, RECALCULA e recusa 409 sem escrever", async () => {
    const h = await bootstrap(connection);
    try {
      const s = await seedCustody(h, "t06-corrida", new Date(Date.now() - 3_600_000));
      await seedRemoval(h, s, "150.00");
      const accountId = await seedAccount(h, s.tenantId);
      const antes = await snapshot(h, s.tenantId, s.processId);
      const body = { account_id: accountId, payment_method: "cash", amount: "150.00", client_action_id: randomUUID() };

      // REAJUSTE EMULADO: segura o FOR UPDATE do processo (a MESMA trava que o motor toma) e lança um
      // encargo novo dentro da transação aberta. O ato real bloqueia exatamente aí — barreira observada em
      // pg_stat_activity, nunca sleep.
      let releaseHolder!: () => void;
      const holderMayCommit = new Promise<void>((resolve) => {
        releaseHolder = resolve;
      });
      let signalHolderReady!: () => void;
      const holderReady = new Promise<void>((resolve) => {
        signalHolderReady = resolve;
      });
      const holderTx = h.client.$transaction(
        async (tx) => {
          await tx.$queryRaw`
            SELECT id FROM impound_processes
            WHERE tenant_id = ${s.tenantId}::uuid AND id = ${s.processId}::uuid FOR UPDATE`;
          await tx.$queryRaw`
            INSERT INTO process_charges (tenant_id, process_id, kind, quantity, unit_amount, total_amount)
            VALUES (${s.tenantId}::uuid, ${s.processId}::uuid, 'ADDITIONAL', 1, 40.00, 40.00)`;
          signalHolderReady();
          await holderMayCommit;
        },
        { timeout: 30_000, maxWait: 10_000 },
      );
      const holderOutcome = captureSettled(holderTx);
      await holderReady;

      const loser = captureSettled(h.charge.settle(s.actor, s.processId, body));
      await waitForOwnBlockedStatement(h.client, {
        applicationName,
        fragment: "impound_processes",
        label: "ato de quitação bloqueado no FOR UPDATE do processo",
      });
      releaseHolder();
      expectAllFulfilled([await holderOutcome], "transação do reajuste emulado");

      // Acordou, recalculou SOB o lock: o devido passou a 190.00 e o `amount` confirmado (150.00) não é
      // autoridade ⇒ 409 amount_mismatch e NENHUMA escrita (o reajuste do vencedor é o único rastro).
      const error = expectRejected(await loser, "ato perdedor da corrida reajuste × baixa");
      assert.equal(isDomainError(error, 409, "amount_mismatch"), true, `esperado 409 amount_mismatch, veio ${describe(error)}`);
      const depois = await snapshot(h, s.tenantId, s.processId);
      assert.deepEqual(
        { titles: depois.titles, entries: depois.entries, acts: depois.acts, lines: depois.lines, settled: depois.settled, settlementEvents: depois.settlementEvents },
        { titles: 0, entries: 0, acts: 0, lines: 0, settled: 0, settlementEvents: 0 },
        "a corrida não escreve dinheiro nenhum",
      );
      assert.equal((await h.charge.getSettleableDueCents(s.tenantId, s.processId))?.dueCents, 19_000, "o devido recalculado é 190.00");
      assert.equal(depois.settled, antes.settled, "nenhuma linha carimbada");
    } finally {
      await teardown(h);
    }
  });

  test("T-07/A-04: competência fechada ⇒ 422 period_closed ANTES de qualquer carimbo ou lançamento", async () => {
    const h = await bootstrap(connection);
    try {
      const s = await seedCustody(h, "t07-periodo", new Date(Date.now() - 3_600_000));
      await seedRemoval(h, s, "150.00");
      const accountId = await seedAccount(h, s.tenantId);
      const antes = await snapshot(h, s.tenantId, s.processId);
      await h.withTenantRls(h.client, s.tenantId, (tx) =>
        tx.financialPeriodClose.create({
          data: { tenant_id: s.tenantId, period: h.deriveCompetencia(new Date()), status: "closed" },
        }),
      );

      await assert.rejects(
        h.charge.settle(s.actor, s.processId, {
          account_id: accountId,
          payment_method: "cash",
          amount: "150.00",
          client_action_id: randomUUID(),
        }),
        (error: unknown) => isDomainError(error, 422, "period_closed"),
      );
      assert.deepEqual(await snapshot(h, s.tenantId, s.processId), antes, "período fechado não carimba nem lança");
    } finally {
      await teardown(h);
    }
  });

  test("T-07/A-02/A-05 / T-M03-10-13-DB: parcial registra só o recebido e NÃO libera a saída; o restante quita e o consume completa", async () => {
    const h = await bootstrap(connection);
    try {
      const s = await seedCustody(h, "t07-saida", new Date(Date.now() - (3 * MS_PER_DAY + 2 * 3_600_000)));
      await seedDailyPricing(h, s.tenantId, s.profileId, "40.00");
      await h.release.start(s.actor, s.processId, { ...recipientForStart, recipient_name: "Quem Retira" });
      await h.release.setRecipient(s.actor, s.processId, { recipient_phone: "11987654321", recipient_street: "Rua Um" });
      await h.release.approve(s.actor, s.processId, { authority_reference: "AUT", ...(await attachReleaseDocument(s.actor, s.processId, h.client)) });
      await assert.rejects(
        () => h.release.consume(s.actor, s.processId),
        (error: unknown) => reasonOf(error) === "release_debts_unsettled",
      );
      const before = await h.charge.getStatement(s.actor, s.processId);
      assert.equal(before.balance, "120.00");
      assert.equal(before.paidTotal, "0.00");
      const dailies = before.lines.filter((line) => line.kind === "DAILY");
      assert.equal(dailies.length, 3, "pré-condição: 3 diárias de 40.00 lançadas pelo start");
      const accountId = await seedAccount(h, s.tenantId);

      // PARCIAL EXPLÍCITO: uma linha só (40.00). O título do ato nasce com o valor recebido e fica pago
      // (Emenda P5b); o saldo continua nas linhas não marcadas e o portão da saída segue fechado.
      const partial = receiptOf(await h.charge.settle(s.actor, s.processId, {
        account_id: accountId,
        payment_method: "cash",
        amount: "40.00",
        client_action_id: randomUUID(),
        charge_ids: [dailies[0]!.id],
      }), "ato parcial");
      assert.equal(partial.receipt.settledCount, 1, "parcial carimba só a linha selecionada");
      assert.equal(partial.receipt.amount, "40.00", "parcial registra só o valor realmente recebido");
      assert.equal(partial.receipt.settledTotal, "120.00", "settledTotal é o campo legado: Σ do ledger após o ato");
      const remainder = await h.charge.getStatement(s.actor, s.processId);
      assert.equal(remainder.balance, "80.00");
      assert.equal(remainder.paidTotal, "40.00");
      const meio = await snapshot(h, s.tenantId, s.processId);
      assert.equal(meio.settled, 1, "uma linha quitada");
      assert.equal(meio.paid, "40.00", "o título reflete o valor realmente recebido");
      await assert.rejects(
        () => h.release.consume(s.actor, s.processId),
        (error: unknown) => reasonOf(error) === "release_debts_unsettled",
        "o saldo restante impede a saída",
      );

      assert.deepEqual(await snapshot(h, s.tenantId, s.processId), meio, "recusar a saída preserva a quitação parcial");

      // O RESTANTE (80.00, sem seleção ⇒ todas as linhas em aberto) quita num SEGUNDO título (um por ato)
      // e habilita a saída.
      const rest = receiptOf(await h.charge.settle(s.actor, s.processId, {
        account_id: accountId,
        payment_method: "cash",
        amount: "80.00",
        client_action_id: randomUUID(),
      }), "ato do saldo");
      assert.equal(rest.receipt.settledCount, 2, "o saldo quita as duas linhas restantes");
      assert.notEqual(rest.receipt.titleId, partial.receipt.titleId, "UM título por ato de quitação (Emenda P5b)");
      const settled = await h.charge.getStatement(s.actor, s.processId);
      assert.equal(settled.balance, "0.00");
      assert.equal(settled.paidTotal, before.balance);
      const [partialReceipt, finalReceipt] = await Promise.all([
        h.charge.getSettlementReceipt(s.actor, s.processId, partial.receipt.settlementId),
        h.charge.getSettlementReceipt(s.actor, s.processId, rest.receipt.settlementId),
      ]);
      assert.equal(partialReceipt.amount, "40.00");
      assert.equal(finalReceipt.amount, remainder.balance);
      assert.deepEqual([...partialReceipt.chargeIds], [dailies[0]!.id]);
      assert.deepEqual([...finalReceipt.chargeIds].sort(), dailies.slice(1).map(line => line.id).sort());

      const view = await h.release.consume(s.actor, s.processId);
      assert.equal(view.release.status, "COMPLETED", "quita, autoriza e retira são atos distintos: só agora a saída passa");
      assert.equal(view.release.settledTotal, "120.00");
      const fim = await snapshot(h, s.tenantId, s.processId);
      assert.deepEqual(
        { titles: fim.titles, entries: fim.entries, acts: fim.acts, lines: fim.lines, settled: fim.settled, paid: fim.paid },
        { titles: 2, entries: 2, acts: 2, lines: 3, settled: 3, paid: "120.00" },
        "UM título por ato, UM recebimento por ato, UMA baixa por linha, saldo zero",
      );
      const titulos = await h.client.$queryRaw<Array<{ amount: string; paid_amount: string; status: string }>>`
        SELECT amount::text, paid_amount::text, status FROM financial_titles
        WHERE tenant_id = ${s.tenantId}::uuid AND source_type = 'impound_process' ORDER BY financial_titles.amount`;
      assert.deepEqual(
        titulos.map((row) => [row.amount, row.paid_amount, row.status]),
        [["40.00", "40.00", "paid"], ["80.00", "80.00", "paid"]],
        "2 títulos distintos (40.00 e 80.00), os dois pagos; nenhum aberto ou parcialmente pago (P5b.2.2)",
      );
    } finally {
      await teardown(h);
    }
  });

  test("T-P5b-1: quitar tudo, cobrar de novo e quitar ⇒ os DOIS atos recebem 200, UM título por ato (Emenda P5b)", async () => {
    const h = await bootstrap(connection);
    try {
      const s = await seedCustody(h, "tp5b1", new Date(Date.now() - 3_600_000));
      await seedRemoval(h, s, "150.00");
      const accountId = await seedAccount(h, s.tenantId);

      // 1º ato: quitação TOTAL (150.00) ⇒ 200.
      const primeiro = receiptOf(await h.charge.settle(s.actor, s.processId, {
        account_id: accountId,
        payment_method: "cash",
        amount: "150.00",
        client_action_id: randomUUID(),
      }), "1º ato (total)");
      assert.equal(primeiro.replayed, false);

      // Cobrança nova DEPOIS da quitação (o balcão cobra mais 40.00 no mesmo processo).
      await h.charge.createManual(s.actor, s.processId, { kind: "ADDITIONAL", quantity: "1", unit_amount: "40.00" });
      assert.equal((await h.charge.getSettleableDueCents(s.tenantId, s.processId))?.dueCents, 4_000, "pré-condição: 40.00 pendentes");

      // 2º ato: chave nova, valor do servidor ⇒ 200. Vermelho-controle no head e53daee09: este settle
      // morria 422 title_already_paid (o título do 1º ato, source_id = processId, já estava pago).
      const segundo = receiptOf(await h.charge.settle(s.actor, s.processId, {
        account_id: accountId,
        payment_method: "cash",
        amount: "40.00",
        client_action_id: randomUUID(),
      }), "2º ato (cobrança nova)");
      assert.equal(segundo.replayed, false);
      assert.notEqual(segundo.receipt.titleId, primeiro.receipt.titleId, "UM título por ato de quitação");

      // Banco: 2 títulos (150.00 e 40.00, os dois pagos, source_id = id do próprio ato), 2 atos,
      // 2 recebimentos, todas as linhas quitadas e o portão de débitos fechado.
      const titulos = await h.client.$queryRaw<Array<{ amount: string; paid_amount: string; status: string; source_id: string }>>`
        SELECT amount::text, paid_amount::text, status, source_id::text FROM financial_titles
        WHERE tenant_id = ${s.tenantId}::uuid AND source_type = 'impound_process' ORDER BY financial_titles.amount`;
      assert.deepEqual(
        titulos.map((row) => [row.amount, row.paid_amount, row.status]),
        [["40.00", "40.00", "paid"], ["150.00", "150.00", "paid"]],
        "2 títulos pagos, cada um com o valor recebido no seu ato",
      );
      const porAto = new Map(titulos.map((row) => [row.source_id, row.amount]));
      assert.equal(porAto.get(primeiro.receipt.settlementId), "150.00", "source_id do 1º título = id do 1º ato");
      assert.equal(porAto.get(segundo.receipt.settlementId), "40.00", "source_id do 2º título = id do 2º ato");

      const fim = await snapshot(h, s.tenantId, s.processId);
      assert.deepEqual(
        { titles: fim.titles, entries: fim.entries, acts: fim.acts, lines: fim.lines, settled: fim.settled, paid: fim.paid },
        { titles: 2, entries: 2, acts: 2, lines: 2, settled: 2, paid: "190.00" },
        "2 atos, 2 recebimentos, 2 baixas de linha, recebido 190.00 no total",
      );
      assert.equal((await h.charge.getSettleableDueCents(s.tenantId, s.processId))?.dueCents, 0, "nada pendente depois do 2º ato");
      assert.equal((await h.charge.getReleaseChargeState(s.tenantId, s.processId))?.debtsSettled, true, "portão de débitos fechado");
    } finally {
      await teardown(h);
    }
  });

  test("R-0/T-05: ato de reconciliação (devido zero) estorna e carimba SEM dinheiro; repetir não duplica nada", async () => {
    const h = await bootstrap(connection);
    try {
      const s = await seedCustody(h, "r0", new Date(Date.now() - (MS_PER_DAY + 2 * 3_600_000)));
      await seedDailyPricing(h, s.tenantId, s.profileId, "40.00");
      // Cenário do legado (patio-livro-vazio-db F2): a ÚNICA pendência é a diária sobre-acumulada (seq 2),
      // com um ADJUSTMENT parcial do insider — o devido pagável é ZERO e só a reconciliação destrava a saída.
      await h.withTenantRls(h.client, s.tenantId, async (tx) => {
        const dailies = await tx.$queryRaw<Array<{ id: string; period_seq: number }>>`
          INSERT INTO process_charges (tenant_id, process_id, kind, period_seq, ref_date, quantity, unit_amount, total_amount, settled_at)
          VALUES
            (${s.tenantId}::uuid, ${s.processId}::uuid, 'DAILY', 1, CURRENT_DATE, 1, 40.00, 40.00, now()),
            (${s.tenantId}::uuid, ${s.processId}::uuid, 'DAILY', 2, CURRENT_DATE, 1, 40.00, 40.00, NULL)
          RETURNING id, period_seq`;
        const overAccrued = dailies.find((daily) => daily.period_seq === 2);
        assert.ok(overAccrued, "pré-condição: a diária sobre-acumulada é a seq 2");
        await tx.$queryRaw`
          INSERT INTO process_charges (tenant_id, process_id, kind, quantity, unit_amount, total_amount, adjustment_of_charge_id)
          VALUES (${s.tenantId}::uuid, ${s.processId}::uuid, 'ADJUSTMENT', 1, 20.00, -20.00, ${overAccrued.id}::uuid)`;
      });
      assert.equal((await h.charge.getSettleableDueCents(s.tenantId, s.processId))?.dueCents, 0, "pré-condição: devido pagável zero");
      const antes = await snapshot(h, s.tenantId, s.processId);

      // O servidor segue autoridade: com devido zero, `amount` > 0 diverge ⇒ 409 e nada escrito.
      const accountId = await seedAccount(h, s.tenantId);
      await assert.rejects(
        h.charge.settle(s.actor, s.processId, {
          account_id: accountId,
          payment_method: "cash",
          amount: "20.00",
          client_action_id: randomUUID(),
        }),
        (error: unknown) => isDomainError(error, 409, "amount_mismatch"),
      );
      assert.deepEqual(await snapshot(h, s.tenantId, s.processId), antes, "amount > 0 com devido zero não escreve nada");

      // ATO DE RECONCILIAÇÃO: amount "0.00", SEM conta e SEM meio — nenhum dinheiro muda de mão.
      const clientId = randomUUID();
      const result = await h.charge.settle(s.actor, s.processId, { amount: "0.00", client_action_id: clientId });
      assert.equal(result.kind, "reconciliation", "devido zero ⇒ ato de reconciliação");
      assert.equal(result.kind === "reconciliation" && result.estornoCount, 1, "UM estorno residual da sobre-acumulada");
      assert.equal(result.kind === "reconciliation" && result.settledCount, 1, "a linha pendente é carimbada");
      assert.equal(result.kind === "reconciliation" && result.settledTotal, "40.00", "o total quitado é o líquido do ledger");
      const depois = await snapshot(h, s.tenantId, s.processId);
      assert.deepEqual(
        { titles: depois.titles, entries: depois.entries, acts: depois.acts, lines: depois.lines, paid: depois.paid },
        { titles: 0, entries: 0, acts: 0, lines: 0, paid: "0" },
        "reconciliação não cria título, recebimento, ato nem recibo",
      );
      assert.equal(depois.adjustments, antes.adjustments + 1, "o estorno residual é UM ADJUSTMENT append-only");
      assert.equal(depois.settled, 2, "as duas diárias ficam quitadas (a seq 1 já estava)");
      assert.equal(depois.settlementEvents, 1, "UM evento SETTLEMENT na cadeia");

      // Repetir o ato (mesma chave ou outra) não duplica estorno, carimbo nem evento: não resta exigível.
      await assert.rejects(
        h.charge.settle(s.actor, s.processId, { amount: "0.00", client_action_id: clientId }),
        (error: unknown) => isDomainError(error, 409, "no_pending_charges"),
      );
      assert.deepEqual(await snapshot(h, s.tenantId, s.processId), depois, "reconciliação repetida não duplica nada");
    } finally {
      await teardown(h);
    }
  });

  test("T-04a-15: fonte de faturamento confere recebimento manual no banco", async () => {
    const h = await bootstrap(connection);
    try {
      const s = await seedCustody(h, "relatorio-recebimento", new Date(Date.now() - 3_600_000));
      await seedRemoval(h, s, "150.00");
      const accountId = await seedAccount(h, s.tenantId);
      const act = receiptOf(await h.charge.settle(s.actor, s.processId, {
        account_id: accountId, payment_method: "cash", amount: "150.00", client_action_id: randomUUID(),
      }), "recebimento");
      const day = new Intl.DateTimeFormat("en-CA", { timeZone: "America/Sao_Paulo", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date(act.receipt.paidAt));
      const { PrismaBillingSource } = await import("../src/modules/reports/billing/billing.repository.js");
      const { sumCanonicalMoney } = await import("../src/modules/reports/billing/billing.money.js");
      const scope = { organizationWide: true, branchIds: new Set<string>(), yardIds: new Set<string>(), teamIds: new Set<string>(), authorityIds: new Set<string>() };
      const rows = await new PrismaBillingSource(h.client).list(s.tenantId, scope, { view: "vehicles", from: day, to: day, orderBy: "payment" });
      const ledger = await h.withTenantRls(h.client, s.tenantId, (tx) => tx.impoundManualSettlement.aggregate({ where: { tenant_id: s.tenantId, process_id: s.processId }, _sum: { amount: true } }));
      assert.equal(rows.length, 1);
      assert.equal(rows[0].processId, s.processId);
      const finance = await h.withTenantRls(h.client, s.tenantId, (tx) => tx.financialEntry.aggregate({
        where: { tenant_id: s.tenantId, direction: "in", deleted_at: null, manual_settlements: { some: { process_id: s.processId, paid_at: new Date(act.receipt.paidAt) } } },
        _sum: { amount: true },
      }));
      assert.equal(sumCanonicalMoney(rows).total, ledger._sum.amount?.toFixed(2));
      assert.equal(sumCanonicalMoney(rows).total, finance._sum.amount?.toFixed(2));
      assert.equal(sumCanonicalMoney(rows).total, "150.00");

      const historicalDay = new Date(Date.parse(day) - 2 * MS_PER_DAY).toISOString().slice(0, 10);
      const { BillingReportService } = await import("../src/modules/reports/billing/billing.service.js");
      const archive = {
        tenant_id: s.tenantId, source_system: "legacy", record_class: "historical", period_state: "historical",
      };
      try {
        await h.withTenantRls(h.client, s.tenantId, (tx) => tx.historicalRecord.createMany({ data: [
          { ...archive, source_table: "veiculos", source_key: "62", payload_schema_version: "veiculos@2",
            payload: { ve_id: 62, ve_empresa: 2, ve_data_pagto: historicalDay, ve_apagado: "N" } },
          { ...archive, source_table: "veiculos_itens", source_key: "63", payload_schema_version: "veiculos_itens@1",
            payload: { vei_id_veic: 62, vei_empresa: 2, vei_apagado: "N", vei_selecionado: "S",
              vei_quant_cobrada: 1, vei_valunit: "25.00", vei_valtotal: "25.00", vei_descricao: "Guarda", vei_tipo_cobranca: "Diária" } },
        ] }));
        const service = new BillingReportService(new PrismaBillingSource(h.client, day), {
          async listByUserForTenant() { return [{ scope_type: "ORGANIZATION" }]; },
        });
        const unified = await service.list({ tenantId: s.tenantId, userId: s.userId, roles: ["finance"] }, {
          view: "vehicles", from: historicalDay, to: day, orderBy: "payment",
        });
        assert.equal(unified.total, 2);
        assert.equal(unified.totals.total, "175.00");
        assert.equal(unified.pendingReviewCount, 0);
        assert.deepEqual(unified.items.map((item) => [item.source, item.amount]), [["historical", "25.00"], ["erp", "150.00"]]);
      } finally {
        await h.withTenantRls(h.client, s.tenantId, (tx) => tx.historicalRecord.deleteMany({ where: { tenant_id: s.tenantId, source_system: "legacy" } }));
      }
    } finally {
      await teardown(h);
    }
  });
}

// ---------- harness ----------

type Harness = Awaited<ReturnType<typeof bootstrap>>;
type Actor = ChargeActorContext;
type Seed = { tenantId: string; processId: string; profileId: string; userId: string; actor: Actor };
type Snapshot = {
  titles: number;
  entries: number;
  acts: number;
  lines: number;
  settled: number;
  adjustments: number;
  settlementEvents: number;
  paid: string;
};

async function bootstrap(connection: string) {
  const [{ createPrismaClient }, { withTenantRls }, { deriveCompetencia }, { env }, chargeModule, releaseModule] = await Promise.all([
    import("../src/database/pg-connection.js"),
    import("../src/database/rls.js"),
    import("../src/config/business-time.js"),
    import("../src/config/env.js"),
    import("../src/modules/charging/charge.service.js"),
    import("../src/modules/release/release.service.js"),
  ]);

  // ASSERT DO MODO (lição do #357): esta suíte só é prova no caminho prisma. Rodar em memory é verde-cego.
  assert.equal(env.CORE_SAAS_PERSISTENCE, "prisma", "a suíte fixa CORE_SAAS_PERSISTENCE=prisma ela mesma");

  const client = createPrismaClient(connection);
  const { createPrismaChargeRepository } = await import("../src/modules/charging/charge-prisma.repository.js");
  // A tag TEM de ter chegado ao backend: barreira escopada que nunca casa nada é cegueira nova.
  await assertApplicationNamePropagated(client, applicationName);
  return {
    client,
    withTenantRls,
    deriveCompetencia,
    charge: await chargeModule.createDefaultChargeService(),
    chargeRepository: await createPrismaChargeRepository(),
    release: await releaseModule.createDefaultReleaseService(),
    tenantIds: [] as string[],
  };
}

async function seedRemoval(h: Harness, seed: Seed, amount: string) {
  return h.chargeRepository.createManualCharge({
    tenantId: seed.tenantId,
    processId: seed.processId,
    kind: "REMOVAL",
    quantity: "1.00",
    unitAmount: amount,
    totalAmount: amount,
    currency: "BRL",
    actorId: seed.actor.userId,
    occurredAt: new Date(),
  });
}

// Processo de custódia descartável no molde de patio-livro-vazio-db (cadeia de custódia semeada no seq 1).
async function seedCustody(h: Harness, tag: string, enteredAt: Date): Promise<Seed> {
  const marca = `${tag}-${Date.now()}-${Math.random().toString(16).slice(2, 8)}`;
  const tenant = await h.client.tenant.create({ data: { name: `Quitacao ${marca}`, slug: `quitacao-${marca}` } });
  h.tenantIds.push(tenant.id);
  const custodyHash = "a".repeat(64);
  const custodyPrev = "b".repeat(64);
  const seeded = await h.withTenantRls(h.client, tenant.id, async (tx) => {
    const [profile] = await tx.$queryRaw<Array<{ id: string }>>`
      INSERT INTO jurisdiction_profiles (tenant_id, name, scope, daily_model, daily_cap)
      VALUES (${tenant.id}::uuid, 'Perfil', 'PUBLIC_AGREEMENT', 'ROLLING_24H', 'SIX_MONTHS')
      RETURNING id`;
    // B-GRV-PATIO-INTEGRACOES (fixture): a baixa só entra na conta CADASTRADA do pátio do processo; o processo nasce
    // num pátio, e `seedAccount` cadastra nele a conta do teste.
    const [branch] = await tx.$queryRaw<Array<{ id: string }>>`
      INSERT INTO branches (tenant_id, name, code) VALUES (${tenant.id}::uuid, 'Filial', 'F1') RETURNING id`;
    const [yard] = await tx.$queryRaw<Array<{ id: string }>>`
      INSERT INTO yards (tenant_id, branch_id, name, address) VALUES (${tenant.id}::uuid, ${branch!.id}::uuid, 'Pátio', 'Rua 1') RETURNING id`;
    const [process] = await tx.$queryRaw<Array<{ id: string }>>`
      INSERT INTO impound_processes (owner_name, vehicle_plate, vehicle_model, vehicle_color, tenant_id, profile_id, yard_id, origin_authority, vehicle_unidentified, unidentified_reason, status, entered_at, frozen_at, custody_seq_head, custody_hash_head)
      VALUES ('Pessoa proprietária', 'ABC1D23', 'Modelo sintético', 'Prata', ${tenant.id}::uuid, ${profile.id}::uuid, ${yard!.id}::uuid, 'Autoridade', true, 'Placa adulterada', 'ACTIVE_CUSTODY', ${enteredAt}, NULL, 1, ${custodyHash})
      RETURNING id`;
    await tx.$queryRaw`
      INSERT INTO custody_events (tenant_id, process_id, seq, type, payload, occurred_at, prev_hash, hash)
      VALUES (${tenant.id}::uuid, ${process.id}::uuid, 1, 'STATUS_CHANGE', ${'{"from":null,"to":"IN_REMOVAL"}'}::jsonb, now(), ${custodyPrev}, ${custodyHash})`;
    const [user] = await tx.$queryRaw<Array<{ id: string }>>`
      INSERT INTO users (tenant_id, name, email, status)
      VALUES (${tenant.id}::uuid, 'Operador do balcao', ${`balcao-${marca}@example.com`}, 'active')
      RETURNING id`;
    await tx.$queryRaw`
      INSERT INTO user_access_scopes (tenant_id, user_id, scope_type, created_by, updated_by)
      VALUES (${tenant.id}::uuid, ${user.id}::uuid, 'ORGANIZATION', ${user.id}::uuid, ${user.id}::uuid)
    `;
    return { profileId: profile!.id, processId: process!.id, userId: user!.id };
  });
  const actor: Actor = {
    tenantId: tenant.id,
    userId: seeded.userId,
    roles: ["manager"],
    permissions: ["impound:read", "impound:transition", "release:process", "release:approve", "charging:read", "charging:create", "charging:settle"],
  };
  return { tenantId: tenant.id, processId: seeded.processId, profileId: seeded.profileId, userId: seeded.userId, actor };
}

async function seedAccount(h: Harness, tenantId: string): Promise<string> {
  const account = await h.withTenantRls(h.client, tenantId, (tx) =>
    tx.financialAccount.create({
      data: {
        tenant_id: tenantId,
        name: `Caixa do balcao ${randomUUID()}`,
        kind: "cash",
        currency: "BRL",
        opening_balance: 0,
        status: "active",
        is_active: true,
      },
    }),
  );
  // B-GRV-PATIO-INTEGRACOES (fixture): a conta do teste é a conta cadastrada do pátio da organização.
  await h.client.$executeRawUnsafe(`UPDATE yards SET financial_account_id = $1::uuid WHERE tenant_id = $2::uuid`, account.id, tenantId);
  // B-J4 (fixture): quitar em dinheiro exige o caixa do pátio aberto.
  await h.client.$executeRawUnsafe(
    `INSERT INTO financial_cash_sessions (tenant_id, yard_id, account_id, opening_amount, opened_by) SELECT tenant_id, id, $1::uuid, 0, $1::uuid FROM yards WHERE tenant_id = $2::uuid`,
    account.id,
    tenantId,
  );
  return account.id;
}

// Tarifa de diária publicada (mesmo desenho de patio-livro-vazio-db) para o start lançar as DAILYs.
async function seedDailyPricing(h: Harness, tenantId: string, profileId: string, unitPrice: string): Promise<void> {
  const service = await h.client.serviceCatalog.create({ data: { tenant_id: tenantId, name: `Diaria ${randomUUID().slice(0, 6)}` } });
  await h.client.$executeRawUnsafe(
    "UPDATE jurisdiction_profiles SET daily_service_catalog_id = $1::uuid WHERE tenant_id = $2::uuid AND id = $3::uuid",
    service.id,
    tenantId,
    profileId,
  );
  const table = await h.client.priceTable.create({
    data: { tenant_id: tenantId, name: `Tabela ${randomUUID().slice(0, 6)}`, currency: "BRL", status: "published", is_active: true },
  });
  await h.client.tariff.create({
    data: {
      tenant_id: tenantId,
      price_table_id: table.id,
      service_catalog_id: service.id,
      name: "Diaria",
      billing_mode: "DAILY", unit_price: unitPrice,
      currency: "BRL",
      origin: "test",
      status: "active",
      is_active: true,
    },
  });
}

// Ato QUITADO gravado à mão (título + recebimento + ato + linha) sobre uma linha que o ledger mantém em
// aberto: é o estado que o UNIQUE (tenant_id, charge_id) impede de pagar duas vezes. Serve para forçar a
// falha DEPOIS das escritas financeiras do ato real (T-05).
async function seedPhantomAct(h: Harness, s: Seed, accountId: string, chargeId: string): Promise<void> {
  const competencia = h.deriveCompetencia(new Date());
  const occurredAt = new Date();
  // Emenda P5b: o título de um ato tem source_id = id do ATO — o fantasma imita o produto.
  const actId = randomUUID();
  await h.withTenantRls(h.client, s.tenantId, async (tx) => {
    const title = await tx.financialTitle.create({
      data: {
        tenant_id: s.tenantId,
        direction: "receivable",
        party_type: "other",
        party_name: "Responsavel nao identificado",
        amount: 300,
        currency: "BRL",
        issue_date: occurredAt,
        due_date: occurredAt,
        paid_amount: 150,
        status: "partially_paid",
        competencia,
        source_type: "impound_process",
        source_id: actId,
        created_by: s.userId,
        updated_by: s.userId,
      },
    });
    const entry = await tx.financialEntry.create({
      data: {
        tenant_id: s.tenantId,
        account_id: accountId,
        title_id: title.id,
        direction: "in",
        amount: 150,
        currency: "BRL",
        payment_method: "cash",
        occurred_at: occurredAt,
        competencia,
        client_action_id: `phantom-${randomUUID()}`,
        created_by: s.userId,
        updated_by: s.userId,
      },
    });
    const act = await tx.impoundManualSettlement.create({
      data: {
        id: actId,
        tenant_id: s.tenantId,
        process_id: s.processId,
        actor_user_id: s.userId,
        client_action_id: `phantom-${randomUUID()}`,
        request_fingerprint: "0".repeat(64),
        title_id: title.id,
        entry_id: entry.id,
        account_id: accountId,
        payment_method: "cash",
        amount: 150,
        paid_at: occurredAt,
        receipt_snapshot: { version: 1, phantom: true },
        created_by: s.userId,
      },
    });
    await tx.impoundManualSettlementLine.create({
      data: { tenant_id: s.tenantId, settlement_id: act.id, charge_id: chargeId, amount: 150 },
    });
  });
}

// Retrato do dinheiro do teste (ESCOPADO ao tenant/processo descartável): o que a atomicidade tem de
// preservar. Os títulos do processo são os dos atos de quitação (source_id = id do ato, Emenda P5b —
// o vínculo viaja por impound_manual_settlements); `paid` é a soma de paid_amount deles (string, como
// o banco devolve).
async function snapshot(h: Harness, tenantId: string, processId: string): Promise<Snapshot> {
  const rows = await h.client.$queryRaw<Array<Snapshot>>`
    SELECT
      (SELECT count(*)::int FROM financial_titles
        WHERE tenant_id = ${tenantId}::uuid AND source_type = 'impound_process'
          AND source_id IN (SELECT id FROM impound_manual_settlements
            WHERE tenant_id = ${tenantId}::uuid AND process_id = ${processId}::uuid)) AS titles,
      (SELECT count(*)::int FROM financial_entries WHERE tenant_id = ${tenantId}::uuid) AS entries,
      (SELECT count(*)::int FROM impound_manual_settlements WHERE tenant_id = ${tenantId}::uuid) AS acts,
      (SELECT count(*)::int FROM impound_manual_settlement_lines WHERE tenant_id = ${tenantId}::uuid) AS lines,
      (SELECT count(*)::int FROM process_charges
        WHERE tenant_id = ${tenantId}::uuid AND process_id = ${processId}::uuid AND settled_at IS NOT NULL) AS settled,
      (SELECT count(*)::int FROM process_charges
        WHERE tenant_id = ${tenantId}::uuid AND process_id = ${processId}::uuid AND kind = 'ADJUSTMENT') AS adjustments,
      (SELECT count(*)::int FROM custody_events
        WHERE tenant_id = ${tenantId}::uuid AND process_id = ${processId}::uuid AND type = 'SETTLEMENT') AS "settlementEvents",
      (SELECT COALESCE(SUM(paid_amount), 0)::text FROM financial_titles
        WHERE tenant_id = ${tenantId}::uuid AND source_type = 'impound_process'
          AND source_id IN (SELECT id FROM impound_manual_settlements
            WHERE tenant_id = ${tenantId}::uuid AND process_id = ${processId}::uuid)) AS paid`;
  const row = rows[0];
  assert.ok(row, "o retrato do dinheiro tem de voltar");
  return row;
}

function receiptOf(result: ManualSettlementResult | undefined, label: string): { replayed: boolean; receipt: ManualSettlementReceipt } {
  assert.ok(result, `${label}: o ato tem de responder`);
  assert.equal(result!.kind, "settlement", `${label}: esperado um ato de quitação (com recibo)`);
  if (result!.kind !== "settlement") {
    throw new Error(`invariante do arnês: ${label} não devolveu recibo`);
  }
  return { replayed: result.replayed, receipt: result.receipt };
}

function isDomainError(error: unknown, statusCode: number, reason: string): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    (error as { statusCode?: unknown }).statusCode === statusCode &&
    (error as { reason?: unknown }).reason === reason
  );
}

function reasonOf(error: unknown): string | undefined {
  return typeof error === "object" && error !== null ? (error as { reason?: string }).reason : undefined;
}

function describe(error: unknown): string {
  return typeof error === "object" && error !== null
    ? `${(error as { statusCode?: unknown }).statusCode ?? "?"}/${(error as { reason?: unknown }).reason ?? "?"}`
    : String(error);
}

// Teardown ESCOPADO aos tenants descartáveis desta execução, em ordem de FK — nunca sentença sobre a base
// inteira (P-JUNTA-LIMPEZA-BASE-VIVA). `session_replication_role = replica` desliga os triggers append-only.
async function teardown(h: Harness): Promise<void> {
  const { client } = h;
  try {
    for (const tenantId of h.tenantIds) {
      await client.$transaction(async (tx) => {
        await tx.$executeRawUnsafe("SET LOCAL session_replication_role = 'replica'");
        await tx.$executeRawUnsafe("DELETE FROM impound_manual_settlement_lines WHERE tenant_id = $1::uuid", tenantId);
        await tx.$executeRawUnsafe("DELETE FROM impound_manual_settlements WHERE tenant_id = $1::uuid", tenantId);
        await tx.$executeRawUnsafe("DELETE FROM financial_entries WHERE tenant_id = $1::uuid", tenantId);
        await tx.$executeRawUnsafe("DELETE FROM financial_cash_sessions WHERE tenant_id = $1::uuid", tenantId);
        await tx.$executeRawUnsafe("DELETE FROM financial_titles WHERE tenant_id = $1::uuid", tenantId);
        await tx.$executeRawUnsafe("DELETE FROM financial_period_closes WHERE tenant_id = $1::uuid", tenantId);
        await tx.$executeRawUnsafe("DELETE FROM financial_accounts WHERE tenant_id = $1::uuid", tenantId);
        await tx.$executeRawUnsafe("DELETE FROM release_requirement_checks WHERE tenant_id = $1::uuid", tenantId);
        await tx.$executeRawUnsafe("DELETE FROM impound_releases WHERE tenant_id = $1::uuid", tenantId);
        await tx.$executeRawUnsafe("DELETE FROM attachments WHERE tenant_id = $1::uuid", tenantId);
        await tx.$executeRawUnsafe("DELETE FROM process_charges WHERE tenant_id = $1::uuid", tenantId);
        await tx.$executeRawUnsafe("DELETE FROM impound_outbox_events WHERE tenant_id = $1::uuid", tenantId);
        await tx.$executeRawUnsafe("DELETE FROM custody_events WHERE tenant_id = $1::uuid", tenantId);
        await tx.$executeRawUnsafe("DELETE FROM impound_processes WHERE tenant_id = $1::uuid", tenantId);
        // B-GRV-PATIO-INTEGRACOES (fixture): o pátio e a filial que a semente agora cria.
        await tx.$executeRawUnsafe("DELETE FROM yards WHERE tenant_id = $1::uuid", tenantId);
        await tx.$executeRawUnsafe("DELETE FROM branches WHERE tenant_id = $1::uuid", tenantId);
        await tx.$executeRawUnsafe("DELETE FROM jurisdiction_profiles WHERE tenant_id = $1::uuid", tenantId);
        await tx.$executeRawUnsafe("DELETE FROM tariffs WHERE tenant_id = $1::uuid", tenantId);
        await tx.$executeRawUnsafe("DELETE FROM price_tables WHERE tenant_id = $1::uuid", tenantId);
        await tx.$executeRawUnsafe("DELETE FROM service_catalog WHERE tenant_id = $1::uuid", tenantId);
        await tx.$executeRawUnsafe("DELETE FROM user_access_scopes WHERE tenant_id = $1::uuid", tenantId);
        await tx.$executeRawUnsafe("DELETE FROM users WHERE tenant_id = $1::uuid", tenantId);
        await tx.$executeRawUnsafe("DELETE FROM audit_logs WHERE tenant_id = $1::uuid", tenantId);
      });
      await client.tenant.deleteMany({ where: { id: tenantId } });
    }
  } finally {
    await client.$disconnect();
  }
}
