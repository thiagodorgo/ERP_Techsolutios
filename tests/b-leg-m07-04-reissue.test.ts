import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { seedActiveRemovalClassification } from "./helpers/fiscal-classification-fixture.js";

import {
  InMemoryFiscalDocumentRepository,
  type FiscalDocumentLedger,
  type ReserveFiscalDocumentInput,
} from "../src/modules/fiscal/fiscal-document.repository.js";

test("T-06 reemissão conserva a rejeitada e reserva uma nova nota viva para o mesmo encargo", async () => {
  const tenantId = randomUUID();
  const processId = randomUUID();
  const chargeId = randomUUID();
  const yardId = randomUUID();
  const actorId = randomUUID();
  const ledger: FiscalDocumentLedger = {
    loadProcess: async () => ({ status: "RELEASED", yardId, removalDocumentNumber: null }),
    loadCharge: async () => ({ id: chargeId, kind: "REMOVAL", totalAmount: "150.00", currency: "BRL", description: null, refDate: null, settledAt: new Date() }),
    loadYard: async () => ({ id: yardId, cityIbgeCode: "3550308" }),
  };
  const repository = new InMemoryFiscalDocumentRepository(ledger);
  const input = {
    tenantId, processId, chargeId, actorId,
    clientActionId: randomUUID(), now: new Date(),
    recipient: { role: "OWNER", partyId: randomUUID() },
    classification: await seedActiveRemovalClassification(tenantId, actorId),
    taxRule: { id: randomUUID(), status: "ACTIVE", approvedBy: actorId, approvedAt: new Date(), regime: "1", ratePercent: "5", taxCode: "ISS" },
    issuerSetting: { id: randomUUID(), issuerDocument: "12345678000190", dpsSeries: "00001", issuerMunicipalityCode: "3550308" },
  } as unknown as ReserveFiscalDocumentInput;
  const first = (await repository.reserve(input)).document;
  assert.equal((await repository.findByCharge(tenantId, processId, chargeId))?.id, first.id);
  const lease = await repository.leaseNextPending(tenantId, new Date(), 30_000);
  const rejected = await repository.markRejected(tenantId, first.id, "provider_rejected", new Date(), lease!.dispatchGeneration!);
  assert.equal(rejected?.status, "REJECTED");
  const second = (await repository.reserve({ ...input, clientActionId: randomUUID() })).document;
  assert.notEqual(second.id, first.id);
  assert.equal(second.status, "DRAFT");
  assert.equal((await repository.findByCharge(tenantId, processId, chargeId))?.id, second.id);
  assert.equal((await repository.findById(tenantId, first.id))?.status, "REJECTED");
});
