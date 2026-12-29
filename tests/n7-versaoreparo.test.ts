import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { ReleaseService } from "../src/modules/release/release.service.js";
import { InMemoryReleaseRepository } from "../src/modules/release/release.repository.js";

const isReplaced = (error: any) => error.statusCode === 409 && error.reason === "release_replaced";

test("versão enviada sem dossiê ativo não monta outro", async () => {
  const tenantId = randomUUID(), processId = randomUUID();
  let writes = 0;
  const repo = { getActiveReleaseView: async () => undefined, hasActiveRenajud: async () => false, assertNoActiveAuctionLot: async () => {}, startForRepairDossier: async () => { writes++; } };
  const service = new ReleaseService(repo as never, { findProcessById: async () => ({ status: "ACTIVE_CUSTODY" }) } as never, {} as never, {} as never);
  (service as any).requireScope = async () => ({});
  (service as any).assertScopedToProcess = () => {};
  (service as any).assertNoActiveRenajud = async () => {};
  (service as any).resolveReleaseDateInformed = async () => undefined;
  (service as any).resolveRecipientFields = async () => ({});
  (service as any).registerNow = async () => {};
  (service as any).resolveRecipientContacts = async () => ({});
  await assert.rejects(service.startForRepair({ tenantId }, processId, { repair_deadline: new Date(Date.now() + 86400000).toISOString(), recipient_name: "Pessoa" }, `${randomUUID()}:1`), isReplaced);
  assert.equal(writes, 0);
  const mounted = await service.startForRepair({ tenantId }, processId, { repair_deadline: new Date(Date.now() + 86400000).toISOString(), recipient_name: "Pessoa" });
  assert.equal(mounted.transitioned, false);
  assert.equal(writes, 1);
});

test("dossiê encerrado entre leitura e saída devolve versão substituída", async () => {
  const tenantId = randomUUID(), processId = randomUUID(), releaseId = randomUUID();
  const repo = new InMemoryReleaseRepository({} as never, {} as never);
  (repo as any).releases.push({ id: releaseId, tenantId, processId, status: "REVOKED", kind: "FOR_REPAIR", contentVersion: 2, fieldVersions: { recipientName: { v: 2 } } });
  await assert.rejects(repo.exitForRepairAtomic({ tenantId, processId, releaseId, expectedFrom: "ACTIVE_CUSTODY", expectedVersion: `${releaseId}:1`, occurredAt: new Date() }), isReplaced);
});

test("versão de outro dossiê prevalece sobre aprovação, presente ou ausente", async () => {
  for (const approved of [false, true]) {
    const tenantId = randomUUID(), processId = randomUUID(), releaseId = randomUUID();
    const repo = new InMemoryReleaseRepository({} as never, {} as never);
    (repo as any).releases.push({ id: releaseId, tenantId, processId, status: "IN_PROGRESS", kind: "FOR_REPAIR", contentVersion: 1, fieldVersions: {}, repairDeadline: new Date(), recipientName: "Pessoa", ...(approved ? { authorityApprovedAt: new Date() } : {}) });
    await assert.rejects(repo.exitForRepairAtomic({ tenantId, processId, releaseId, expectedFrom: "ACTIVE_CUSTODY", expectedVersion: `${randomUUID()}:1`, occurredAt: new Date() }), isReplaced);
  }
});
