import assert from "node:assert/strict";
import { seedAuctionOwnerAr } from "./helpers/auction-eligible-memory.js";
import test from "node:test";
import { MemoryAuctionWinnerRepository } from "../src/modules/auction/auction-winner.repository.js";

const winner = { tenantId: "org-a", saleId: "sale-1", name: "Pessoa Sintetica", documentType: "CPF", documentNumber: "12345678901", recordedBy: "author" };

test("arrematante: recibo publico exclui dados pessoais mesmo em linha enriquecida", async () => {
  const { AuctionService } = await import("../src/modules/auction/auction.service.js");
  const row = { rowNumber: 2, status: "APPLIED", attemptId: "sale-1", name: winner.name, documentNumber: winner.documentNumber };
  const service = Object.create(AuctionService.prototype) as { receiptLine(tenantId: string, row: unknown, line: () => undefined): Promise<unknown> };
  const receipt = await service.receiptLine("org-a", row, () => undefined);
  assert.deepEqual(receipt, { row: 2, status: "APPLIED", code: undefined, reason: undefined, attempt_id: "sale-1" });
  assert.doesNotMatch(JSON.stringify(receipt), /Pessoa Sintetica|12345678901/);
});

test("arrematante: guardado uma vez, isolado e nao vaza no erro", async () => {
  const repo = new MemoryAuctionWinnerRepository();
  await repo.save(undefined, winner);
  await repo.save(undefined, winner);
  assert.equal((await repo.findForSale("org-a", "sale-1", true))?.name, winner.name);
  assert.equal(await repo.findForSale("org-a", "sale-1", false), undefined);
  assert.equal(await repo.findForSale("org-b", "sale-1", true), undefined);
  await assert.rejects(() => repo.save(undefined, { ...winner, name: "Outra Pessoa" }), (error: Error) => {
    assert.doesNotMatch(error.message, /Pessoa|12345678901/);
    return true;
  });
  assert.equal((await repo.findForSale("org-a", "sale-1", true))?.name, winner.name);
});

test("arrematante: prisma nao consulta sem permissao e filtra organizacao", async () => {
  const { PrismaAuctionWinnerRepository } = await import("../src/modules/auction/auction-winner.repository.js");
  const repo = new PrismaAuctionWinnerRepository();
  let calls = 0;
  const tx = { $queryRaw: async (_parts: TemplateStringsArray, ...values: unknown[]) => { calls++; assert.deepEqual(values, ["org-a", "sale-1"]); return []; } };
  assert.equal(await repo.findForSale("org-a", "sale-1", false, tx as never), undefined);
  assert.equal(calls, 0);
  assert.equal(await repo.findForSale("org-a", "sale-1", true, tx as never), undefined);
  assert.equal(calls, 1);
});

test("arrematante: erro do banco nao revela dados", async () => {
  const { PrismaAuctionWinnerRepository } = await import("../src/modules/auction/auction-winner.repository.js");
  const repo = new PrismaAuctionWinnerRepository();
  const tx = { $executeRaw: async () => { throw new Error(`${winner.name} ${winner.documentNumber}`); } };
  await assert.rejects(() => repo.save(tx as never, winner), (error: Error) => {
    assert.equal(error.message, "auction_winner_save_failed");
    return true;
  });
});

const actor = { tenantId: "11111111-1111-4111-8111-111111111111", userId: "22222222-2222-4222-8222-222222222222" };
const processId = "33333333-3333-4333-8333-333333333333";
const eventId = "44444444-4444-4444-8444-444444444444";
const saleFields = { round_number: 1, winner_ref: "REF", sold_amount: "100.00", sale_note_reference: "N" };
const identityFields = {
  winner_name: winner.name,
  winner_document_type: winner.documentType,
  winner_document_number: winner.documentNumber,
};

async function memorySale() {
  const { AuctionService } = await import("../src/modules/auction/auction.service.js");
  const { InMemoryAuctionRepository } = await import("../src/modules/auction/auction.repository.js");
  const { getMemoryImpoundRepositoryForTests, resetImpoundRuntimeForTests } = await import("../src/modules/impound/impound.service.js");
  const { resetNotificationRuntimeForTests } = await import("../src/modules/impound/impound.notifications.service.js");
  resetImpoundRuntimeForTests(); resetNotificationRuntimeForTests();
  const process = { id: processId, tenantId: actor.tenantId, status: "LOTTED", profileId: "55555555-5555-4555-8555-555555555555", enteredAt: new Date("2025-01-01T12:00:00Z") };
  getMemoryImpoundRepositoryForTests().seedProcessForTests({ ...process, originAuthority: "Autoridade sintética", vehicleUnidentified: true, custodySeqHead: 0, createdAt: process.enteredAt, updatedAt: process.enteredAt } as never);
  await seedAuctionOwnerAr(actor.tenantId, processId, process.enteredAt);
  const events: unknown[] = [];
  const impound = {
    findProcessById: async () => process,
    clearLegacyFreeze: async () => false,
    closeDailySuspension: async () => false,
    listDailySuspensions: async () => [],
    applyTransition: async (input: { to: string; event: unknown }) => {
      process.status = input.to;
      events.push(input.event);
    },
  };
  const repository = new InMemoryAuctionRepository(impound as never, async () => false);
  repository.setAuctionProfileForTests(actor.tenantId, process.profileId, { scope: "PUBLIC_AGREEMENT", ownerNotifDays: 10, noticeEdictDay: 30, auctionEligibleDay: 60 });
  const edict = { tenantId: actor.tenantId, processId, roundNumber: 1, status: "LOTTED", classification: "CONSERVED", edictReference: "EDITAL", publishedAt: new Date(), businessDays: 15, minBidAmount: "50.00" };
  Object.assign(repository, {
    edicts: [edict],
    getEvent: async () => ({ auctionOn: new Date("2026-06-01") }),
  });
  repository.addLotForTests({
    id: eventId, tenantId: actor.tenantId, eventId, processId, status: "PLANNED",
  } as never);
  const service = Object.assign(Object.create(AuctionService.prototype) as AuctionService, {
    repository,
    assertAuctionProcessScope: async () => process,
    requireEventInScope: async () => undefined,
    resolveEventLot: async () => ({ processId }),
    custodyDocumentationGap: async () => undefined,
    closeDailies: async () => ({ errors: 0 }),
    chargeState: async () => ({ dailyShortfall: 0, nAccrueAtFreeze: 0 }),
  });
  return { service, repository, events };
}

test("arrematante: identidade acompanha venda manual ate a porta atomica", async () => {
  const { service, repository, events } = await memorySale();
  const sale = await service.recordSale(actor, processId, saleFields);
  assert.equal(sale.created, true);
  const replay = await service.recordSale(actor, processId, { ...saleFields, ...identityFields });
  assert.equal(replay.created, false);
  const read = () => repository.winners.findForSale(actor.tenantId, sale.attempt.id, true);
  const saved = await read();
  assert.equal(saved?.name, winner.name);
  const otherActor = { ...actor, userId: "55555555-5555-4555-8555-555555555555" };
  assert.equal((await service.recordSale(otherActor, processId, { ...saleFields, ...identityFields })).attempt.id, sale.attempt.id);
  assert.deepEqual(await read(), saved);
  for (const changed of [{ winner_name: "Outro Nome" }, { winner_document_number: "98765432100" }]) {
    await assert.rejects(service.recordSale(otherActor, processId, { ...saleFields, ...identityFields, ...changed }), {
      statusCode: 409, reason: "auction_winner_conflict",
      message: "A identidade do arrematante difere da já registrada. Nada foi alterado.",
    });
  }
  assert.deepEqual(await read(), saved);
  assert.equal(events.length, 1);
});

test("arrematante: identidade incompleta pede apenas os dados ausentes em português", async () => {
  const { service, repository } = await memorySale();
  await assert.rejects(service.recordSale(actor, processId, { ...saleFields, winner_name: winner.name }), {
    statusCode: 422,
    reason: "winner_incomplete",
    message: "Preencha os campos do arrematante: tipo do documento, número do documento.",
  });
  await assert.rejects(service.recordSale(actor, processId, {
    ...saleFields, winner_document_type: winner.documentType, winner_document_number: winner.documentNumber,
  }), {
    statusCode: 422,
    reason: "winner_incomplete",
    message: "Preencha os campos do arrematante: nome.",
  });
  assert.equal((await repository.getState(actor.tenantId, processId))?.attempts.length, 0);
});

test("arrematante: primeiro retorno grava identidade e recibo sem dados pessoais", async () => {
  const { service, repository, events } = await memorySale();
  const row = { outcome: "SOLD", process_id: processId, ...saleFields, ...identityFields };
  const content = `${Object.keys(row).join(",")}\n${Object.values(row).join(",")}\n`;
  const response = await service.importResults(actor, eventId, { content });
  assert.equal(response.appliedCount, 1, JSON.stringify(response.rows));
  const [attempt] = (await repository.getState(actor.tenantId, processId))!.attempts;
  assert.equal((await repository.winners.findForSale(actor.tenantId, attempt.id, true))?.documentNumber, winner.documentNumber);
  const batch = await repository.getResultImportBySha256(actor.tenantId, eventId, response.fileSha256!);
  assert.ok(batch);
  const rows = await repository.listResultImportRows(actor.tenantId, batch.id);
  assert.equal(rows.length, 1);
  const replay = await service.importResults(actor, eventId, { content });
  assert.equal(replay.created, false);
  assert.doesNotMatch(JSON.stringify({ response, batch, rows, attempt, events, replay }), /Pessoa Sintetica|12345678901/);
});

test("arrematante: porta de repeticao recusa venda ausente ou diferente", async () => {
  const { service, repository } = await memorySale();
  const input = { tenantId: actor.tenantId, processId, roundNumber: 1, soldAmount: "100.00", winnerRef: "REF", saleNoteReference: "N", winner, actorId: actor.userId };
  await assert.rejects(async () => repository.recordSaleWinnerAtomic(input), { statusCode: 409 });
  const sale = await service.recordSale(actor, processId, saleFields);
  await assert.rejects(repository.recordSaleWinnerAtomic({ ...input, soldAmount: "101.00" }), { statusCode: 409 });
  assert.equal(await repository.winners.findForSale(actor.tenantId, sale.attempt.id, true), undefined);
});

test("arrematante: recusa da identidade deixa processo lotado e sem venda", async (t) => {
  const { service, repository, events } = await memorySale();
  t.mock.method(repository.winners, "save", async () => { throw new Error("falha simulada na identidade"); });
  await assert.rejects(service.recordSale(actor, processId, { ...saleFields, ...identityFields }), /falha simulada/);
  const state = await repository.getState(actor.tenantId, processId);
  assert.equal(state?.status, "LOTTED");
  assert.deepEqual(state?.attempts, []);
  assert.deepEqual(events, []);
});

test("arrematante: repeticao Prisma grava com o executor da trava", async (t) => {
  const { RlsPrismaAuctionRepository } = await import("../src/modules/auction/auction-prisma.repository.js");
  const { PrismaAuctionWinnerRepository } = await import("../src/modules/auction/auction-winner.repository.js");
  const operations: string[] = [];
  const timestamp = new Date();
  const tx = {
    $executeRaw: async () => { operations.push("tenant"); },
    $queryRaw: async () => { operations.push("trava"); return [{ status: "AUCTIONED" }]; },
    auctionAttempt: { findMany: async () => {
      operations.push("venda");
      return [{
        id: winner.saleId, tenant_id: actor.tenantId, process_id: processId,
        round_number: 1, outcome: "SOLD", winner_ref: "REF", sold_amount: "100.00",
        sale_note_reference: "N", created_at: timestamp, updated_at: timestamp,
      }];
    } },
  };
  let inTransaction = false;
  const prisma = {
    $transaction: async (work: (executor: typeof tx) => Promise<unknown>) => {
      inTransaction = true;
      try {
        return await work(tx);
      } finally {
        inTransaction = false;
      }
    },
  };
  t.mock.method(PrismaAuctionWinnerRepository.prototype, "save", async (executor: unknown) => {
    assert.equal(inTransaction, true, "a identidade deve ser gravada antes do commit");
    assert.equal(executor, tx);
    operations.push("identidade");
  });
  const repository = new RlsPrismaAuctionRepository(prisma as never);
  const result = await repository.recordSaleWinnerAtomic({
    tenantId: actor.tenantId, processId, roundNumber: 1, soldAmount: "100.00",
    winnerRef: "REF", saleNoteReference: "N", winner, actorId: actor.userId,
  });
  assert.equal(result.created, false);
  assert.deepEqual(operations, ["tenant", "trava", "venda", "identidade"]);
});

test("arrematante: erro inesperado da venda vira recibo sem dados pessoais", async (t) => {
  const { service, repository } = await memorySale();
  t.mock.method(repository, "recordSaleAtomic", async () => {
    throw new Error(`Falha do driver: ${winner.name} ${winner.documentNumber}`);
  });
  const row = { outcome: "SOLD", process_id: processId, ...saleFields, ...identityFields };
  const content = `${Object.keys(row).join(",")}\n${Object.values(row).join(",")}\n`;
  const result = await service.importResults(actor, eventId, { content });
  assert.equal(result.rejectedCount, 1);
  const [stored] = await repository.listResultImportRows(actor.tenantId, result.importId!);
  assert.equal(stored.errorReason, "Não foi possível registrar o resultado.");
  assert.doesNotMatch(JSON.stringify({ result, stored }), /Pessoa Sintetica|12345678901/);
});

test("arrematante: CSV cotado conserva a identidade somente na sua tabela", async () => {
  const name = 'NOME-MARCADOR-UM, NOME-MARCADOR-DOIS; "NOME-MARCADOR-TRES"\r\nNOME-MARCADOR-QUATRO';
  for (const delimiter of [",", ";"]) {
    const { service, repository, events } = await memorySale();
    const header = ["outcome", "process_id", "round_number", "winner_ref", "sold_amount", "sale_note_reference", "winner_document_type", "winner_document_number", "winner_name", "external_ref"];
    const nameField = '"' + name.replaceAll('"', '""') + '"';
    const cells = ["SOLD", processId, "1", "REF", "100.00", "NOTA", "CPF", winner.documentNumber, nameField, "RETORNO-01"];
    const content = [header, cells].map((line) => line.join(delimiter)).join("\r\n");
    const response = await service.importResults(actor, eventId, { content });
    assert.equal(response.appliedCount, 1, JSON.stringify(response.rows));
    const state = await repository.getState(actor.tenantId, processId);
    const [attempt] = state!.attempts;
    const batch = await repository.getResultImportBySha256(actor.tenantId, eventId, response.fileSha256!);
    const rows = await repository.listResultImportRows(actor.tenantId, batch!.id);
    assert.equal(rows[0]?.externalRef, "RETORNO-01");
    const replay = await service.importResults(actor, eventId, { content });
    assert.equal(replay.appliedCount, 1);
    assert.doesNotMatch(JSON.stringify({ response, replay, batch, rows, state, events }), /NOME-MARCADOR-|12345678901/);
    const saved = await repository.winners.findForSale(actor.tenantId, attempt.id, true);
    assert.equal(saved?.name, name);
    assert.equal(saved?.documentNumber, winner.documentNumber);
  }
});

test("arrematante: CSV com numero de colunas errado recusa a linha sem aproveitar dados", async () => {
  const { service, repository, events } = await memorySale();
  const row = { outcome: "SOLD", process_id: processId, ...saleFields, ...identityFields, external_ref: "RETORNO-01" };
  const cells = Object.values(row);
  const content = [
    Object.keys(row).join(","),
    [...cells, "MARCADOR-EXCEDENTE"].join(","),
    cells.slice(0, -1).join(","),
  ].join("\n");
  const response = await service.importResults(actor, eventId, { content });
  const expected = [2, 3].map((rowNumber) => ({
    row: rowNumber, status: "REJECTED", code: "CSV_COLUMN_COUNT",
    reason: "A quantidade de colunas da linha difere do cabeçalho.",
  }));
  assert.deepEqual(response.rows, expected);
  const state = await repository.getState(actor.tenantId, processId);
  assert.deepEqual(state?.attempts, []);
  assert.deepEqual(events, []);
  const batch = await repository.getResultImportBySha256(actor.tenantId, eventId, response.fileSha256!);
  const rows = await repository.listResultImportRows(actor.tenantId, batch!.id);
  assert.deepEqual(rows, []);
  const replay = await service.importResults(actor, eventId, { content });
  assert.deepEqual(replay.rows, expected);
  assert.doesNotMatch(JSON.stringify({ response, replay, batch, rows, state, events }), /MARCADOR-EXCEDENTE|Pessoa Sintetica|12345678901|RETORNO-01/);
});

test("arrematante: repeticao do recibo revalida processo sem publicar o id", async (t) => {
  const { service, repository } = await memorySale();
  await service.recordSale(actor, processId, saleFields);
  const content = `outcome,process_id,round_number\nDESERTED,${processId},1`;
  const first = await service.importResults(actor, eventId, { content });
  assert.equal(first.rejectedCount, 1);
  assert.equal((first.rows[0] as { code: string }).code, "RESULT_DIFFERS");
  const getState = repository.getState.bind(repository);
  const calls = t.mock.method(repository, "getState", getState);
  const replay = await service.importResults(actor, eventId, { content });
  assert.equal(replay.created, false);
  assert.deepEqual(calls.mock.calls.map(({ arguments: args }) => args), [
    [actor.tenantId, processId], [actor.tenantId, processId],
  ]);
  assert.doesNotMatch(JSON.stringify(replay), new RegExp(processId));
  assert.equal(Object.hasOwn(replay.rows[0] as object, "processId"), false);
  assert.equal(Object.hasOwn(replay.rows[0] as object, "process_id"), false);
});
