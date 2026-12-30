import { randomUUID } from "node:crypto";
import test from "node:test";

import { InMemoryFiscalDocumentRepository } from "../src/modules/fiscal/fiscal-document.repository.js";
import { FiscalDocumentService } from "../src/modules/fiscal/fiscal-document.service.js";
import type { FiscalDocument } from "../src/modules/fiscal/fiscal-document.types.js";
import { InMemoryFiscalRepository } from "../src/modules/fiscal/fiscal.repository.js";
import { FiscalService } from "../src/modules/fiscal/fiscal.service.js";
import { getMemoryProcessPartyRoleRepositoryForTests } from "../src/modules/parties/process-party.service.js";
import { EVENTO_ACCESS_KEY, eventoIssuer } from "./fixtures/national-nfse-eventos-v102.js";
import { assertCancellationConnection, cancellationConnections } from "./helpers/national-nfse-cancel-connection.js";

for (const { name, scenario } of cancellationConnections) {
  test("G-01 [CA-Y5-NAC-3/5] memória | " + name, async (t) => {
    const tenantId = randomUUID();
    const actorId = randomUUID();
    const settings = new InMemoryFiscalRepository();
    const documents = new InMemoryFiscalDocumentRepository();
    const setting = await settings.createIssuerSetting({
      tenantId, scopeType: "TENANT", issuerDocument: eventoIssuer.documentKey,
      issuerMunicipalityCode: "3550308", credentialSecretRef: "fake-ref", createdBy: actorId,
    });
    const now = new Date("2026-12-28T11:00:00Z");
    const document: FiscalDocument = {
      id: randomUUID(), tenantId, processId: randomUUID(), chargeId: randomUUID(), yardId: randomUUID(),
      documentType: "NFSE", status: "CONFIRMED", number: "42", accessKey: EVENTO_ACCESS_KEY,
      totalAmount: "100.00", currency: "BRL", recipientRole: "OWNER",
      classificationId: randomUUID(), taxRuleId: randomUUID(), providerCode: "NATIONAL", providerContractVersion: "1.02",
      issuerSettingId: setting.id, dispatchState: "DONE", actorId,
      clientActionId: randomUUID(), payloadDigest: "synthetic", issuedAt: now, confirmedAt: now, createdAt: now, updatedAt: now,
    };
    documents.seedDocumentForTests(document);
    await assertCancellationConnection(t, scenario, document, documents, (issuer) =>
      new FiscalDocumentService(documents, new FiscalService(settings), getMemoryProcessPartyRoleRepositoryForTests(), { assertAccess: async () => {} }, issuer));
  });
}
