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
  // B-LEG-M06-06: com as duas chaves o portão passa e a precondição do ato (rodada SOLD) decide o 409.
  const authorized = await actorOn(tenant.tenantId, [...tenant.permissions, ...COMMITMENT_KEYS]);
  const processId = randomUUID();
  repository.registerProcessForTests(tenant.tenantId, processId);

  await assert.rejects(
    service.createDocument(authorized, processId, { documentType: "AUCTION_COMMITMENT_TERM", title: "Termo de compromisso do arrematante" }),
    (error: unknown) => error instanceof ImpoundDocumentError && error.statusCode === 409 && error.reason === "auction_not_sold",
  );
});

test("documento: termo do arrematante deriva winnerRef/soldAmount do servidor (cliente não injeta)", async () => {
  const { service, repository } = setup();
  const tenant = await actor();
  const authorized = await actorOn(tenant.tenantId, [...tenant.permissions, ...COMMITMENT_KEYS]);
  const processId = randomUUID();
  repository.registerProcessForTests(tenant.tenantId, processId);
  repository.registerEffectiveSaleForTests(tenant.tenantId, processId, effectiveSale());

  const created = await service.createDocument(authorized, processId, {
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

// ── B-LEG-M06-06 (06b) — termo de compromisso do arrematante: porta de duas chaves ──────────────────────────
// T-BDB05-COMPROMISSO (prova em memória do portão e do zero-efeito; a prova HTTP/banco das trilhas (a)/(b) e da
// falha de gravação vive em tests/b-leg-m06-06-document-version-db.test.ts). D-DONO-2712-TERMOS-LEILAO + E-03:
// o conteúdo integral (winnerRef + soldAmount) exige parties:read_personal E reports:money:read, além do recorte
// do pátio (F06, pré-existente). M-COMPROMISSO-ALCADA morre nos casos "cada chave ausente" abaixo.

const COMMITMENT_KEYS = ["parties:read_personal", "reports:money:read"];

async function actorOn(tenantId: string, permissions: readonly string[]): Promise<ImpoundActorContext> {
  const user: ImpoundActorContext = { tenantId, userId: randomUUID(), roles: ["manager"], permissions: [...permissions] };
  await getMemoryUserAccessScopeStoreForTests().replace({
    tenantId: user.tenantId, userId: user.userId, actorUserId: user.userId,
    scopes: [{ scopeType: "ORGANIZATION", resourceId: null }],
  });
  return user;
}

async function seedCommitmentProcess(repository: InMemoryImpoundDocumentRepository, tenantId: string) {
  const processId = randomUUID();
  repository.registerProcessForTests(tenantId, processId);
  repository.registerEffectiveSaleForTests(tenantId, processId, effectiveSale());
  const seeded = await repository.createDocument({
    tenantId, processId, documentType: "AUCTION_COMMITMENT_TERM",
    title: "Termo de compromisso do arrematante",
    payload: { winnerRef: "ARR-001", soldAmount: "1500.00", roundNumber: 1 },
    issuedBy: randomUUID(),
  });
  return { processId, documentId: seeded.documentId };
}

const is403Compromisso = (error: unknown) =>
  error instanceof ImpoundDocumentError && error.statusCode === 403 && error.reason === "commitment_term_permission_required";

for (const porta of ["coleção", "histórico"] as const) {
  test(`G1: ${porta} audita cada versão de rodadas com e sem vínculo`, async () => {
    const { service, repository } = setup();
    const base = await actor();
    const authorized = await actorOn(base.tenantId, [...base.permissions, ...COMMITMENT_KEYS]);
    const { processId, documentId } = await seedCommitmentProcess(repository, base.tenantId);
    const partyId = randomUUID();
    repository.registerPickupAuthorizationForTests(base.tenantId, processId, 2, partyId);
    await repository.createDocumentVersion({
      tenantId: base.tenantId, processId, documentId, documentType: "AUCTION_COMMITMENT_TERM",
      title: "Compromisso", reason: "Nova rodada", issuedBy: base.userId,
      payload: { winnerRef: "ARR-002", soldAmount: "2000.00", roundNumber: 2 },
    }, 2);
    const rows = porta === "coleção"
      ? await service.listDocuments(authorized, processId)
      : await service.listDocumentVersions(authorized, processId, documentId);
    assert.deepEqual(rows.map((row) => row.payload.roundNumber), [2, 1]);
    assert.equal(repository.countDataAccessLogsForTests(), 1);
    assert.equal(repository.dataAccessLogEntriesForTests()[0].partyId, partyId);
    assert.equal(repository.countActAuditLogsForTests(), 1, "rodada sem autorização deve ter trilha de ato");
    const audit = repository.actAuditLogEntriesForTests()[0];
    assert.equal(audit.entityId, documentId);
    assert.deepEqual(audit.metadata, { processId, purpose: "read" });
  });
}

test("B-LEG-M06-06 T-BDB05-COMPROMISSO: leitura sem as duas chaves não abre o conteúdo (403 na cabeça/histórico, metadados seguros na coleção)", async () => {
  const { service, repository } = setup();
  const base = await actor();
  const { processId, documentId } = await seedCommitmentProcess(repository, base.tenantId);
  const variantes = [
    [...base.permissions],                                   // nenhuma das duas chaves
    [...base.permissions, "parties:read_personal"],          // só dados pessoais: falta o valor
    [...base.permissions, "reports:money:read"],             // só valor: falta dados pessoais
  ];
  for (const permissions of variantes) {
    const denied = await actorOn(base.tenantId, permissions);
    await assert.rejects(
      service.getDocument(denied, processId, documentId),
      (error: unknown) => is403Compromisso(error),
    );
    await assert.rejects(
      service.listDocumentVersions(denied, processId, documentId),
      (error: unknown) => is403Compromisso(error),
    );
    const listed = await service.listDocuments(denied, processId);
    assert.deepEqual(listed[0].payload, {}, "coleção sem as duas chaves devolve metadados seguros (sem winnerRef/soldAmount)");
    assert.equal(repository.countDataAccessLogsForTests(), 0, "recusa não grava trilha");
  }
});

test("B-LEG-M06-06 T-BDB05-COMPROMISSO: escrita sem as duas chaves é recusada antes do primeiro efeito (zero versão, zero impressão, zero trilha)", async () => {
  const { service, repository } = setup();
  const base = await actor();
  const { processId, documentId } = await seedCommitmentProcess(repository, base.tenantId);
  const versionsBefore = repository.countDocumentVersionsForTests();
  const variantes = [
    [...base.permissions],
    [...base.permissions, "parties:read_personal"],
    [...base.permissions, "reports:money:read"],
  ];
  for (const permissions of variantes) {
    const denied = await actorOn(base.tenantId, permissions);
    await assert.rejects(
      service.createDocument(denied, processId, { documentType: "AUCTION_COMMITMENT_TERM", title: "Termo de compromisso do arrematante" }),
      (error: unknown) => is403Compromisso(error),
    );
    await assert.rejects(
      service.createDocumentVersion(denied, processId, documentId, { reason: "Ajuste de rodada" }),
      (error: unknown) => is403Compromisso(error),
    );
    await assert.rejects(
      service.issueAndRegisterDocumentPrint(denied, processId, "AUCTION_COMMITMENT_TERM", {}),
      (error: unknown) => is403Compromisso(error),
    );
    await assert.rejects(
      service.issueAndRegisterDocumentPrint(denied, processId, "AUCTION_COMMITMENT_TERM", { documentId }),
      (error: unknown) => is403Compromisso(error),
    );
  }
  assert.equal(repository.countDocumentVersionsForTests(), versionsBefore, "zero documento/versão nova nas recusas");
  assert.equal(repository.countPrintsForTests(), 0, "zero impressão nas recusas");
  assert.equal(repository.countDataAccessLogsForTests(), 0, "403 não grava nada");
});

test("B-LEG-M06-06 T-BDB05-COMPROMISSO: controle do termo de reparo — reapresentação mantém a porta existente sem as duas chaves", async () => {
  const { service, repository } = setup();
  const base = await actor(); // só impound:read + release:process, como hoje
  const processId = randomUUID();
  repository.registerProcessForTests(base.tenantId, processId);
  repository.registerRepairPresentationForTests(base.tenantId, processId, { dueAt: new Date("2026-12-30T10:00:00.000Z") });

  const created = await service.createDocument(base, processId, { documentType: "REPAIR_PRESENTATION_TERM", title: "Termo de reapresentação após reparo" });
  assert.equal(created.version, 1);
  assert.equal(created.payload.dueAt, "2026-12-30T10:00:00.000Z");
  const got = await service.getDocument(base, processId, created.documentId);
  assert.deepEqual(got.payload, created.payload);
  const listed = await service.listDocuments(base, processId);
  assert.deepEqual(listed[0].payload, created.payload, "coleção do termo de reparo segue integral na política antiga");
  assert.equal(repository.countDataAccessLogsForTests(), 0, "termos comuns não ganham trilha nova");
});

test("B-LEG-M06-06 T-BDB05-COMPROMISSO: leitura com as duas chaves libera o conteúdo e grava a trilha (a) da mesma rodada", async () => {
  const { service, repository } = setup();
  const base = await actor();
  const authorized = await actorOn(base.tenantId, [...base.permissions, ...COMMITMENT_KEYS]);
  const { processId, documentId } = await seedCommitmentProcess(repository, base.tenantId);
  const winnerPartyId = randomUUID();
  repository.registerPickupAuthorizationForTests(base.tenantId, processId, 1, winnerPartyId);

  const got = await service.getDocument(authorized, processId, documentId);
  assert.equal(got.payload.winnerRef, "ARR-001");
  assert.equal(got.payload.soldAmount, "1500.00");
  assert.equal(repository.countDataAccessLogsForTests(), 1, "trilha (a) gravada antes da entrega");
  assert.deepEqual(
    { ...repository.dataAccessLogEntriesForTests()[0] },
    { tenantId: base.tenantId, partyId: winnerPartyId, actorId: authorized.userId, fieldClass: "PERSONAL_DATA", purpose: "impound_document" },
  );
  assert.equal(repository.countActAuditLogsForTests(), 0, "com vínculo a pessoa não cabe trilha de ato");

  // Coleção e histórico também trilham (uma gravação por documento — auditoria mínima do acesso).
  const listed = await service.listDocuments(authorized, processId);
  assert.equal(listed[0].payload.winnerRef, "ARR-001", "com as duas chaves a coleção entrega o conteúdo");
  assert.equal(repository.countDataAccessLogsForTests(), 2);
  const versions = await service.listDocumentVersions(authorized, processId, documentId);
  assert.equal(versions.length, 1);
  assert.equal(repository.countDataAccessLogsForTests(), 3);

  // Autorização de OUTRA rodada não vincula: o retrato da rodada 2 cai na trilha de ato (b), nunca em nome parecido.
  const otherProcessId = randomUUID();
  repository.registerProcessForTests(base.tenantId, otherProcessId);
  repository.registerEffectiveSaleForTests(base.tenantId, otherProcessId, effectiveSale({ winnerRef: "ARR-002", roundNumber: 2 }));
  repository.registerPickupAuthorizationForTests(base.tenantId, otherProcessId, 1, randomUUID());
  const otherDocument = await repository.createDocument({
    tenantId: base.tenantId, processId: otherProcessId, documentType: "AUCTION_COMMITMENT_TERM",
    title: "Termo de compromisso do arrematante", payload: { winnerRef: "ARR-002", soldAmount: "2000.00", roundNumber: 2 },
    issuedBy: randomUUID(),
  });
  await service.getDocument(authorized, otherProcessId, otherDocument.documentId);
  assert.equal(repository.countDataAccessLogsForTests(), 3, "autorização da rodada 1 não cobre o retrato da rodada 2");
  assert.equal(repository.countActAuditLogsForTests(), 1, "sem vínculo na mesma rodada, vale a trilha de ato (b)");
});

test("B-LEG-M06-06 T-BDB05-COMPROMISSO: (b) compromisso sem vínculo a pessoa grava trilha de ato sem nome, documento nem valor", async () => {
  const { service, repository } = setup();
  const base = await actor();
  const authorized = await actorOn(base.tenantId, [...base.permissions, ...COMMITMENT_KEYS]);
  const { processId, documentId } = await seedCommitmentProcess(repository, base.tenantId);
  // Sem autorização de retirada para a rodada: compromisso anterior ao vínculo.

  const got = await service.getDocument(authorized, processId, documentId);
  assert.equal(got.payload.winnerRef, "ARR-001");
  assert.equal(repository.countDataAccessLogsForTests(), 0, "não vincula pessoa por semelhança de nome");
  assert.equal(repository.countActAuditLogsForTests(), 1);
  const entry = repository.actAuditLogEntriesForTests()[0];
  assert.equal(entry.tenantId, base.tenantId);
  assert.equal(entry.actorUserId, authorized.userId);
  assert.equal(entry.action, "impound.document.commitment_term.access");
  assert.equal(entry.entity, "impound_process_document");
  assert.equal(entry.entityId, documentId);
  assert.deepEqual(entry.metadata, { processId, purpose: "read" });
  const serialized = JSON.stringify(entry.metadata);
  for (const proibido of ["ARR-001", "1500.00", "winnerRef", "soldAmount"]) {
    assert.ok(!serialized.includes(proibido), `metadado de ato não carrega ${proibido}`);
  }
});

test("B-LEG-M06-06 T-BDB05-COMPROMISSO: escrita com as duas chaves grava documento, impressão e trilha na mesma transação", async () => {
  const { service, repository } = setup();
  const base = await actor();
  const authorized = await actorOn(base.tenantId, [...base.permissions, ...COMMITMENT_KEYS]);
  const processId = randomUUID();
  repository.registerProcessForTests(base.tenantId, processId);
  repository.registerEffectiveSaleForTests(base.tenantId, processId, effectiveSale());
  repository.registerPickupAuthorizationForTests(base.tenantId, processId, 1, randomUUID());

  const issued = await service.issueAndRegisterDocumentPrint(authorized, processId, "AUCTION_COMMITMENT_TERM", {});
  assert.equal(issued.document.version, 1);
  assert.equal(issued.document.payload.winnerRef, "ARR-001");
  assert.equal(issued.print.partyId, null, "a impressão mantém o registro existente, sem vínculo novo");
  assert.equal(issued.print.withPersonalData, false);
  assert.equal(repository.countPrintsForTests(), 1);
  assert.equal(repository.countDataAccessLogsForTests(), 1, "emissão trilha (a) na mesma transação");

  const reprint = await service.issueAndRegisterDocumentPrint(authorized, processId, "AUCTION_COMMITMENT_TERM", { documentId: issued.document.documentId });
  assert.equal(reprint.document.id, issued.document.id, "reimpressão lê a versão congelada, não cria documento");
  assert.deepEqual(reprint.document.payload, issued.document.payload, "retrato congelado preservado");
  assert.equal(repository.countPrintsForTests(), 2, "trilha de impressão existente gravada");
  assert.equal(repository.countDocumentVersionsForTests(), 1);
  assert.equal(repository.countDataAccessLogsForTests(), 2, "reimpressão também é leitura auditada");

  const created = await service.createDocument(authorized, processId, { documentType: "AUCTION_COMMITMENT_TERM", title: "Termo de compromisso do arrematante" });
  assert.equal(created.version, 1);
  assert.equal(repository.countDataAccessLogsForTests(), 3, "criação trilha antes de entregar o 201");

  const v2 = await service.createDocumentVersion(authorized, processId, created.documentId, { reason: "Ajuste de rodada" });
  assert.equal(v2.version, 2);
  assert.equal(v2.payload.winnerRef, "ARR-001");
  assert.equal(repository.countDataAccessLogsForTests(), 4, "nova versão trilha na mesma transação");
});

// ── B-LEG-M06-06 (06b) — leitor da versão EXATA (mata M15: trocar pela última versão) ───────────────────────

test("B-LEG-M06-06 T-B-VERSAO: a versão 1 presa ao ato continua a mesma depois da versão 2; ausência é 404 e nunca a última", async () => {
  const { service, repository } = setup();
  const base = await actor();
  const authorized = await actorOn(base.tenantId, [...base.permissions, ...COMMITMENT_KEYS]);
  const { processId, documentId } = await seedCommitmentProcess(repository, base.tenantId);
  await repository.createDocumentVersion({
    tenantId: base.tenantId, processId, documentId, documentType: "AUCTION_COMMITMENT_TERM",
    title: "Compromisso", reason: "Correção posterior", issuedBy: base.userId,
    payload: { winnerRef: "ARR-002", soldAmount: "2000.00", roundNumber: 1 },
  }, 2);

  const first = await service.getDocumentVersion(authorized, processId, documentId, "1");
  assert.deepEqual([first.version, first.payload.winnerRef], [1, "ARR-001"]);
  const second = await service.getDocumentVersion(authorized, processId, documentId, "2");
  assert.deepEqual([second.version, second.payload.winnerRef], [2, "ARR-002"]);
  assert.equal(repository.countActAuditLogsForTests(), 2, "cada leitura do compromisso deixa trilha");
  assert.equal((await repository.listVersionsByDocumentId(base.tenantId, processId, documentId)).length, 2, "ler não cria versão");

  const notFound = (error: unknown) => error instanceof ImpoundDocumentError && error.statusCode === 404 && error.reason === "document_not_found";
  await assert.rejects(service.getDocumentVersion(authorized, processId, documentId, "3"), notFound);
  await assert.rejects(service.getDocumentVersion(authorized, processId, randomUUID(), "1"), notFound);
  for (const invalid of ["0", "-1", "01", "1.0", "", "última", "2147483648"]) {
    await assert.rejects(
      service.getDocumentVersion(authorized, processId, documentId, invalid),
      (error: unknown) => error instanceof ImpoundDocumentError && error.statusCode === 400 && error.reason === "invalid_document_version",
      invalid,
    );
  }
  assert.equal(repository.countActAuditLogsForTests(), 2, "recusa não deixa trilha de leitura");
});

test("B-LEG-M06-06 T-B-VERSAO: outra organização recebe 404 e cada chave ausente recebe 403 sem trilha", async () => {
  const { service, repository } = setup();
  const base = await actor();
  const { processId, documentId } = await seedCommitmentProcess(repository, base.tenantId);
  const stranger = await actor();
  const foreign = await actorOn(stranger.tenantId, [...stranger.permissions, ...COMMITMENT_KEYS]);
  await assert.rejects(
    service.getDocumentVersion(foreign, processId, documentId, "1"),
    (error: unknown) => error instanceof ImpoundDocumentError && error.statusCode === 404,
  );
  for (const permissions of [[...base.permissions, COMMITMENT_KEYS[0]], [...base.permissions, COMMITMENT_KEYS[1]]]) {
    await assert.rejects(service.getDocumentVersion(await actorOn(base.tenantId, permissions), processId, documentId, "1"), is403Compromisso);
  }
  assert.equal(repository.countActAuditLogsForTests(), 0);
  assert.equal(repository.countDataAccessLogsForTests(), 0);
});

test("B-LEG-M06-06 T-BDB05-COMPROMISSO: falha da trilha não libera conteúdo nem deixa efeito (falha fechada)", async () => {
  const { service, repository } = setup();
  const base = await actor();
  const authorized = await actorOn(base.tenantId, [...base.permissions, ...COMMITMENT_KEYS]);
  const { processId, documentId } = await seedCommitmentProcess(repository, base.tenantId);
  repository.registerPickupAuthorizationForTests(base.tenantId, processId, 1, randomUUID());
  repository.registerEffectiveSaleForTests(base.tenantId, processId, effectiveSale());

  const original = repository.runInTransaction.bind(repository);
  const falha = async () => { throw new Error("falha de trilha (teste)"); };
  Object.assign(repository, {
    runInTransaction: async (tenantId: string, work: (tx: never) => Promise<unknown>) =>
      original(tenantId, ((tx: Record<string, unknown>) => work({
        ...tx, createPersonalDataAccessLog: falha, createActAuditLog: falha,
      } as never)) as never),
  });

  await assert.rejects(service.getDocument(authorized, processId, documentId), /falha de trilha/);
  await assert.rejects(service.listDocuments(authorized, processId), /falha de trilha/);
  await assert.rejects(service.listDocumentVersions(authorized, processId, documentId), /falha de trilha/);
  await assert.rejects(
    service.createDocument(authorized, processId, { documentType: "AUCTION_COMMITMENT_TERM", title: "Termo de compromisso do arrematante" }),
    /falha de trilha/,
  );
  await assert.rejects(service.issueAndRegisterDocumentPrint(authorized, processId, "AUCTION_COMMITMENT_TERM", {}), /falha de trilha/);
  assert.equal(repository.countDocumentVersionsForTests(), 1, "nenhum documento novo sem trilha (só o semeado)");
  assert.equal(repository.countPrintsForTests(), 0, "nenhuma impressão sem trilha");
  assert.equal(repository.countDataAccessLogsForTests(), 0, "transação abortada não grava trilha parcial");
});
