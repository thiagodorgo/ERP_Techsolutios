import assert from "node:assert/strict";
import test from "node:test";

import { resolveStalledNfseCancel } from "../src/modules/fiscal/fiscal-cancel.jobs.js";
import { InMemoryFiscalDocumentActionRepository } from "../src/modules/fiscal/fiscal-document-action.repository.js";
import { InMemoryFiscalDocumentRepository } from "../src/modules/fiscal/fiscal-document.repository.js";
import type { FiscalService } from "../src/modules/fiscal/fiscal.service.js";
import {
  NATIONAL_NFSE_CANCEL_CYCLE_LIMIT,
  NATIONAL_NFSE_CANCEL_INTERVAL_MS,
  NATIONAL_NFSE_CANCEL_JOB_NAME,
  createNationalNfseCancelJobHandler,
  runNationalNfseCancelCycle,
} from "../src/modules/fiscal/national-nfse-cancel.job.js";

test("T-NAC-CANCEL-OFF [CA-05] canal fechado não enumera, reconcilia ou enfileira", async () => {
  const calls: string[] = [];
  const run = createNationalNfseCancelJobHandler({
    channelEnabled: async () => false,
    listActiveOrganizations: async () => {
      calls.push("enumeração");
      return ["org-a"];
    },
    reconcileNextNationalCancel: async () => {
      calls.push("reconciliação");
      return { outcome: "idle" };
    },
    scheduleNextCycle: () => { calls.push("fila"); },
  });

  const summary = await run();
  assert.deepEqual(calls, [], "chamadas inesperadas com o canal OFF");
  assert.equal(summary.enabled, false);
  assert.equal(summary.scheduled, false);
});

test("T-NAC-CANCEL-LIMIT [CA-05] lote global para após o limite e avança ao receber idle", async () => {
  const calls: string[] = [];
  const delays: number[] = [];
  const summary = await runNationalNfseCancelCycle({
    channelEnabled: () => true,
    listActiveOrganizations: async () => ["org-a", "org-b", "org-c"],
    reconcileNextNationalCancel: async (tenantId) => {
      calls.push(tenantId);
      if (calls.length === 1) return { outcome: "pending" };
      if (tenantId === "org-a") return { outcome: "idle" };
      return { outcome: "resolved" };
    },
    scheduleNextCycle: ({ delayMs }) => { delays.push(delayMs); },
  }, { cycleLimit: 3 });

  assert.deepEqual(calls, ["org-a", "org-a", "org-b", "org-b"]);
  assert.equal(summary.organizations, 3);
  assert.equal(summary.processed, 3);
  assert.equal(summary.pending, 1);
  assert.equal(summary.budgetExhausted, true);
  assert.equal(summary.scheduled, true);
  assert.deepEqual(delays, [NATIONAL_NFSE_CANCEL_INTERVAL_MS]);
  assert.equal(NATIONAL_NFSE_CANCEL_JOB_NAME, "fiscal.nfse-cancel");
});

test("T-NAC-CANCEL-DEFAULT-LIMIT [CA-05] fila nunca vazia respeita o limite padrão", async () => {
  let calls = 0;
  const summary = await runNationalNfseCancelCycle({
    channelEnabled: () => true,
    listActiveOrganizations: async () => ["org-a"],
    reconcileNextNationalCancel: async () => {
      calls += 1;
      return { outcome: "superseded" };
    },
    scheduleNextCycle: () => {},
  });

  assert.equal(calls, NATIONAL_NFSE_CANCEL_CYCLE_LIMIT);
  assert.equal(summary.processed, NATIONAL_NFSE_CANCEL_CYCLE_LIMIT);
  assert.equal(summary.budgetExhausted, true);
});

test("T-NAC-CANCEL-FAIL [CA-05] falha de uma organização permite o próximo tenant e reprograma o tick", async () => {
  const calls: string[] = [];
  const summary = await runNationalNfseCancelCycle({
    channelEnabled: () => true,
    listActiveOrganizations: async () => ["org-a", "org-b"],
    reconcileNextNationalCancel: async (tenantId) => {
      calls.push(tenantId);
      if (tenantId === "org-a") throw new Error("reconcile_failed");
      return { outcome: "idle" };
    },
    scheduleNextCycle: () => { calls.push("fila"); },
  });

  assert.deepEqual(calls, ["org-a", "org-b", "fila"]);
  assert.equal(summary.failedOrganizations, 1);
  assert.equal(summary.processed, 0);
  assert.equal(summary.scheduled, true);
});

test("T-NAC-CANCEL-ENUM-FAIL [CA-05] falha na enumeração preserva o erro e reprograma o tick", async () => {
  const failure = new Error("enumeration_failed");
  const delays: number[] = [];
  const run = createNationalNfseCancelJobHandler({
    channelEnabled: () => true,
    listActiveOrganizations: async () => { throw failure; },
    reconcileNextNationalCancel: async () => ({ outcome: "idle" }),
    scheduleNextCycle: ({ delayMs }) => { delays.push(delayMs); },
  }, { intervalMs: 500 });

  await assert.rejects(run, (error) => error === failure);
  assert.deepEqual(delays, [500]);
});

test("T-NAC-CANCEL-CHANNEL-CLOSED [CA-05] canal que fecha durante o tick não reprograma", async () => {
  let enabled = true;
  const delays: number[] = [];
  const summary = await runNationalNfseCancelCycle({
    channelEnabled: () => enabled,
    listActiveOrganizations: async () => ["org-a"],
    reconcileNextNationalCancel: async () => {
      enabled = false;
      return { outcome: "idle" };
    },
    scheduleNextCycle: ({ delayMs }) => { delays.push(delayMs); },
  });

  assert.equal(summary.scheduled, false);
  assert.deepEqual(delays, []);
});

test("T-NAC-05 [CA-05/CA-03] seleciona NATIONAL antes do lease e mantém ação inconclusiva pendente", async () => {
  const originalTime = new Date("2026-12-28T12:00:00Z");
  const now = new Date("2026-12-28T12:01:00Z");
  const tenantId = "org-a";
  const documentId = "nfse-a";
  const request = {
    tenantId, documentId, actorId: "actor-a", clientActionId: "cancel-a",
    action: "cancel", reason: "Pedido do titular", now: originalTime, leaseMs: 30_000,
  } as const;

  const documents = new InMemoryFiscalDocumentRepository();
  const nationalDocument = {
    id: documentId, tenantId, processId: "process-a", chargeId: "charge-a", yardId: "yard-a",
    documentType: "NFSE", status: "CONFIRMED", providerCode: "NATIONAL", issuerSettingId: "issuer-a",
    number: "1", externalId: "nfse-external-a", totalAmount: "100.00", currency: "BRL",
    recipientRole: "OWNER",
    recipientSnapshot: {
      role: "OWNER", partyId: "party-a", displayName: "Tomador sintético", documentType: "CPF",
      documentKey: "39053344705", street: "Rua sintética", number: "1", neighborhood: "Centro",
      city: "São Paulo", state: "SP", postalCode: "01310000", ibgeCode: "3550308",
    },
    classificationId: "classification-a", taxRuleId: "tax-a",
    serviceSnapshot: {
      serviceCode: "06.04", description: "Serviço", amountCents: "10000", issCents: "500",
      ratePercent: "5", regime: "1", taxCode: "ISS", provisionMunicipalityCode: "3550308",
      issuerMunicipalityCode: "3550308", businessDate: "2026-12-28", competence: "2026-12",
    },
    actorId: "actor-a", clientActionId: "issue-a", payloadDigest: "synthetic", dispatchState: "DONE",
    createdAt: originalTime, updatedAt: originalTime,
  } as const;
  const legacyDocumentId = "nfse-legada";
  documents.seedDocumentForTests({
    ...nationalDocument, id: legacyDocumentId, providerCode: null, issuerSettingId: "issuer-legado",
  });
  documents.seedDocumentForTests(nationalDocument);
  const actions = new InMemoryFiscalDocumentActionRepository(documents);
  const legacy = await actions.reserveAction({
    ...request, documentId: legacyDocumentId, clientActionId: "cancel-legado", leaseMs: 15_000,
  });
  const reserved = await actions.reserveAction(request);
  const lookups: Array<{ issuerSettingId: string; stableKey: string }> = [];
  let posts = 0;
  const summary = await runNationalNfseCancelCycle({
    channelEnabled: () => true,
    listActiveOrganizations: async () => [tenantId],
    reconcileNextNationalCancel: (id) => resolveStalledNfseCancel(id, {
      actions,
      fiscal: {
        resolveDocumentIssuer: async (_tenantId, issuerSettingId) => ({
          issuerSettingId, document: "issuer-document", municipalityCode: "3550308", credentialSecretRef: "opaque",
        }),
      } as Pick<FiscalService, "resolveDocumentIssuer"> as FiscalService,
      issuer: {
        issue: async () => ({ kind: "unknown" }),
        lookup: async () => ({ found: false }),
        fetchPdf: async () => ({ bytes: new Uint8Array() }),
        cancelIdempotent: true,
        lookupCancel: async ({ issuerSettingId }, stableKey) => {
          lookups.push({ issuerSettingId, stableKey });
          return { found: false };
        },
        cancel: async () => {
          posts += 1;
          return { kind: "accepted" };
        },
      },
    }, { now, providerCode: "NATIONAL" }),
    scheduleNextCycle: () => {},
  });

  assert.deepEqual(await documents.findById(tenantId, legacyDocumentId), legacy.document);
  assert.deepEqual(lookups, [{ issuerSettingId: "issuer-a", stableKey: reserved.action.stableKey }]);
  assert.equal(posts, 0);
  assert.equal(summary.processed, 1);
  assert.equal(summary.pending, 1);
  const stored = await documents.findById(tenantId, documentId);
  assert.ok(stored);
  assert.equal(stored.status, "CANCELLING");
  assert.equal(stored.cancelDispatchState, "UNKNOWN");
  assert.equal(stored.cancelGeneration, reserved.action.generation + 1);
  assert.ok(stored.cancelLeaseUntil && stored.cancelLeaseUntil > now);
  assert.equal((await actions.reserveAction(request)).action.state, "PENDING");

  const generalClaim = await actions.claimNextStalledCancel(tenantId, now, 30_000);
  assert.equal(generalClaim?.document.id, legacyDocumentId);
  assert.equal(generalClaim?.action.generation, legacy.action.generation + 1);
});