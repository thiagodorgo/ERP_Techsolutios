import { randomUUID } from "node:crypto";
import assert from "node:assert/strict";
import { setImmediate } from "node:timers/promises";
import test from "node:test";

import { InMemoryFiscalDocumentRepository } from "../src/modules/fiscal/fiscal-document.repository.js";
import { FiscalDocumentService } from "../src/modules/fiscal/fiscal-document.service.js";
import type { FiscalDocument } from "../src/modules/fiscal/fiscal-document.types.js";
import { InMemoryFiscalRepository } from "../src/modules/fiscal/fiscal.repository.js";
import { FiscalService } from "../src/modules/fiscal/fiscal.service.js";
import { getMemoryProcessPartyRoleRepositoryForTests } from "../src/modules/parties/process-party.service.js";
import { NationalNfseIssuer } from "../src/modules/fiscal/providers/national/national-nfse.issuer.js";
import { NationalNfseHttpClient } from "../src/modules/fiscal/providers/national/national-nfse.http-client.js";
import { EVENTO_ACCESS_KEY, eventoIssuer, signedCancelRequestXml } from "./fixtures/national-nfse-eventos-v102.js";
import { assertCancellationConnection, cancellationConnections } from "./helpers/national-nfse-cancel-connection.js";

test("N-01 · assinatura fora do prazo encerra a preparação e não envia o cancelamento atrasado", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const reason = "Erro na emissao da NFS-e sintetica";
  let startSigning!: () => void;
  const signing = new Promise<void>((resolve) => { startSigning = resolve; });
  let finishSigning!: (xml: string) => void;
  const signature = new Promise<string>((resolve) => { finishSigning = resolve; });
  let requests = 0;
  const client = new NationalNfseHttpClient(async () => {
    requests++;
    return new Response(null, { status: 503 });
  });
  const issuer = new NationalNfseIssuer({
    resolveDps: async () => undefined,
    resolveAction: async () => ({
      ...eventoIssuer, applicationVersion: "fixture", client,
      signCancellation() {
        startSigning();
        return signature;
      },
    }),
  });
  let outcome: unknown;
  const cancellation = issuer.cancel({
    issuer: {
      tenantId: randomUUID(), issuerSettingId: randomUUID(), credentialSecretRef: "fake-ref",
      document: eventoIssuer.documentKey, municipalityCode: "3550308",
    },
    target: { externalId: EVENTO_ACCESS_KEY },
    stableKey: "cancelamento-sintetico", reason,
  }).then((result) => { outcome = result; }, (error) => { outcome = error.code; });
  await signing;
  t.mock.timers.tick(10_000);
  await setImmediate();
  const beforeSignature = outcome;
  finishSigning(signedCancelRequestXml({ reason }));
  await cancellation;
  await setImmediate();
  assert.equal(beforeSignature, "nfse_dispatch_closed");
  assert.equal(requests, 0);
});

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
