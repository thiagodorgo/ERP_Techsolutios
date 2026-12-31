import { seedMemoryConfirmedWinner } from "./helpers/auction-confirmed-winner.js";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";

import { MemoryAuctionPickupReportRepository } from "../src/modules/auction/auction-pickup-report.repository.js";
import { AuctionPickupReportService } from "../src/modules/auction/auction-pickup-report.service.js";
import { createMemoryAuctionService, getMemoryAuctionRepositoryForTests } from "../src/modules/auction/auction.service.js";
import type { AuctionActorContext, AuctionAttempt } from "../src/modules/auction/auction.types.js";
import { InMemoryBranchRepository } from "../src/modules/branches/branch.repository.js";
import { getMemoryUserAccessScopeStoreForTests } from "../src/modules/core-saas/services/user-access-scope.service.js";
import type { AuthenticatedActor } from "../src/modules/core-saas/types/core-saas.types.js";
import { InMemoryFiscalDocumentRepository } from "../src/modules/fiscal/fiscal-document.repository.js";
import { getMemoryImpoundRepositoryForTests } from "../src/modules/impound/impound.service.js";
import { getMemoryPartyRepositoryForTests } from "../src/modules/parties/party.service.js";
import { getMemoryYardRepositoryForTests } from "../src/modules/yard/yard.service.js";

test("T-ADB05 (memória) — soma exata da relação antes de paginar e sob alçada", async () => {
  const tenantId = randomUUID();
  const userId = randomUUID();
  const profileId = randomUUID();
  const saleRecorderId = randomUUID();
  const date = new Date("2026-07-15T15:00:00Z");
  const maxSale = "9999999999.99";
  const auction = getMemoryAuctionRepositoryForTests();
  const impound = getMemoryImpoundRepositoryForTests();
  const yards = getMemoryYardRepositoryForTests();
  const yard = await yards.createYard({ tenantId, name: "Pátio A", address: "Rua A", timezone: "America/Sao_Paulo" });
  const winner = await getMemoryPartyRepositoryForTests().create({
    tenantId, kind: "PERSON", displayName: "Pessoa sintética", documentType: "CPF",
    documentKey: "00000000191", identityConfidence: "CONFIRMED", isActive: true, documents: [], contacts: [], kinds: [],
  });
  await getMemoryUserAccessScopeStoreForTests().replace({
    tenantId, userId, actorUserId: userId, scopes: [{ scopeType: "YARD", resourceId: yard.id }],
  });
  const pickupService = createMemoryAuctionService();
  pickupService.setPickupClockForTests(() => date);
  const writer: AuctionActorContext = {
    tenantId, userId, roles: ["manager"], permissions: ["auction:pickup", "impound:transition"],
  };
  const reader: AuthenticatedActor = {
    tenantId, userId, roles: ["legacy_yard_supervisor"], explicitPermissions: true,
    permissions: ["impound:read", "screen:patios.auctions"],
  };
  const moneyReader: AuthenticatedActor = { ...reader, permissions: [...reader.permissions, "reports:money:read"] };
  const report = new AuctionPickupReportService(
    new MemoryAuctionPickupReportRepository(auction, impound, yards, new InMemoryBranchRepository(), new InMemoryFiscalDocumentRepository()),
    { async listByUserForTenant() { return [{ scope_type: "YARD", yard_id: yard.id }]; } },
  );

  for (let index = 0; index < 1000; index++) {
    await seedPickup("AAAA" + String(index).padStart(3, "0"), maxSale);
  }
  // Um ato registrado ainda conta como retirada se não houver valor na venda vigente.
  await seedPickup("ZZZ9Z99");
  const first = await report.list(moneyReader, { limit: "1", sort: "plate", order: "asc" });
  const second = await report.list(moneyReader, { limit: "1", offset: "1", sort: "plate", order: "asc" });
  const afterEnd = await report.list(moneyReader, { limit: "1", offset: "1001" });

  assert.deepEqual([first.total, second.total, afterEnd.total], [1001, 1001, 1001]);
  assert.deepEqual([first.items[0]?.plate, second.items[0]?.plate, afterEnd.items], ["AAAA000", "AAAA001", []]);
  for (const page of [first, second, afterEnd]) {
    assert.equal(page.total_sold_amount, "9999999999990.00");
  }

  const filtered = await report.list(moneyReader, { plate: "aaaa-000" });
  assert.deepEqual([filtered.total, filtered.items[0]?.sold_amount, filtered.total_sold_amount], [1, maxSale, maxSale]);

  const missing = await report.list(moneyReader, { plate: "ZZZ9Z99" });
  assert.deepEqual([missing.total, missing.items[0]?.sold_amount, missing.total_sold_amount], [1, null, null]);

  const empty = await report.list(moneyReader, { plate: "XXX9X99" });
  assert.deepEqual([empty.total, empty.items, empty.total_sold_amount], [0, [], "0.00"]);

  const restricted = await report.list(reader, { limit: "1", sort: "plate", order: "asc" });
  assert.deepEqual(
    [restricted.total, restricted.items[0]?.sold_amount, restricted.total_sold_amount, restricted.money_restricted],
    [1001, null, null, true],
  );

  async function seedPickup(plate: string, soldAmount?: string) {
    const processId = randomUUID();
    impound.seedProcessForTests({
      id: processId, tenantId, yardId: yard.id, profileId, vehiclePlate: plate, vehicleUnidentified: false,
      originAuthority: "Órgão", status: "AUCTION_CLOSED", enteredAt: date, frozenAt: date,
      custodySeqHead: 0, createdAt: date, updatedAt: date,
    });
    const seedAttempt = (attempt: Pick<AuctionAttempt, "roundNumber" | "outcome" | "soldAmount" | "defaultedSaleRound">) => {
      auction.seedAttemptForTests({
        ...attempt, id: randomUUID(), tenantId, processId, recordedBy: saleRecorderId, createdAt: date, updatedAt: date,
      });
    };
    seedAttempt({ roundNumber: 1, outcome: "SOLD", soldAmount });
    await seedMemoryConfirmedWinner(tenantId, processId, winner.id);
    await pickupService.authorizePickup(writer, processId, {
      winner_party_id: winner.id, collector_party_id: winner.id,
      transport: { modality: "TOWED", plate: "XYZ1A23", carrier_name: "Transportador sintético" },
    });
    await pickupService.recordPickup(writer, processId);

    if (plate === "AAAA000") {
      seedAttempt({ roundNumber: 2, outcome: "SOLD", soldAmount: "500.01" });
      seedAttempt({ roundNumber: 3, outcome: "NO_PAYMENT", defaultedSaleRound: 2 });
    }
  }
});
