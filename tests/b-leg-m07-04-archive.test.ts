import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { seedActiveRemovalClassification } from "./helpers/fiscal-classification-fixture.js";

import { FiscalDocumentService } from "../src/modules/fiscal/fiscal-document.service.js";
import { InMemoryFiscalDocumentRepository, type FiscalDocumentLedger, type ReserveFiscalDocumentInput } from "../src/modules/fiscal/fiscal-document.repository.js";

test("T-05 archive — rejeitada sai da busca viva e replay mantém o mesmo arquivamento", async () => {
  const tenantId = randomUUID();
  const actorId = randomUUID();
  const yardId = randomUUID();
  const processId = randomUUID();
  const chargeId = randomUUID();
  const ledger: FiscalDocumentLedger = {
    loadProcess: async () => ({ status: "RELEASED", yardId, removalDocumentNumber: null }),
    loadCharge: async () => ({ id: chargeId, kind: "REMOVAL", totalAmount: "150.00", currency: "BRL", description: null, refDate: null, settledAt: new Date() }),
    loadYard: async () => ({ id: yardId, cityIbgeCode: "3550308" }),
  };
  const repository = new InMemoryFiscalDocumentRepository(ledger);
  const reserved = await repository.reserve({ tenantId, actorId, processId, chargeId,
    clientActionId: randomUUID(), now: new Date(), recipient: { role: "OWNER", partyId: randomUUID() },
    classification: await seedActiveRemovalClassification(tenantId, actorId),
    taxRule: { id: randomUUID(), status: "ACTIVE", approvedBy: actorId, approvedAt: new Date(), regime: "1", ratePercent: "5", taxCode: "ISS" },
    issuerSetting: { id: randomUUID(), issuerDocument: "12345678000190", dpsSeries: "00001", issuerMunicipalityCode: "3550308" },
  } as unknown as ReserveFiscalDocumentInput);
  const leased = await repository.leaseNextPending(tenantId, new Date(), 30_000);
  assert.equal(leased?.id, reserved.document.id);
  assert.equal(await repository.markSent(tenantId, reserved.document.id, new Date(), 30_000, leased!.dispatchGeneration!), true);
  const rejected = await repository.markRejected(tenantId, reserved.document.id, "provider_rejected", new Date(), leased!.dispatchGeneration!);
  assert.equal(rejected?.status, "REJECTED");
  const actor = { tenantId, userId: actorId, roles: ["manager"], permissions: [] };
  const service = new FiscalDocumentService(repository, {} as never, {} as never, { assertAccess: async () => {} });
  const clientActionId = randomUUID();
  const first = await service.archiveRejected(actor, reserved.document.id, { client_action_id: clientActionId });
  assert.equal(first.replayed, false);
  assert.equal(first.document.status, "REJECTED");
  assert.ok(first.document.archivedAt);
  assert.equal(await repository.findByCharge(tenantId, processId, chargeId), undefined);
  assert.equal((await repository.findById(tenantId, reserved.document.id))?.archivedAt?.getTime(), first.document.archivedAt.getTime());
  const replay = await service.archiveRejected(actor, reserved.document.id, { client_action_id: clientActionId });
  assert.equal(replay.replayed, true);
  assert.equal(replay.document.archivedAt?.getTime(), first.document.archivedAt.getTime());
  await assert.rejects(service.archiveRejected(actor, reserved.document.id, { client_action_id: randomUUID() }),
    (error: unknown) => typeof error === "object" && error !== null && "statusCode" in error &&
      error.statusCode === 422 && "reason" in error && error.reason === "archive_invalid_state");
});
