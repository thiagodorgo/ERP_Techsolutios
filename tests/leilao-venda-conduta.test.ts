import assert from "node:assert/strict";
import { seedAuctionOwnerAr } from "./helpers/auction-eligible-memory.js";
import { getMemoryImpoundRepositoryForTests } from "../src/modules/impound/impound.service.js";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { AuctionService } from "../src/modules/auction/auction.service.js";
import { InMemoryAuctionRepository } from "../src/modules/auction/auction.repository.js";
import { localDateStr } from "../src/modules/charging/charge.accrual.js";
import { InMemoryUserAccessScopeStore } from "../src/modules/core-saas/services/user-access-scope.service.js";
import { InMemoryImpoundRepository } from "../src/modules/impound/impound.repository.js";

async function fixture(conduct: string, inspectionComplete = true) {
  const tenantId = randomUUID();
  const userId = randomUUID();
  const processId = randomUUID();
  const yardId = randomUUID();
  const actor = { tenantId, userId };
  const occurredAt = new Date();
  const enteredAt = new Date(occurredAt.getTime() - 120 * 86_400_000);
  const impound = getMemoryImpoundRepositoryForTests();
  const scopes = new InMemoryUserAccessScopeStore();
  await scopes.replace({ tenantId, userId, actorUserId: userId, scopes: [{ scopeType: "ORGANIZATION", resourceId: null }] });
  const process = {
    id: processId, tenantId, yardId, profileId: randomUUID(), originAuthority: "Autoridade",
    vehicleUnidentified: true, enteredAt, custodySeqHead: 0, createdAt: enteredAt, updatedAt: enteredAt,
  };
  impound.seedProcessForTests({ ...process, status: "AUCTION_ELIGIBLE" });
  const repository = new InMemoryAuctionRepository(impound, async () => false);
  repository.setAuctionProfileForTests(tenantId, process.profileId, { scope: "PUBLIC_AGREEMENT", ownerNotifDays: 10, noticeEdictDay: 30, auctionEligibleDay: 60 });
  await seedAuctionOwnerAr(tenantId, processId, enteredAt);
  await repository.registerEdictAtomic({ tenantId, processId, roundNumber: 1, actorId: userId, occurredAt });
  repository.mutateEdictForTests(tenantId, processId, 1, { conduct, status: "LOTTED" });
  const seeded = await impound.findProcessById(tenantId, processId);
  assert.ok(seeded);
  impound.seedProcessForTests({ ...seeded, status: "LOTTED" });

  const service = new AuctionService(
    repository, impound, async () => undefined, async () => [], async () => undefined, async () => false,
    async () => ({ examined: true, accrued: 0, errors: 0 }), async () => undefined,
    async () => inspectionComplete, async () => true, undefined, scopes,
  );
  const body = { round_number: 1, auction_on: localDateStr(occurredAt, "America/Sao_Paulo"), sold_amount: "100.00" };
  return { actor, processId, repository, impound, service, body };
}

test("CL-06: resultado de rodada externa dispensa edital, classificação, reserva, nota e arrematante", async () => {
  const { actor, processId, service, body } = await fixture("AUCTIONEER");
  const sale = await service.recordSale(actor, processId, body, undefined, { allowExternalSale: true });
  assert.equal(sale.status, "AUCTIONED");
  assert.equal(sale.attempt.soldAmount, "100.00");
  assert.equal(sale.attempt.winnerRef, undefined);
  assert.equal(sale.attempt.saleNoteReference, undefined);
  assert.equal((await service.recordSale(actor, processId, body, undefined, { allowExternalSale: true })).created, false);
});

test("CL-06: dispensa fechada por padrão e restrita à condução gravada", async () => {
  const external = await fixture("AUCTIONEER");
  await assert.rejects(external.service.recordSale(external.actor, external.processId, external.body), { reason: "auction_external_sale_disabled" });
  for (const conduct of ["INTERNAL", "UNKNOWN"]) {
    const { actor, processId, repository, service, body } = await fixture(conduct);
    await assert.rejects(
      service.recordSale(actor, processId, { ...body, conduct: "AUCTIONEER" }, undefined, { allowExternalSale: true }),
      { reason: "sale_winner_missing" },
    );
    const state = await repository.getState(actor.tenantId, processId);
    assert.equal(state?.status, "LOTTED");
    assert.deepEqual(state?.attempts, []);
  }
});

test("CL-06: ficam obrigatórios o valor, o lote da rodada e a documentação de custódia", async () => {
  const { actor, processId, repository, service, body } = await fixture("AUCTIONEER");
  for (const sold_amount of [undefined, "99.99"]) {
    await assert.rejects(
      service.recordSale(actor, processId, { ...body, sold_amount }, undefined, { allowExternalSale: true }),
      { reason: "sale_below_min_bid" },
    );
  }
  await assert.rejects(
    service.recordSale(actor, processId, { ...body, round_number: 2 }, undefined, { allowExternalSale: true }),
    { reason: "sale_winner_missing" },
  );
  repository.mutateEdictForTests(actor.tenantId, processId, 1, { status: "DESIGNATED" });
  await assert.rejects(service.recordSale(actor, processId, body, undefined, { allowExternalSale: true }), { reason: "sale_round_not_lotted" });
  const undocumented = await fixture("AUCTIONEER", false);
  await assert.rejects(
    undocumented.service.recordSale(undocumented.actor, undocumented.processId, undocumented.body, undefined, { allowExternalSale: true }),
    { reason: "auction_custody_inspection_incomplete" },
  );
});

async function internalRound(minBidAmount: string) {
  const ctx = await fixture("INTERNAL");
  ctx.repository.mutateEdictForTests(ctx.actor.tenantId, ctx.processId, 1, {
    classification: "CONSERVED", edictReference: "EDITAL-1", publishedAt: new Date(), businessDays: 15, minBidAmount,
  });
  return { ...ctx, body: { ...ctx.body, winner_ref: "ARREMATANTE", sale_note_reference: "NOTA-1" } };
}

for (const door of ["serviço", "repositório"] as const) {
  test(`CL-06 G1: ${door} aplica o maior valor entre o piso de venda e a reserva`, async (t) => {
    for (const [reserve, amount, accepted] of [
      ["90.00", "99.99", false],
      ["90.00", "100.00", true],
      ["150.00", "149.99", false],
    ] as const) {
      const { actor, processId, repository, impound, service, body } = await internalRound(reserve);
      const write = t.mock.method(repository, "recordSaleAtomic");
      const sell = () => door === "serviço"
        ? service.recordSale(actor, processId, { ...body, sold_amount: amount })
        : repository.recordSaleAtomic({
          ...actor, processId, expectedFrom: "LOTTED", roundNumber: 1, occurredAt: new Date(),
          auctionOn: body.auction_on, soldAmount: amount, winnerRef: body.winner_ref,
          saleNoteReference: body.sale_note_reference,
        });

      if (accepted) {
        const sale = await sell();
        assert.equal(sale.created, true);
        assert.equal(sale.attempt.soldAmount, amount);
        continue;
      }

      const before = await impound.findProcessById(actor.tenantId, processId);
      await assert.rejects(sell, { statusCode: 409, reason: "sale_below_min_bid" });
      if (door === "serviço") assert.equal(write.mock.callCount(), 0, "A prévia deve recusar antes da gravação");
      assert.deepEqual(await impound.findProcessById(actor.tenantId, processId), before);
      assert.deepEqual((await repository.getState(actor.tenantId, processId))?.attempts, []);
    }
  });
}

test("CL-06 G1: vincular arrematante a venda existente conserva o valor gravado", async () => {
  const { actor, processId, repository, impound, service, body } = await internalRound("90.00");
  const process = await impound.findProcessById(actor.tenantId, processId);
  assert.ok(process);
  impound.seedProcessForTests({ ...process, status: "AUCTIONED" });
  const sold = {
    id: randomUUID(), tenantId: actor.tenantId, processId, roundNumber: 1, outcome: "SOLD" as const,
    soldAmount: "99.99", winnerRef: body.winner_ref, saleNoteReference: body.sale_note_reference,
    auctionedOn: body.auction_on, createdAt: new Date(), updatedAt: new Date(),
  };
  repository.seedAttemptForTests(sold);

  const result = await service.recordSale(actor, processId, {
    ...body, sold_amount: sold.soldAmount, winner_name: "Arrematante de teste",
    winner_document_type: "CPF", winner_document_number: "12345678901",
  });
  assert.equal(result.created, false);
  assert.deepEqual((await repository.getState(actor.tenantId, processId))?.attempts, [sold]);
  assert.equal((await repository.winners.findForSale(actor.tenantId, sold.id, true))?.name, "Arrematante de teste");
});
