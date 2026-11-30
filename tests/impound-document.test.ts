import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";

process.env.CORE_SAAS_PERSISTENCE = "memory";
process.env.LOG_LEVEL = "silent";

import {
  createMemoryImpoundDocumentService,
  getMemoryImpoundDocumentRepositoryForTests,
  resetImpoundDocumentRuntimeForTests,
} from "../src/modules/impound/impound.document.service.js";
import { ImpoundDocumentError } from "../src/modules/impound/impound.document.types.js";
import type { ImpoundActorContext } from "../src/modules/impound/impound.types.js";

function actor(overrides: Partial<ImpoundActorContext> = {}): ImpoundActorContext {
  return {
    tenantId: overrides.tenantId ?? randomUUID(),
    userId: overrides.userId ?? randomUUID(),
    roles: overrides.roles ?? ["manager"],
    permissions: overrides.permissions ?? ["impound:read", "release:process"],
  };
}

function setup() {
  resetImpoundDocumentRuntimeForTests();
  return { service: createMemoryImpoundDocumentService(), repository: getMemoryImpoundDocumentRepositoryForTests() };
}

function receiptPayload(recipient: string, value: string) {
  return { recipientName: recipient, settledTotal: value, releasedAt: "2026-11-29T10:00:00.000Z" };
}

// ── documentos versionados: fluxo feliz ─────────────────────────────────────────────────────────────

test("documento: cria v1, lista, lê e reimprime o retrato congelado", async () => {
  const { service, repository } = setup();
  const tenant = actor();
  const processId = randomUUID();
  repository.registerProcessForTests(tenant.tenantId, processId);

  const created = await service.createDocument(tenant, processId, {
    documentType: "RELEASE_RECEIPT",
    title: "Termo de liberação",
    payload: receiptPayload("MARIA", "120.50"),
  });
  assert.equal(created.version, 1);
  assert.equal(created.reason, undefined);
  assert.deepEqual(created.payload, receiptPayload("MARIA", "120.50"));

  const listed = await service.listDocuments(tenant, processId);
  assert.equal(listed.length, 1);
  assert.equal(listed[0].id, created.id);

  const got = await service.getDocument(tenant, processId, created.documentId);
  assert.equal(got.id, created.id);
  assert.equal(got.issuedBy, tenant.userId);
});

test("documento: nova versão registra motivo e preserva a versão anterior (reimpressão do momento)", async () => {
  const { service, repository } = setup();
  const tenant = actor();
  const processId = randomUUID();
  repository.registerProcessForTests(tenant.tenantId, processId);

  const v1 = await service.createDocument(tenant, processId, {
    documentType: "RELEASE_RECEIPT",
    title: "Termo de liberação",
    payload: receiptPayload("MARIA", "120.50"),
  });

  const v2 = await service.createDocumentVersion(tenant, processId, v1.documentId, {
    reason: "Correção do nome de quem retirou",
    payload: receiptPayload("MARIA SOUZA", "120.50"),
  });
  assert.equal(v2.version, 2);
  assert.equal(v2.documentId, v1.documentId);
  assert.equal(v2.reason, "Correção do nome de quem retirou");

  const versions = await service.listDocumentVersions(tenant, processId, v1.documentId);
  assert.deepEqual(versions.map((v) => v.version), [2, 1]);
  // Reimprimir a v1 traz exatamente o dado do momento da emissão — a v2 não reescreve a v1.
  assert.deepEqual(versions.find((v) => v.version === 1)?.payload, receiptPayload("MARIA", "120.50"));
  assert.deepEqual(versions.find((v) => v.version === 2)?.payload, receiptPayload("MARIA SOUZA", "120.50"));
});

test("documento: nova versão SEM motivo é recusada (400)", async () => {
  const { service, repository } = setup();
  const tenant = actor();
  const processId = randomUUID();
  repository.registerProcessForTests(tenant.tenantId, processId);

  const v1 = await service.createDocument(tenant, processId, {
    documentType: "RELEASE_RECEIPT",
    title: "Termo de liberação",
    payload: receiptPayload("MARIA", "120.50"),
  });

  await assert.rejects(
    service.createDocumentVersion(tenant, processId, v1.documentId, { reason: "", payload: receiptPayload("MARIA", "120.50") }),
    (error: unknown) => (error as { statusCode?: number }).statusCode === 400,
  );
});

test("documento: versões incrementam sem reescrever (1→2→3)", async () => {
  const { service, repository } = setup();
  const tenant = actor();
  const processId = randomUUID();
  repository.registerProcessForTests(tenant.tenantId, processId);

  const v1 = await service.createDocument(tenant, processId, {
    documentType: "PAYMENT_RECEIPT",
    title: "Recibo de pagamento",
    payload: { settledTotal: "100.00" },
  });
  const v2 = await service.createDocumentVersion(tenant, processId, v1.documentId, { reason: "Ajuste de valor", payload: { settledTotal: "120.00" } });
  const v3 = await service.createDocumentVersion(tenant, processId, v1.documentId, { reason: "Ajuste de data", payload: { settledTotal: "120.00", paidAt: "2026-11-30T00:00:00.000Z" } });

  assert.deepEqual((await service.listDocumentVersions(tenant, processId, v1.documentId)).map((v) => v.version), [3, 2, 1]);
  assert.equal(v2.version, 2);
  assert.equal(v3.version, 3);
});

test("documento: cross-tenant não vaza (404)", async () => {
  const { service, repository } = setup();
  const tenantA = actor();
  const tenantB = actor();
  const processId = randomUUID();
  repository.registerProcessForTests(tenantA.tenantId, processId);

  const created = await service.createDocument(tenantA, processId, {
    documentType: "RELEASE_RECEIPT",
    title: "Termo de liberação",
    payload: receiptPayload("MARIA", "120.50"),
  });

  await assert.rejects(
    service.listDocuments(tenantB, processId),
    (error: unknown) => error instanceof ImpoundDocumentError && error.statusCode === 404,
  );
  await assert.rejects(
    service.getDocument(tenantB, processId, created.documentId),
    (error: unknown) => error instanceof ImpoundDocumentError && error.statusCode === 404,
  );
});

test("documento: payload com chave proibida é recusado (allowlist)", async () => {
  const { service, repository } = setup();
  const tenant = actor();
  const processId = randomUUID();
  repository.registerProcessForTests(tenant.tenantId, processId);

  await assert.rejects(
    service.createDocument(tenant, processId, {
      documentType: "RELEASE_RECEIPT",
      title: "Termo de liberação",
      payload: { recipientName: "MARIA", token: "secret" },
    }),
    (error: unknown) => error instanceof ImpoundDocumentError && error.statusCode === 400 && error.reason === "forbidden_payload_key",
  );

  await assert.rejects(
    service.createDocument(tenant, processId, {
      documentType: "RELEASE_RECEIPT",
      title: "Termo de liberação",
      payload: { recipientName: "MARIA", nested: { storage_key: "x" } },
    }),
    (error: unknown) => error instanceof ImpoundDocumentError && error.statusCode === 400 && error.reason === "forbidden_payload_key",
  );
});

// ── Etiqueta QR assinada e opaca ─────────────────────────────────────────────────────────────────────

test("QR: emitir e resolver devolvem o processId do ator; código é opaco e assinado", async () => {
  const { service, repository } = setup();
  const tenant = actor();
  const processId = randomUUID();
  repository.registerProcessForTests(tenant.tenantId, processId);

  const code = await service.issueQrCode(tenant, processId);
  assert.match(code, /^v1\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/);
  // Opacidade: o código não carrega o processId cru, nem o tenant, nem chave proibida.
  assert.ok(!code.includes(processId), "o código não expõe o processId cru");
  assert.ok(!code.includes(tenant.tenantId), "o código não expõe o tenant");
  assert.ok(!code.includes("token"), "o código não carrega token");

  const resolved = await service.resolveQrCode(tenant, code);
  assert.equal(resolved, processId);
});

test("QR: código adulterado é recusado (404) — assinatura", async () => {
  const { service, repository } = setup();
  const tenant = actor();
  const processId = randomUUID();
  repository.registerProcessForTests(tenant.tenantId, processId);

  const code = await service.issueQrCode(tenant, processId);
  const [version, payload, signature] = code.split(".");
  // Muda o PRIMEIRO caractere da assinatura: os 6 bits altos do primeiro byte mudam (o último caractere
  // base64url só alteraria bits de padding e decodificaria para os MESMOS 32 bytes).
  const flipped = (signature[0] === "A" ? "B" : "A") + signature.slice(1);

  await assert.rejects(
    service.resolveQrCode(tenant, `${version}.${payload}.${flipped}`),
    (error: unknown) => error instanceof ImpoundDocumentError && error.statusCode === 404 && error.reason === "qr_invalid",
  );
});

test("QR: processo de outra organização vira 404 (nunca vaza existência)", async () => {
  const { service, repository } = setup();
  const tenantA = actor();
  const tenantB = actor();
  const processId = randomUUID();
  repository.registerProcessForTests(tenantA.tenantId, processId);

  const code = await service.issueQrCode(tenantA, processId);
  await assert.rejects(
    service.resolveQrCode(tenantB, code),
    (error: unknown) => error instanceof ImpoundDocumentError && error.statusCode === 404 && error.reason === "qr_process_not_found",
  );
});
