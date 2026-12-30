import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { seedActiveRemovalClassification } from "./helpers/fiscal-classification-fixture.js";

import { FiscalDocumentService } from "../src/modules/fiscal/fiscal-document.service.js";
import { InMemoryFiscalDocumentRepository, type FiscalDocumentLedger, type ReserveFiscalDocumentInput } from "../src/modules/fiscal/fiscal-document.repository.js";
import { ClosedNfseIssuer, type NfseIssuerPort } from "../src/modules/fiscal/nfse-issuer.port.js";
import { toFiscalDocumentReadDto } from "../src/modules/fiscal/fiscal.dto.js";

async function fixture(issuer: NfseIssuerPort, skipDispatch = false) {
  const tenantId = randomUUID();
  const actorId = randomUUID();
  const yardId = randomUUID();
  const originalIssuerId = randomUUID();
  const ledger: FiscalDocumentLedger = {
    loadProcess: async () => ({ status: "RELEASED", yardId, removalDocumentNumber: null }),
    loadCharge: async (_tenant, _process, chargeId) => ({ id: chargeId, kind: "REMOVAL", totalAmount: "150.00", currency: "BRL", description: null, refDate: null, settledAt: new Date() }),
    loadYard: async () => ({ id: yardId, cityIbgeCode: "3550308" }),
  };
  const repository = new InMemoryFiscalDocumentRepository(ledger);
  const actor = { tenantId, userId: actorId, roles: ["manager"], permissions: [] };
  const reserved = await repository.reserve({
    tenantId, processId: randomUUID(), chargeId: randomUUID(), actorId,
    clientActionId: randomUUID(), now: new Date(),
    recipient: { role: "OWNER", partyId: randomUUID() },
    classification: await seedActiveRemovalClassification(tenantId, actorId),
    taxRule: { id: randomUUID(), status: "ACTIVE", approvedBy: actorId, approvedAt: new Date(), regime: "1", ratePercent: "5", taxCode: "ISS" },
    issuerSetting: { id: originalIssuerId, issuerDocument: "12345678000190", dpsSeries: "00001", issuerMunicipalityCode: "3550308" },
  } as unknown as ReserveFiscalDocumentInput);
  if (!skipDispatch) {
    const leased = await repository.leaseNextPending(tenantId, new Date(), 30_000);
    assert.equal(leased?.id, reserved.document.id);
    assert.equal(await repository.markSent(tenantId, reserved.document.id, new Date(), 30_000, leased!.dispatchGeneration!), true);
    const processing = await repository.markProcessing(tenantId, reserved.document.id, "external-1", new Date(), leased!.dispatchGeneration!);
    assert.equal(processing?.status, "PROCESSING");
    const claimed = await repository.claimRefresh(tenantId, reserved.document.id, new Date(), 30_000);
    assert.ok(claimed);
    const confirmed = await repository.finishRefresh(tenantId, reserved.document.id, claimed.refreshGeneration!, {
      ...claimed, status: "CONFIRMED", number: "NF-1", confirmedAt: new Date(),
    }, { action: "refresh", actorId, fromStatus: "PROCESSING", toStatus: "CONFIRMED", occurredAt: new Date() });
    assert.equal(confirmed?.status, "CONFIRMED");
  }
  const service = new FiscalDocumentService(repository,
    { resolveDocumentIssuer: async (_tenant: string, settingId: string) => ({ issuerSettingId: settingId, document: "issuer-A", municipalityCode: "3550308", credentialSecretRef: "opaque-A" }) } as never,
    {} as never, { assertAccess: async () => {} }, issuer);
  return { actor, repository, documentId: reserved.document.id, service, originalIssuerId };
}

test("T-03 cancel NFS-e — motivo e intento duráveis antes da porta", async () => {
  let calls = 0;
  const issuer = {
    issue: async () => ({ kind: "unknown" }), lookup: async () => ({ found: false }),
    cancel: async (request: { issuer: { issuerSettingId: string }; reason: string; stableKey: string; onConnected?: () => void }) => {
      calls++;
      request.onConnected?.();
      assert.equal(request.reason, "Pedido do titular");
      assert.match(request.stableKey, /^nfse-cancel-/);
      assert.equal(request.issuer.issuerSettingId, originalIssuerId);
      const stored = await repository.findById(actor.tenantId, documentId);
      assert.equal(stored?.status, "CONFIRMED");
      assert.equal(stored?.cancelDispatchState, "SENT");
      assert.equal(stored?.cancelReason, "Pedido do titular");
      assert.ok(stored.cancelRequestedAt);
      return { kind: "accepted" };
    },
  } as NfseIssuerPort;
  const { actor, repository, documentId, service, originalIssuerId } = await fixture(issuer);
  const id = randomUUID();
  const cancel = (who: typeof actor, targetId: string, body: unknown) =>
    (service as unknown as { cancel: (who: typeof actor, id: string, body: unknown) => Promise<{ document: { status: string }; replayed: boolean }> }).cancel(who, targetId, body);
  const result = await cancel(actor, documentId, { client_action_id: id, reason: "Pedido do titular" });
  assert.equal(result.document.status, "CANCELLING");
  assert.equal(calls, 1);
  const replay = await cancel(actor, documentId, { client_action_id: id, reason: "Pedido do titular" });
  assert.equal(replay.replayed, true);
  assert.equal(calls, 1);
  await assert.rejects(cancel(actor, documentId, { client_action_id: id, reason: "Outro motivo de cancelamento" }),
    (error: unknown) => typeof error === "object" && error !== null && "statusCode" in error &&
      error.statusCode === 409 && "reason" in error && error.reason === "idempotency_conflict");
  assert.equal(calls, 1);
});

test("T-03 emissor fechado devolve 503 sem alterar documento", async () => {
  const { actor, repository, documentId, service } = await fixture(new ClosedNfseIssuer());
  const before = await repository.findById(actor.tenantId, documentId);
  await assert.rejects(
    (service as unknown as { cancel: (who: typeof actor, id: string, body: unknown) => Promise<unknown> }).cancel(actor, documentId, {
      client_action_id: randomUUID(), reason: "Pedido do titular",
    }),
    (error: unknown) => typeof error === "object" && error !== null && "statusCode" in error && error.statusCode === 503,
  );
  assert.deepEqual(await repository.findById(actor.tenantId, documentId), before);
});

test("T-16 cancelamento exige despacho externo real e admite nota externa", async () => {
  let calls = 0;
  const issuer = {
    issue: async () => ({ kind: "unknown" }), lookup: async () => ({ found: false }),
    cancel: async ({ onConnected }) => { calls++; onConnected?.(); return { kind: "accepted" }; },
  } as NfseIssuerPort;
  const pending = await fixture(issuer, true);
  await assert.rejects(pending.service.cancel(pending.actor, pending.documentId, {
    client_action_id: randomUUID(), reason: "Pedido válido do titular",
  }), (error: unknown) => typeof error === "object" && error !== null && "statusCode" in error &&
    error.statusCode === 422 && "reason" in error && error.reason === "fiscal_document_not_external");
  assert.equal(calls, 0);
  assert.equal((await pending.repository.findById(pending.actor.tenantId, pending.documentId))?.dispatchState, "PENDING");
  const external = await fixture(issuer);
  const result = await external.service.cancel(external.actor, external.documentId, {
    client_action_id: randomUUID(), reason: "Pedido válido do titular",
  });
  assert.equal(result.document.status, "CANCELLING");
  assert.equal(calls, 1);
});

test("T-20 cancelReason autorizado no DTO de leitura (nunca só no storage)", async () => {
  const issuer = {
    issue: async () => ({ kind: "unknown" }), lookup: async () => ({ found: false }),
    cancel: async ({ onConnected }) => { onConnected?.(); return { kind: "accepted" }; },
  } as NfseIssuerPort;
  const { actor, repository, documentId, service } = await fixture(issuer);
  const cancel = (who: typeof actor, id: string, body: unknown) =>
    (service as unknown as { cancel: (who: typeof actor, id: string, body: unknown) => Promise<{ document: { status: string } }> }).cancel(who, id, body);
  await cancel(actor, documentId, { client_action_id: randomUUID(), reason: "Motivo estável válido" });

  const stored = await repository.findById(actor.tenantId, documentId);
  assert.equal(stored?.cancelReason, "Motivo estável válido");
  const dto = toFiscalDocumentReadDto(stored!);
  assert.equal(dto.cancelReason, "Motivo estável válido", "a leitura autorizada devolve o motivo do cancelamento");
  assert.equal(dto.status, "CANCELLING");
});
