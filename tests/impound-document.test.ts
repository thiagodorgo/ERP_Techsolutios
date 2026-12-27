import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";

process.env.CORE_SAAS_PERSISTENCE = "memory";
process.env.LOG_LEVEL = "silent";

import {
  ImpoundDocumentService,
  createMemoryImpoundDocumentService,
  getMemoryImpoundDocumentRepositoryForTests,
  resetImpoundDocumentRuntimeForTests,
} from "../src/modules/impound/impound.document.service.js";
import { InMemoryImpoundDocumentRepository } from "../src/modules/impound/impound.document.repository.js";
import {
  ImpoundDocumentError,
  assertSafeDocumentPayload,
  type AuctionDocumentSubject,
  type ReleaseDocumentSubject,
} from "../src/modules/impound/impound.document.types.js";
import { getMemoryUserAccessScopeStoreForTests } from "../src/modules/core-saas/services/user-access-scope.service.js";
import type { ImpoundActorContext } from "../src/modules/impound/impound.types.js";

async function actor(): Promise<ImpoundActorContext> {
  const user: ImpoundActorContext = {
    tenantId: randomUUID(),
    userId: randomUUID(),
    roles: ["manager"],
    permissions: ["impound:read", "release:process"],
  };
  await getMemoryUserAccessScopeStoreForTests().replace({
    tenantId: user.tenantId, userId: user.userId, actorUserId: user.userId,
    scopes: [{ scopeType: "ORGANIZATION", resourceId: null }],
  });
  return user;
}

function setup() {
  resetImpoundDocumentRuntimeForTests();
  return { service: createMemoryImpoundDocumentService(), repository: getMemoryImpoundDocumentRepositoryForTests() };
}

// Retratos autoritativos que o servidor deriva (V1): o payload do ato formal NUNCA vem do cliente.
const RELEASED_AT = "2026-11-29T10:00:00.000Z";

function completedRelease(overrides: Partial<ReleaseDocumentSubject> = {}): ReleaseDocumentSubject {
  return {
    recipientName: "MARIA SOUZA",
    releasedAt: new Date(RELEASED_AT),
    settledTotal: "120.50",
    ...overrides,
  };
}

function effectiveSale(overrides: Partial<AuctionDocumentSubject> = {}): AuctionDocumentSubject {
  return {
    winnerRef: "ARR-001",
    soldAmount: "1500.00",
    roundNumber: 1,
    saleNoteReference: "NOTA-LEILAO-1",
    ...overrides,
  };
}

// ── documentos versionados: fluxo feliz ─────────────────────────────────────────────────────────────

test("documento: cria v1, lista, lê e reimprime o retrato congelado", async () => {
  const { service, repository } = setup();
  const tenant = await actor();
  const processId = randomUUID();
  repository.registerProcessForTests(tenant.tenantId, processId);
  repository.registerCompletedReleaseForTests(tenant.tenantId, processId, completedRelease());

  const created = await service.createDocument(tenant, processId, {
    documentType: "RELEASE_RECEIPT",
    title: "Termo de liberação",
    payload: { recipientName: "VALOR INJETADO PELO CLIENTE", settledTotal: "0.01" },
  });
  assert.equal(created.version, 1);
  assert.equal(created.reason, undefined);
  // O payload é o retrato DERIVADO do servidor — o corpo do cliente é ignorado.
  assert.deepEqual(created.payload, { recipientName: "MARIA SOUZA", releasedAt: RELEASED_AT, settledTotal: "120.50" });

  const listed = await service.listDocuments(tenant, processId);
  assert.equal(listed.length, 1);
  assert.equal(listed[0].id, created.id);

  const got = await service.getDocument(tenant, processId, created.documentId);
  assert.equal(got.id, created.id);
  assert.equal(got.issuedBy, tenant.userId);
});

test("documento: nova versão registra motivo e preserva a versão anterior (reimpressão do momento)", async () => {
  const { service, repository } = setup();
  const tenant = await actor();
  const processId = randomUUID();
  repository.registerProcessForTests(tenant.tenantId, processId);
  repository.registerCompletedReleaseForTests(tenant.tenantId, processId, completedRelease());

  const v1 = await service.createDocument(tenant, processId, {
    documentType: "RELEASE_RECEIPT",
    title: "Termo de liberação",
  });

  const v2 = await service.createDocumentVersion(tenant, processId, v1.documentId, {
    reason: "Correção do nome de quem retirou",
    payload: { recipientName: "VALOR INJETADO", settledTotal: "0.01" },
  });
  assert.equal(v2.version, 2);
  assert.equal(v2.documentId, v1.documentId);
  assert.equal(v2.reason, "Correção do nome de quem retirou");

  const versions = await service.listDocumentVersions(tenant, processId, v1.documentId);
  assert.deepEqual(versions.map((v) => v.version), [2, 1]);
  // Reimprimir a v1 traz exatamente o dado do momento da emissão — a v2 não reescreve a v1.
  assert.deepEqual(versions.find((v) => v.version === 1)?.payload, { recipientName: "MARIA SOUZA", releasedAt: RELEASED_AT, settledTotal: "120.50" });
  assert.deepEqual(versions.find((v) => v.version === 2)?.payload, { recipientName: "MARIA SOUZA", releasedAt: RELEASED_AT, settledTotal: "120.50" });
});

test("documento: nova versão SEM motivo é recusada (400)", async () => {
  const { service, repository } = setup();
  const tenant = await actor();
  const processId = randomUUID();
  repository.registerProcessForTests(tenant.tenantId, processId);
  repository.registerCompletedReleaseForTests(tenant.tenantId, processId, completedRelease());

  const v1 = await service.createDocument(tenant, processId, {
    documentType: "RELEASE_RECEIPT",
    title: "Termo de liberação",
  });

  await assert.rejects(
    service.createDocumentVersion(tenant, processId, v1.documentId, { reason: "" }),
    (error: unknown) => (error as { statusCode?: number }).statusCode === 400,
  );
});

test("documento: versões incrementam sem reescrever (1→2→3)", async () => {
  const { service, repository } = setup();
  const tenant = await actor();
  const processId = randomUUID();
  repository.registerProcessForTests(tenant.tenantId, processId);
  repository.registerCompletedReleaseForTests(tenant.tenantId, processId, completedRelease());

  const v1 = await service.createDocument(tenant, processId, {
    documentType: "RELEASE_RECEIPT",
    title: "Termo de liberação",
  });
  assert.deepEqual(v1.payload, { recipientName: "MARIA SOUZA", releasedAt: RELEASED_AT, settledTotal: "120.50" });

  const v2 = await service.createDocumentVersion(tenant, processId, v1.documentId, { reason: "Ajuste de valor" });
  const v3 = await service.createDocumentVersion(tenant, processId, v1.documentId, { reason: "Ajuste de data" });

  assert.deepEqual((await service.listDocumentVersions(tenant, processId, v1.documentId)).map((v) => v.version), [3, 2, 1]);
  assert.equal(v2.version, 2);
  assert.equal(v3.version, 3);
  assert.deepEqual(v3.payload, { recipientName: "MARIA SOUZA", releasedAt: RELEASED_AT, settledTotal: "120.50" });
});

test("documento: cross-tenant não vaza (404)", async () => {
  const { service, repository } = setup();
  const tenantA = await actor();
  const tenantB = await actor();
  const processId = randomUUID();
  repository.registerProcessForTests(tenantA.tenantId, processId);
  repository.registerCompletedReleaseForTests(tenantA.tenantId, processId, completedRelease());

  const created = await service.createDocument(tenantA, processId, {
    documentType: "RELEASE_RECEIPT",
    title: "Termo de liberação",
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

test("allowlist: chave proibida é recusada pelo assertSafeDocumentPayload", () => {
  assert.throws(
    () => assertSafeDocumentPayload({ recipientName: "MARIA", token: "secret" }),
    (error: unknown) => error instanceof ImpoundDocumentError && error.statusCode === 400 && error.reason === "forbidden_payload_key",
  );
  assert.throws(
    () => assertSafeDocumentPayload({ recipientName: "MARIA", nested: { storage_key: "x" } }),
    (error: unknown) => error instanceof ImpoundDocumentError && error.statusCode === 400 && error.reason === "forbidden_payload_key",
  );
});

// ── V1 — servidor é a autoridade do dado do ato formal ───────────────────────────────────────────────

test("documento: termo de liberação SEM liberação COMPLETED é recusado (409 process_not_released)", async () => {
  const { service, repository } = setup();
  const tenant = await actor();
  const processId = randomUUID();
  repository.registerProcessForTests(tenant.tenantId, processId);

  await assert.rejects(
    service.createDocument(tenant, processId, { documentType: "RELEASE_RECEIPT", title: "Termo de liberação" }),
    (error: unknown) => error instanceof ImpoundDocumentError && error.statusCode === 409 && error.reason === "process_not_released",
  );
});

test("documento: recibo de pagamento é adiado até a quitação (M03-04) — PAYMENT_RECEIPT é recusado (400 invalid_document_type)", async () => {
  const { service, repository } = setup();
  const tenant = await actor();
  const processId = randomUUID();
  repository.registerProcessForTests(tenant.tenantId, processId);
  repository.registerCompletedReleaseForTests(tenant.tenantId, processId, completedRelease());

  await assert.rejects(
    service.createDocument(tenant, processId, { documentType: "PAYMENT_RECEIPT", title: "Recibo de pagamento" }),
    (error: unknown) => error instanceof ImpoundDocumentError && error.statusCode === 400 && error.reason === "invalid_document_type",
  );
});

test("documento: termo do arrematante SEM rodada SOLD é recusado (409 auction_not_sold)", async () => {
  const { service, repository } = setup();
  const tenant = await actor();
  const processId = randomUUID();
  repository.registerProcessForTests(tenant.tenantId, processId);

  await assert.rejects(
    service.createDocument(tenant, processId, { documentType: "AUCTION_COMMITMENT_TERM", title: "Termo de compromisso do arrematante" }),
    (error: unknown) => error instanceof ImpoundDocumentError && error.statusCode === 409 && error.reason === "auction_not_sold",
  );
});

test("documento: termo do arrematante deriva winnerRef/soldAmount do servidor (cliente não injeta)", async () => {
  const { service, repository } = setup();
  const tenant = await actor();
  const processId = randomUUID();
  repository.registerProcessForTests(tenant.tenantId, processId);
  repository.registerEffectiveSaleForTests(tenant.tenantId, processId, effectiveSale());

  const created = await service.createDocument(tenant, processId, {
    documentType: "AUCTION_COMMITMENT_TERM",
    title: "Termo de compromisso do arrematante",
    payload: { winnerRef: "FALSO", soldAmount: "0.01" },
  });

  assert.deepEqual(created.payload, {
    winnerRef: "ARR-001",
    soldAmount: "1500.00",
    roundNumber: 1,
    saleNoteReference: "NOTA-LEILAO-1",
  });
});

test("documento: correção de versão também deriva do servidor (cliente não injeta valor)", async () => {
  const { service, repository } = setup();
  const tenant = await actor();
  const processId = randomUUID();
  repository.registerProcessForTests(tenant.tenantId, processId);
  repository.registerCompletedReleaseForTests(tenant.tenantId, processId, completedRelease());

  const v1 = await service.createDocument(tenant, processId, {
    documentType: "RELEASE_RECEIPT",
    title: "Termo de liberação",
  });

  const v2 = await service.createDocumentVersion(tenant, processId, v1.documentId, {
    reason: "Tentativa de injetar valor",
    payload: { recipientName: "VALOR INJETADO", settledTotal: "0.01" },
  });

  assert.deepEqual(v2.payload, { recipientName: "MARIA SOUZA", releasedAt: RELEASED_AT, settledTotal: "120.50" });
});

// ── Etiqueta QR assinada e opaca ─────────────────────────────────────────────────────────────────────

test("QR: emitir e resolver devolvem o processId do ator; código é opaco e assinado", async () => {
  const { service, repository } = setup();
  const tenant = await actor();
  const processId = randomUUID();
  repository.registerProcessForTests(tenant.tenantId, processId);

  const code = await service.issueQrCode(tenant, processId);
  assert.match(code, /^v1\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/);
  // Opacidade: o código NÃO carrega placa/Renavam/nome/tenant/token. O processId é RECUPERÁVEL por
  // base64url POR DESIGN (a resolução precisa dele) — UUID aleatório, não é segredo nem dado pessoal.
  const payloadSegment = code.split(".")[1];
  assert.equal(Buffer.from(payloadSegment, "base64url").toString("utf8"), processId);
  assert.ok(!code.includes(tenant.tenantId), "o código não expõe o tenant");
  assert.ok(!code.includes("token"), "o código não carrega token");

  const resolved = await service.resolveQrCode(tenant, code);
  assert.equal(resolved, processId);
});

test("QR: emissão exige recurso escopado e não aceita mera existência booleana", async () => {
  const repository = new InMemoryImpoundDocumentRepository();
  const tenant = await actor();
  const processId = randomUUID();
  repository.registerProcessForTests(tenant.tenantId, processId);
  Object.assign(repository, {
    findProcessScope: async () => undefined,
  });
  const service = new ImpoundDocumentService(repository, undefined, {
    listByUserForTenant: async () => [{ scope_type: "ORGANIZATION" }],
  });

  await assert.rejects(
    service.issueQrCode(tenant, processId),
    (error: unknown) => error instanceof ImpoundDocumentError && error.statusCode === 404 && error.reason === "process_not_found",
  );
});

test("QR: código adulterado é recusado (404) — assinatura", async () => {
  const { service, repository } = setup();
  const tenant = await actor();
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
  const tenantA = await actor();
  const tenantB = await actor();
  const processId = randomUUID();
  repository.registerProcessForTests(tenantA.tenantId, processId);

  const code = await service.issueQrCode(tenantA, processId);
  await assert.rejects(
    service.resolveQrCode(tenantB, code),
    (error: unknown) => error instanceof ImpoundDocumentError && error.statusCode === 404 && error.reason === "qr_process_not_found",
  );
});
