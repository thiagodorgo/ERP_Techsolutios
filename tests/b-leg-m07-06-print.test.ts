import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import test from "node:test";

import express from "express";

import { InMemoryFiscalDocumentRepository, type FiscalDocumentLedger } from "../src/modules/fiscal/fiscal-document.repository.js";
import { FiscalDocumentService } from "../src/modules/fiscal/fiscal-document.service.js";
import { createFiscalRouter } from "../src/modules/fiscal/fiscal.routes.js";
import type { FiscalDocument } from "../src/modules/fiscal/fiscal-document.types.js";
import { NfseDispatchClosedError, type NfseIssuerPort, type NfsePdfRequest } from "../src/modules/fiscal/nfse-issuer.port.js";
import type { FiscalService, FiscalYardAuthorizer } from "../src/modules/fiscal/fiscal.service.js";
import { FiscalError } from "../src/modules/fiscal/fiscal.types.js";
import type { ProcessPartyRoleRepository } from "../src/modules/parties/process-party.repository.js";

const PDF = new Uint8Array([37, 80, 68, 70, 45, 49, 46, 55, 10, 37, 37, 69, 79, 70]);
const tenant = "00000000-0000-4000-8000-00000000000a";
const otherTenant = randomUUID();
const yardA = randomUUID();
const yardB = randomUUID();
const processA = randomUUID();
const processB = randomUUID();
const chargeA = randomUUID();
const chargeB = randomUUID();

class Ledger implements FiscalDocumentLedger {
  readonly yards = new Map<string, string | null>([[`${tenant}:${processA}`, yardA], [`${tenant}:${processB}`, yardB]]);
  async loadProcess(tenantId: string, processId: string) {
    const key = `${tenantId}:${processId}`;
    if (!this.yards.has(key)) return undefined;
    return { status: "RELEASED", yardId: this.yards.get(key) ?? null, removalDocumentNumber: "RM-1" };
  }
  async loadCharge() { return undefined; }
  async loadYard() { return undefined; }
}

class CountingRepository extends InMemoryFiscalDocumentRepository {
  listCount = 0;
  override async listByProcessIds(tenantId: string, processIds: readonly string[]) {
    this.listCount++;
    return super.listByProcessIds(tenantId, processIds);
  }
}

function document(overrides: Partial<FiscalDocument> = {}): FiscalDocument {
  const now = new Date("2026-12-01T12:00:00.000Z");
  return {
    id: randomUUID(), tenantId: tenant, processId: processA, chargeId: chargeA, yardId: yardA,
    documentType: "NFSE", status: "CONFIRMED", totalAmount: "100.00", currency: "BRL",
    recipientRole: "OWNER", recipientSnapshot: {
      role: "OWNER", partyId: randomUUID(), displayName: "Pessoa sintética", documentType: "CPF",
      documentKey: "39053344705", street: "Rua sintética", number: "1", neighborhood: "Centro",
      city: "São Paulo", state: "SP", postalCode: "01310000", ibgeCode: "3550308",
    },
    classificationId: randomUUID(), taxRuleId: randomUUID(), issuerSettingId: randomUUID(),
    serviceSnapshot: { serviceCode: "06.04", description: "Serviço", amountCents: "10000", issCents: "500",
      ratePercent: "5", regime: "1", taxCode: "ISS", provisionMunicipalityCode: "3550308",
      issuerMunicipalityCode: "3550308", businessDate: "2026-12-01", competence: "2026-12" },
    actorId: randomUUID(), clientActionId: randomUUID(), payloadDigest: "synthetic", dispatchState: "DONE",
    externalId: "external-synthetic", issuedAt: now, createdAt: now, updatedAt: now,
    ...overrides,
  };
}

function fixture(options: { deny?: readonly string[]; issuer?: NfseIssuerPort } = {}) {
  const ledger = new Ledger();
  const repository = new CountingRepository(ledger);
  const calls: NfsePdfRequest[] = [];
  const authCalls: string[] = [];
  const issuer: NfseIssuerPort = options.issuer ?? {
    async issue() { return { kind: "accepted", externalId: "synthetic" }; },
    async lookup() { return { found: false }; },
    async fetchPdf(request) { calls.push(request); return { bytes: PDF }; },
  };
  const yardAuthorizer: FiscalYardAuthorizer = {
    async assertAccess(_actor, yardId) {
      authCalls.push(yardId);
      if (options.deny?.includes(yardId)) throw new FiscalError(403, "FORBIDDEN", "yard_scope_forbidden", "Yard denied.");
    },
  };
  const service = new FiscalDocumentService(repository, {} as FiscalService, {} as ProcessPartyRoleRepository, yardAuthorizer, issuer);
  const actor = { tenantId: tenant, userId: randomUUID(), roles: ["finance"], permissions: ["fiscal_documents:read"] };
  return { ledger, repository, service, actor, calls, authCalls };
}

async function withHttp(service: FiscalDocumentService, run: (base: string) => Promise<void>, permissions = ["fiscal_documents:read"], tenantId = tenant) {
  const app = express();
  const userId = randomUUID();
  app.use((request, _response, next) => {
    request.actor = { tenantId, userId, email: `m0706-${userId}@example.invalid`, authType: "jwt", roles: ["finance"], permissions };
    next();
  });
  app.use("/api/v1", createFiscalRouter(undefined, async () => service, async () => ({ roles: ["finance"], permissions, source: "persistent_rbac" })));
  const server: Server = app.listen(0);
  await new Promise<void>((resolve) => server.once("listening", resolve));
  try { await run(`http://127.0.0.1:${(server.address() as AddressInfo).port}/api/v1`); }
  finally { await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve())); }
}

const pdfPath = (processId = processA, chargeId = chargeA) => `/impound-processes/${processId}/charges/${chargeId}/nfse/pdf`;
const listPath = (processId = processA) => `/impound-processes/${processId}/fiscal-documents`;
const actor = (tenantId = tenant) => ({ tenantId, userId: randomUUID(), roles: ["finance"], permissions: ["fiscal_documents:read"] });

test("T-01 serve PDF confirmado com headers endurecidos", async () => {
  const c = fixture();
  const doc = document();
  c.repository.seedDocumentForTests(doc);
  await withHttp(c.service, async (base) => {
    const response = await fetch(base + pdfPath());
    assert.equal(response.status, 200);
    assert.deepEqual(new Uint8Array(await response.arrayBuffer()), PDF);
    assert.match(response.headers.get("content-type") ?? "", /application\/pdf/);
    assert.match(response.headers.get("content-disposition") ?? "", /attachment; filename="nfse-/);
    assert.equal(response.headers.get("cache-control"), "private, no-store");
    assert.equal(response.headers.get("x-content-type-options"), "nosniff");
    assert.ok(response.headers.get("content-security-policy"));
  });
  assert.deepEqual(c.calls, [{ tenantId: tenant, externalId: doc.externalId, issuerSettingId: doc.issuerSettingId, yardId: doc.yardId }]);
});

test("T-01b serve PDF de CANCELLED do emissor original", async () => {
  const c = fixture();
  const doc = document({ status: "CANCELLED", yardId: yardA, issuerSettingId: randomUUID() });
  c.repository.seedDocumentForTests(doc);
  const result = await c.service.fetchPdf(c.actor, { processId: processA, chargeId: chargeA });
  assert.deepEqual(new Uint8Array(result.file.body as Buffer), PDF);
  assert.deepEqual(c.calls, [{ tenantId: tenant, externalId: doc.externalId, issuerSettingId: doc.issuerSettingId, yardId: yardA }]);
});

test("T-02 recusa estados não imprimíveis e referência ausente", async () => {
  for (const status of ["DRAFT", "PROCESSING", "UNKNOWN", "REJECTED"] as const) {
    const c = fixture();
    c.repository.seedDocumentForTests(document({ status }));
    await assert.rejects(c.service.fetchPdf(c.actor, { processId: processA, chargeId: chargeA }), { reason: "document_not_printable", statusCode: 409 });
    assert.equal(c.calls.length, 0);
    assert.equal((await c.service.listForProcess(c.actor, processA))[0]?.canOpen, false);
  }
  for (const status of ["CONFIRMED", "CANCELLED"] as const) {
    const c = fixture();
    c.repository.seedDocumentForTests(document({ status, externalId: "" }));
    await assert.rejects(c.service.fetchPdf(c.actor, { processId: processA, chargeId: chargeA }), { reason: "document_not_available", statusCode: 409 });
    assert.equal(c.calls.length, 0);
  }
});

test("T-03 processo alheio desconhecido e id malformado têm o mesmo 404", async () => {
  const c = fixture();
  c.repository.seedDocumentForTests(document());
  const unknown = randomUUID();
  for (const processId of [unknown, "not-a-uuid"]) {
    await assert.rejects(c.service.fetchPdf(actor(otherTenant), { processId, chargeId: chargeA }), { reason: "process_not_found", statusCode: 404 });
  }
  await assert.rejects(c.service.fetchPdf(actor(otherTenant), { processId: processA, chargeId: chargeA }), { reason: "process_not_found", statusCode: 404 });
  assert.equal(c.calls.length, 0);
  assert.ok(await c.service.fetchPdf(c.actor, { processId: processA, chargeId: chargeA }));
  await withHttp(c.service, async (base) => {
    const read = async (processId: string) => {
      const response = await fetch(base + pdfPath(processId));
      return { status: response.status, body: await response.json() };
    };
    const expected = await read(unknown);
    assert.equal(expected.status, 404);
    assert.equal((expected.body as { error: { reason: string } }).error.reason, "process_not_found");
    assert.deepEqual(await read(processA), expected);
    assert.deepEqual(await read("not-a-uuid"), expected);
  }, ["fiscal_documents:read"], otherTenant);
});

test("T-04b fora do pátio e pátio nulo respondem como processo desconhecido", async () => {
  const c = fixture({ deny: [yardB] });
  c.repository.seedDocumentForTests(document({ processId: processB, chargeId: chargeB, yardId: yardB }));
  const unknown = randomUUID();
  await withHttp(c.service, async (base) => {
    const read = async (path: string) => { const r = await fetch(base + path); return { status: r.status, body: await r.json() }; };
    const expected = await read(pdfPath(unknown, chargeB));
    const denied = await read(pdfPath(processB, chargeB));
    assert.deepEqual(denied, expected);
    assert.deepEqual(await read(listPath(processB)), { ...expected });
    c.ledger.yards.set(`${tenant}:${processB}`, null);
    assert.deepEqual(await read(pdfPath(processB, chargeB)), expected);
    assert.deepEqual(await read(listPath(processB)), expected);
  });
  await withHttp(c.service, async (base) => {
    const read = async (path: string) => { const r = await fetch(base + path); return { status: r.status, body: await r.json() }; };
    const unknown = await read(pdfPath(randomUUID(), chargeB));
    assert.deepEqual(await read(pdfPath(processB, chargeB)), unknown);
    assert.deepEqual(await read(listPath(processB)), unknown);
  }, ["fiscal_documents:read"], otherTenant);
  assert.equal(c.calls.length, 0);
});

test("T-05 mapeia o emissor fechado e a falha da porta", async () => {
  for (const [error, reason] of [[new NfseDispatchClosedError(), "issuer_closed"], [new Error("network"), "issuer_unavailable"]] as const) {
    const c = fixture({ issuer: { async issue() { throw error; }, async lookup() { throw error; }, async fetchPdf() { throw error; } } });
    c.repository.seedDocumentForTests(document());
    await assert.rejects(c.service.fetchPdf(c.actor, { processId: processA, chargeId: chargeA }), { statusCode: 503, reason });
  }
});

test("T-05b valida o PDF e o limite antes de auditar", async () => {
  const values = [new Uint8Array(), new Uint8Array([1, 2, 3]), new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]), new Uint8Array(10_485_761)];
  for (const bytes of values) {
    const c = fixture({ issuer: { async issue() { throw new Error(); }, async lookup() { throw new Error(); }, async fetchPdf() { return { bytes }; } } });
    c.repository.seedDocumentForTests(document());
    await assert.rejects(c.service.fetchPdf(c.actor, { processId: processA, chargeId: chargeA }), { statusCode: 503, reason: "issuer_unavailable" });
  }
  const boundary = new Uint8Array(10_485_760);
  boundary.set(PDF);
  const c = fixture({ issuer: { async issue() { throw new Error(); }, async lookup() { throw new Error(); }, async fetchPdf() { return { bytes: boundary }; } } });
  c.repository.seedDocumentForTests(document());
  assert.equal((await c.service.fetchPdf(c.actor, { processId: processA, chargeId: chargeA })).file.sizeBytes, boundary.length);
});

test("T-04 exige leitura fiscal e escopo do pátio atual", async () => {
  const c = fixture({ deny: [yardB] });
  c.repository.seedDocumentForTests(document());
  c.repository.seedDocumentForTests(document({ processId: processB, chargeId: chargeB, yardId: yardB }));
  await withHttp(c.service, async (base) => {
    for (const path of [pdfPath(), listPath(), `/fiscal/process-summaries?processIds=${processA}`]) {
      const response = await fetch(base + path);
      assert.equal(response.status, 403);
      assert.equal((await response.json() as { error: { reason: string } }).error.reason, "permission_required");
    }
  }, []);
  await withHttp(c.service, async (base) => {
    assert.equal((await fetch(base + pdfPath())).status, 200);
    const denied = await fetch(base + pdfPath(processB, chargeB));
    assert.equal(denied.status, 404);
    assert.equal((await denied.json() as { error: { reason: string } }).error.reason, "process_not_found");
  });
});

test("T-06 preserva as allowlists de lista resumo e auditoria", async () => {
  const c = fixture();
  const doc = document({ issuedAt: null });
  c.repository.seedDocumentForTests(doc);
  await withHttp(c.service, async (base) => {
    const list = await (await fetch(base + listPath())).json() as { data: Array<Record<string, unknown>> };
    assert.deepEqual(list.data, [{ id: doc.id, chargeId: chargeA, documentType: "NFSE", status: "CONFIRMED", canOpen: true, issuedAt: null }]);
    assert.deepEqual(Object.keys(list.data[0]!).sort(), ["id", "chargeId", "documentType", "status", "canOpen", "issuedAt"].sort());
    const summary = await (await fetch(base + `/fiscal/process-summaries?processIds=${processA}`)).json() as { data: Array<Record<string, unknown>> };
    assert.deepEqual(summary.data, [{ processId: processA, documentTypes: ["NFSE"], canOpen: true }]);
    assert.deepEqual(Object.keys(summary.data[0]!).sort(), ["processId", "documentTypes", "canOpen"].sort());
  });
});

test("T-07 lista e resume uma página de cem processos", async () => {
  const c = fixture();
  c.repository.seedDocumentForTests(document());
  const one = await c.service.summarizeForProcesses(c.actor, [processA]);
  assert.deepEqual(one, [{ processId: processA, documentTypes: ["NFSE"], canOpen: true }]);
  const hundred = Array.from({ length: 100 }, (_, index) => index === 0 ? processA : randomUUID());
  const beforeHundred = c.repository.listCount;
  assert.deepEqual(await c.service.summarizeForProcesses(c.actor, hundred), one);
  assert.equal(c.repository.listCount - beforeHundred, 1, "um lote faz uma consulta de documentos");
  const beforeInvalid = c.repository.listCount;
  for (const ids of [[], ["not-a-uuid"], [...hundred, processA]]) {
    await assert.rejects(c.service.summarizeForProcesses(c.actor, ids), { statusCode: 400, reason: "process_ids_invalid" });
  }
  assert.equal(c.repository.listCount, beforeInvalid, "lote inválido não consulta documentos");
  const beforeDuplicate = c.repository.listCount;
  assert.deepEqual(await c.service.summarizeForProcesses(c.actor, [processA, processA]), one);
  assert.equal(c.repository.listCount - beforeDuplicate, 1);
  assert.deepEqual(await c.service.listForProcess(c.actor, randomUUID()).catch((error: unknown) => ({ reason: (error as { reason: string }).reason })), { reason: "process_not_found" });
  c.ledger.yards.set(`${tenant}:${processB}`, yardB);
  assert.deepEqual(await c.service.listForProcess(c.actor, processB), []);
});

test("T-07b transferência muda a visibilidade da lista e do resumo", async () => {
  const doc = document({ yardId: yardA });
  const allowedB = fixture({ deny: [yardA] });
  allowedB.repository.seedDocumentForTests(doc);
  allowedB.ledger.yards.set(`${tenant}:${processA}`, yardB);
  assert.deepEqual(await allowedB.service.summarizeForProcesses(allowedB.actor, [processA]), [{ processId: processA, documentTypes: ["NFSE"], canOpen: true }]);
  assert.equal((await allowedB.service.listForProcess(allowedB.actor, processA)).length, 1);
  assert.equal((await allowedB.service.fetchPdf(allowedB.actor, { processId: processA, chargeId: chargeA })).document.id, doc.id);
  assert.deepEqual(allowedB.calls, [{ tenantId: tenant, externalId: doc.externalId, issuerSettingId: doc.issuerSettingId, yardId: yardA }]);

  const deniedB = fixture({ deny: [yardB] });
  deniedB.repository.seedDocumentForTests(doc);
  deniedB.ledger.yards.set(`${tenant}:${processA}`, yardB);
  assert.deepEqual(await deniedB.service.summarizeForProcesses(deniedB.actor, [processA]), []);
  await assert.rejects(deniedB.service.listForProcess(deniedB.actor, processA), { statusCode: 404, reason: "process_not_found" });
  await assert.rejects(deniedB.service.fetchPdf(deniedB.actor, { processId: processA, chargeId: chargeA }), { statusCode: 404, reason: "process_not_found" });
  deniedB.ledger.yards.set(`${tenant}:${processA}`, null);
  assert.deepEqual(await deniedB.service.summarizeForProcesses(deniedB.actor, [processA]), []);
});
