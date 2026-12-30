import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { AttachmentService } from "../src/modules/attachments/attachment.service.js";
import { InMemoryAttachmentRepository } from "../src/modules/attachments/attachment.repository.js";
import { resolveUserAccessScope, type EffectiveUserAccessScope, type UserAccessScopeReader } from "../src/modules/core-saas/access-scope/user-access-scope.js";
import { ReceivedDocumentService } from "../src/modules/impound/impound.received-document.service.js";
import { ImpoundService } from "../src/modules/impound/impound.service.js";
import type { AttachmentActorContext } from "../src/modules/attachments/attachment.types.js";
import type { AttachmentEntityResolver } from "../src/modules/attachments/attachment-entity-resolver.js";
import type { User } from "../src/modules/core-saas/types/core-saas.types.js";

test("T-ANX-01 sem chave e fora do alcance download e DELETE dão o 404 do anexo ausente", async () => {
  const tenantId = randomUUID(), entityId = randomUUID();
  const repository = new InMemoryAttachmentRepository();
  const item = await repository.createAttachment({ tenantId, entityType: "maintenance_order", entityId, fileUrl: "internal://fixture", fileName: "a.txt", contentType: "text/plain", sizeBytes: 1, uploadedBy: randomUUID(), createdBy: randomUUID(), status: "pending_review" });
  assert.ok(item);
  const descriptor = { permRead: "maintenance_orders:read", permUpdate: "maintenance_orders:update", get: async () => undefined };
  const service = new AttachmentService(repository, { descriptorFor: () => descriptor, entityTypes: () => ["maintenance_order"] } as never);
  const actors = [[], ["maintenance_orders:read", "maintenance_orders:update"]].map((permissions) => ({ tenantId, userId: randomUUID(), roles: [], permissions } as never));
  const errorOf = async (fn: () => Promise<unknown>) => { try { await fn(); assert.fail("esperava erro"); } catch (error) { const e = error as { statusCode: number; code: string; reason: string; message: string }; return { statusCode: e.statusCode, code: e.code, reason: e.reason, message: e.message }; } };
  for (const actor of actors) {
    for (const call of [(id: string) => service.getAttachmentDownload(actor, id), (id: string) => service.deleteAttachment(actor, id)]) {
      const absent = await errorOf(() => call(randomUUID()));
      assert.deepEqual(await errorOf(() => call(item.id)), absent);
      assert.equal(absent.reason, "attachment_not_found");
    }
  }
  assert.ok(await repository.findById(tenantId, item.id));
});

test("T-ANX-02 ao alcance sem chave continua 403", async () => {
  const tenantId = randomUUID(), entityId = randomUUID();
  const repository = new InMemoryAttachmentRepository();
  const item = await repository.createAttachment({ tenantId, entityType: "maintenance_order", entityId, fileUrl: "internal://fixture", fileName: "a.txt", contentType: "text/plain", sizeBytes: 1, uploadedBy: randomUUID(), createdBy: randomUUID(), status: "pending_review" });
  assert.ok(item);
  const descriptor = { permRead: "maintenance_orders:read", permUpdate: "maintenance_orders:update", get: async () => ({ id: entityId }) };
  const service = new AttachmentService(repository, { descriptorFor: () => descriptor, entityTypes: () => ["maintenance_order"] } as never);
  const actor = { tenantId, userId: randomUUID(), roles: [], permissions: [] } as never;
  for (const call of [() => service.getAttachmentDownload(actor, item.id), () => service.deleteAttachment(actor, item.id)]) {
    await assert.rejects(call, (e: { statusCode: number; reason: string }) => e.statusCode === 403 && e.reason === "forbidden");
  }
  assert.ok(await repository.findById(tenantId, item.id));
  const authorized = { tenantId, userId: randomUUID(), roles: [], permissions: ["maintenance_orders:read", "maintenance_orders:update"] } as never;
  await assert.rejects(() => service.getAttachmentDownload(authorized, item.id), (e: { statusCode: number; reason: string }) => e.statusCode === 409 && e.reason === "attachment_not_ready");
  const removed = await service.deleteAttachment(authorized, item.id);
  assert.ok(removed.purgeRequestedAt);
  assert.equal(removed.deletedAt, undefined);
  assert.equal(await repository.findById(tenantId, item.id), undefined);
});

test("T-ANX-03 listar e criar por entidade seguem com entity_not_found", async () => {
  const tenantId = randomUUID(), entityId = randomUUID();
  const repository = new InMemoryAttachmentRepository();
  const descriptor = { permRead: "maintenance_orders:read", permCreate: "maintenance_orders:create", get: async () => undefined };
  const service = new AttachmentService(repository, { descriptorFor: () => descriptor, entityTypes: () => ["maintenance_order"] } as never);
  const actor = { tenantId, userId: randomUUID(), roles: [], permissions: ["maintenance_orders:read", "maintenance_orders:create"] } as never;
  for (const call of [() => service.listAttachments(actor, "maintenance_order", entityId), () => service.createUploadedAttachment(actor, "maintenance_order", entityId, {} as never)]) {
    await assert.rejects(call, (e: { statusCode: number; reason: string }) => e.statusCode === 404 && e.reason === "entity_not_found");
  }
});

test("erros de leitura de alcance propagam e não autorizam o acesso", async () => {
  const tenantId = randomUUID(), entityId = randomUUID();
  const repository = new InMemoryAttachmentRepository();
  const item = await repository.createAttachment({ tenantId, entityType: "maintenance_order", entityId, fileUrl: "internal://fixture", status: "pending_review" });
  assert.ok(item);
  const failure = new Error("alcance indisponível");
  const descriptor = { permRead: "maintenance_orders:read", permUpdate: "maintenance_orders:update", get: async () => { throw failure; } };
  const service = new AttachmentService(repository, { descriptorFor: () => descriptor, entityTypes: () => ["maintenance_order"] } as never);
  const actor = { tenantId, userId: randomUUID(), roles: [], permissions: [] } as never;
  await assert.rejects(() => service.getAttachmentDownload(actor, item.id), (error: unknown) => error === failure);
  await assert.rejects(() => service.deleteAttachment(actor, item.id), (error: unknown) => error === failure);
  assert.ok(await repository.findById(tenantId, item.id));
});

test("anexo de outra organização retorna o mesmo 404 do id ausente", async () => {
  const tenantId = randomUUID(), otherTenant = randomUUID(), entityId = randomUUID();
  const repository = new InMemoryAttachmentRepository();
  const item = await repository.createAttachment({ tenantId: otherTenant, entityType: "maintenance_order", entityId, fileUrl: "internal://fixture", status: "pending_review" });
  assert.ok(item);
  const descriptor = { permRead: "maintenance_orders:read", permUpdate: "maintenance_orders:update", get: async () => ({ id: entityId }) };
  const service = new AttachmentService(repository, { descriptorFor: () => descriptor, entityTypes: () => ["maintenance_order"] } as never);
  const actor = { tenantId, userId: randomUUID(), roles: [], permissions: [] } as never;
  for (const call of [() => service.getAttachmentDownload(actor, item.id), () => service.deleteAttachment(actor, item.id)]) {
    await assert.rejects(call, (e: { statusCode: number; reason: string }) => e.statusCode === 404 && e.reason === "attachment_not_found");
  }
  assert.ok(await repository.findById(otherTenant, item.id));
});

// ── A2 corte 1 · CA-09 — o ofício recebido segue o pátio do processo (segrecorte:F11) ──────────────────
// `ReceivedDocumentService.get` recorta pelo portão do processo (requireProcess, o portão da F06): o ofício
// de processo fora do alcance dá exatamente o 404 do ofício ausente, e sem leitor de escopo falha fechada
// com 503 antes do portão. O vermelho-controle é a mutação M-ANX-09 (remover a chamada do recorte).

const yardA = randomUUID();
const yardB = randomUUID();

const errorShape = async (run: () => Promise<unknown>) => {
  try {
    await run();
  } catch (error) {
    const e = error as { statusCode?: number; code?: string; reason?: string; message?: string };
    return { statusCode: e.statusCode, code: e.code, reason: e.reason, message: e.message };
  }
  return assert.fail("esperava um erro");
};

function receivedDocumentFixture() {
  const tenantId = randomUUID();
  const processInScope = randomUUID();
  const processOutside = randomUUID();
  const docInScope = randomUUID();
  const docOutside = randomUUID();
  const calls: string[] = [];
  const receivedDocument = (id: string, processId: string) => ({ id, tenantId, processId, receivedOn: "2026-11-02", description: "Ofício", createdAt: new Date() });
  const documents = new Map([
    [docInScope, receivedDocument(docInScope, processInScope)],
    [docOutside, receivedDocument(docOutside, processOutside)],
  ]);
  const processes = new Map([
    [processInScope, { id: processInScope, tenantId, yardId: yardA, profileId: randomUUID(), status: "ACTIVE_CUSTODY" }],
    [processOutside, { id: processOutside, tenantId, yardId: yardB, profileId: randomUUID(), status: "ACTIVE_CUSTODY" }],
  ]);
  const repository = {
    processExists: async (_tenantId: string, processId: string) => processes.has(processId),
    listForProcess: async () => [],
    findById: async (_tenantId: string, id: string) => { calls.push("findById"); return documents.get(id); },
    create: async () => assert.fail("create não esperado"),
    voidDocument: async () => assert.fail("voidDocument não esperado"),
  };
  const impound = {
    findProcessById: async (_tenantId: string, id: string) => { calls.push("findProcessById"); return processes.get(id); },
  };
  const yardReader: UserAccessScopeReader = { listByUserForTenant: async () => [{ scope_type: "YARD", yard_id: yardA }] };
  const actor = { tenantId, userId: randomUUID(), roles: ["tenant_admin"], permissions: ["impound:read", "impound:notify"] } as never;
  const gate = new ImpoundService(impound as never, undefined, yardReader);
  const service = new ReceivedDocumentService(repository as never, undefined, yardReader, gate);
  return { actor, calls, docInScope, docOutside, repository, yardReader, gate, service };
}

test("T-ANX-04 · CA-09: ofício de processo de outro pátio dá o mesmo 404 do ofício ausente", async () => {
  const fixture = receivedDocumentFixture();
  const absent = await errorShape(() => fixture.service.get(fixture.actor, randomUUID()));
  assert.deepEqual(absent, { statusCode: 404, code: "RECEIVED_DOCUMENT_NOT_FOUND", reason: "received_document_not_found", message: "Received document was not found." });
  // Fora do alcance ≡ ausente: exatamente o mesmo corpo, sem oráculo de existência.
  assert.deepEqual(await errorShape(() => fixture.service.get(fixture.actor, fixture.docOutside)), absent);
  assert.deepEqual(fixture.calls, ["findById", "findById", "findProcessById"]);
});

test("T-ANX-05 · CA-09: ofício do próprio pátio segue resolvendo, e sem leitor de escopo é 503", async () => {
  const fixture = receivedDocumentFixture();
  const found = await fixture.service.get(fixture.actor, fixture.docInScope);
  assert.equal(found.id, fixture.docInScope);
  const unavailable = { statusCode: 503, code: "SCOPE_READER_UNAVAILABLE", reason: "scope_reader_unavailable", message: "Access scope reader is unavailable." };
  const services = [
    new ReceivedDocumentService(fixture.repository as never),
    new ReceivedDocumentService(fixture.repository as never, undefined, fixture.yardReader),
    new ReceivedDocumentService(fixture.repository as never, undefined, undefined, fixture.gate),
  ];
  for (const service of services) {
    assert.deepEqual(await errorShape(() => service.get(fixture.actor, fixture.docInScope)), unavailable);
  }
});

test("T-ANX-02 com as chaves baixa o arquivo e depois exclui", async () => {
  const tenantId = randomUUID(), entityId = randomUUID();
  const repository = new InMemoryAttachmentRepository();
  const descriptor = { permRead: "maintenance_orders:read", permCreate: "maintenance_orders:create", permUpdate: "maintenance_orders:update", get: async () => ({ id: entityId }) };
  const service = new AttachmentService(repository, { descriptorFor: () => descriptor, entityTypes: () => ["maintenance_order"] } as never);
  const actor = { tenantId, userId: randomUUID(), roles: [], permissions: ["maintenance_orders:read", "maintenance_orders:create", "maintenance_orders:update"] } as never;
  const { configureAttachmentScannerForTests, resetAttachmentScannerForTests } = await import("../src/modules/attachments/attachment.storage.js");
  const { FakeEvidenceScanner } = await import("../src/modules/evidence/evidence-storage.js");
  const { PNG_BYTES, uploadFile } = await import("./helpers/upload-fixtures.js");
  configureAttachmentScannerForTests(new FakeEvidenceScanner({ status: "clean" }));
  try {
    const item = await service.createUploadedAttachment(actor, "maintenance_order", entityId, { entityType: "maintenance_order", entityId, file: uploadFile(PNG_BYTES, "f.png", "image/png") });
    const download = await service.getAttachmentDownload(actor, item.id);
    const chunks: Buffer[] = [];
    if (Buffer.isBuffer(download.body)) chunks.push(download.body);
    else for await (const chunk of download.body) chunks.push(Buffer.from(chunk));
    assert.deepEqual(Buffer.concat(chunks), PNG_BYTES);
    const removed = await service.deleteAttachment(actor, item.id);
    assert.ok(removed.purgeRequestedAt);
    assert.equal(removed.deletedAt, undefined);
    assert.equal(await repository.findById(tenantId, item.id), undefined);
  } finally {
    resetAttachmentScannerForTests();
  }
});

// ── A2 corte 1 · CA-10/CA-11/CA-13 — assinatura e carteira seguem o alcance da pessoa da ficha ──────────
// Em memória o resolveUsersReach responde organização inteira para o ator (user-target-reach.ts), então a
// regra é provada com o alcance INJETADO na factory do resolver (createAttachmentEntityResolverWithUserReach):
// os mesmos predicados da ficha do usuário (canReadUserTarget/canManageUserTarget/isSamePerson), uma leitura
// só por porta, e erro de leitura do alcance sobe (nunca vira "pode"). Sem a factory (base anterior a este
// corte), a fixture cai no resolver padrão e os testes ficam vermelhos pelo COMPORTAMENTO, não por símbolo.

type ReachFixture = { readonly actorScope: EffectiveUserAccessScope; readonly scopeOf: (userId: string) => EffectiveUserAccessScope };
type ReachReader = (input: { readonly tenantId: string; readonly actorUserId: string; readonly userIds: readonly string[] }) => Promise<ReachFixture>;

const yardScope = (...yards: readonly string[]) => resolveUserAccessScope(yards.map((yardId) => ({ type: "YARD" as const, resourceId: yardId })));
const orgScope = () => resolveUserAccessScope([{ type: "ORGANIZATION" as const, resourceId: null }]);
const emptyScope = () => resolveUserAccessScope([]);
const fixedReach = (actorScope: EffectiveUserAccessScope, targets: ReadonlyMap<string, EffectiveUserAccessScope>): ReachReader =>
  async () => ({ actorScope, scopeOf: (userId) => targets.get(userId.toLowerCase()) ?? emptyScope() });

async function identidadeFixture(reach?: ReachReader) {
  const [coreMod, resolverMod, typesMod] = await Promise.all([
    import("../src/modules/core-saas/index.js"),
    import("../src/modules/attachments/attachment-entity-resolver.js"),
    import("../src/modules/attachments/attachment.types.js"),
  ]);
  coreMod.coreSaasService.reset();
  resolverMod.resetAttachmentEntityResolverForTests();
  const suffix = randomUUID();
  const tenant = coreMod.coreSaasService.createTenant({ name: `Organizacao ${suffix}`, modules: ["operacao"] });
  const seedUser = (label: string): User => {
    const user: User = {
      id: randomUUID(),
      tenantId: tenant.id,
      name: `Pessoa ${label}`,
      email: `${label}-${suffix}@example.invalid`,
      roles: ["manager"],
      branchIds: [],
      teams: [],
      status: "active",
      createdAt: new Date(),
    };
    return coreMod.coreSaasStore.saveUser(user);
  };
  const ator = seedUser("ator");
  const alvoFora = seedUser("alvo-fora");
  const alvoDentro = seedUser("alvo-dentro");
  const alvoAmplo = seedUser("alvo-amplo");
  const padrao = fixedReach(yardScope(yardA), new Map<string, EffectiveUserAccessScope>([
    [alvoFora.id.toLowerCase(), yardScope(yardB)],
    [alvoDentro.id.toLowerCase(), yardScope(yardA)],
    [alvoAmplo.id.toLowerCase(), yardScope(yardA, yardB)],
    [ator.id.toLowerCase(), emptyScope()],
  ]));
  const factory = (resolverMod as Record<string, unknown>).createAttachmentEntityResolverWithUserReach as ((reader: ReachReader) => AttachmentEntityResolver) | undefined;
  const resolver = factory ? factory(reach ?? padrao) : resolverMod.createDefaultAttachmentEntityResolver();
  const descriptor = resolver.descriptorFor(typesMod.USER_TERM_IDENTITY_ENTITY_TYPE);
  assert.ok(descriptor, "o descriptor de user_term_identity tem de existir");
  const repository = new InMemoryAttachmentRepository();
  const service = new AttachmentService(repository, resolver);
  const actorOf = (userId: string, permissions: AttachmentActorContext["permissions"]): AttachmentActorContext => ({ tenantId: tenant.id, userId, roles: ["manager"], permissions });
  return {
    coreMod,
    descriptor,
    repository,
    service,
    tenant,
    ator,
    alvoFora,
    alvoDentro,
    alvoAmplo,
    leitor: actorOf(ator.id, ["release:process"]),
    gestor: actorOf(ator.id, ["users.manage", "release:process"]),
  };
}

test("T-ANX-06 · CA-10: o descriptor de assinatura/carteira recorta pela pessoa — fora da vista ≡ inexistente", async () => {
  const f = await identidadeFixture();
  try {
    assert.equal(await f.descriptor.get(f.leitor, f.alvoFora.id), undefined, "pessoa de outro pátio: invisível");
    assert.equal(await f.descriptor.get(f.leitor, randomUUID()), undefined, "id sem cadastro: a mesma resposta");
    assert.deepEqual(await f.descriptor.get(f.leitor, f.alvoDentro.id), { id: f.alvoDentro.id }, "mesmo pátio: visível");
    assert.deepEqual(await f.descriptor.get(f.leitor, f.alvoAmplo.id), { id: f.alvoAmplo.id }, "alvo dos pátios A+B: visível a quem tem A (leitura)");
    assert.deepEqual(await f.descriptor.get(f.leitor, f.ator.id), { id: f.ator.id }, "a própria pessoa sempre lê a própria imagem");
  } finally {
    f.coreMod.coreSaasService.reset();
  }
});

test("T-ANX-07 · CA-10: pessoa invisível dá exatamente a resposta do UUID aleatório na mesma rota, e a linha segue intacta", async () => {
  const f = await identidadeFixture();
  try {
    const entityType = "user_term_identity";
    const anexoFora = await f.repository.createAttachment({ tenantId: f.tenant.id, entityType, entityId: f.alvoFora.id, fileUrl: "internal://fixture", status: "pending_review" });
    assert.ok(anexoFora);
    // listar/anexar: o entity_not_found do id sem cadastro, corpo a corpo
    const absentList = await errorShape(() => f.service.listAttachments(f.leitor, entityType, randomUUID()));
    assert.equal(absentList.reason, "entity_not_found");
    assert.deepEqual(await errorShape(() => f.service.listAttachments(f.leitor, entityType, f.alvoFora.id)), absentList);
    const absentCreate = await errorShape(() => f.service.createUploadedAttachment(f.gestor, entityType, randomUUID(), {} as never));
    assert.equal(absentCreate.reason, "entity_not_found");
    assert.deepEqual(await errorShape(() => f.service.createUploadedAttachment(f.gestor, entityType, f.alvoFora.id, {} as never)), absentCreate);
    // baixar/excluir por id: o attachment_not_found do anexo inexistente, corpo a corpo
    const absentDownload = await errorShape(() => f.service.getAttachmentDownload(f.leitor, randomUUID()));
    assert.equal(absentDownload.reason, "attachment_not_found");
    assert.deepEqual(await errorShape(() => f.service.getAttachmentDownload(f.leitor, anexoFora.id)), absentDownload);
    const absentDelete = await errorShape(() => f.service.deleteAttachment(f.gestor, randomUUID()));
    assert.equal(absentDelete.reason, "attachment_not_found");
    assert.deepEqual(await errorShape(() => f.service.deleteAttachment(f.gestor, anexoFora.id)), absentDelete);
    assert.ok(await f.repository.findById(f.tenant.id, anexoFora.id), "a linha da pessoa invisível segue intacta");
    // no alcance: a lista responde (vazia) sem erro
    assert.deepEqual(await f.service.listAttachments(f.leitor, entityType, f.alvoDentro.id), []);
  } finally {
    f.coreMod.coreSaasService.reset();
  }
});

test("T-ANX-08 · CA-11: escrita em pessoa visível e não gerida é 403 target_not_manageable sem nada gravar; a própria restrita recebe 403; invisível é 404", async () => {
  const f = await identidadeFixture();
  try {
    const entityType = "user_term_identity";
    const anexoAmplo = await f.repository.createAttachment({ tenantId: f.tenant.id, entityType, entityId: f.alvoAmplo.id, fileUrl: "internal://fixture", status: "pending_review" });
    assert.ok(anexoAmplo);
    const esperado403 = { statusCode: 403, code: "ATTACHMENT_FORBIDDEN", reason: "target_not_manageable", message: "The target user is outside the actor's access scope." };
    // gravar (anexar) na pessoa visível que o ator não gere: 403 com a mesma frase da ficha do usuário, nada gravado
    assert.deepEqual(await errorShape(() => f.service.createUploadedAttachment(f.gestor, entityType, f.alvoAmplo.id, {} as never)), esperado403);
    assert.deepEqual((await f.repository.listAttachments(f.tenant.id, entityType, f.alvoAmplo.id)).map((item) => item.id), [anexoAmplo.id], "nada foi acrescentado");
    // excluir: 403, linha intacta
    assert.deepEqual(await errorShape(() => f.service.deleteAttachment(f.gestor, anexoAmplo.id)), esperado403);
    const intacto = await f.repository.findById(f.tenant.id, anexoAmplo.id);
    assert.ok(intacto);
    assert.equal(intacto.deletedAt, undefined);
    assert.equal(intacto.purgeRequestedAt, undefined);
    // a própria pessoa restrita: lê a si mesma (T-ANX-06), mas quem grava é quem gere → 403, nada gravado
    assert.deepEqual(await errorShape(() => f.service.createUploadedAttachment(f.gestor, entityType, f.ator.id, {} as never)), esperado403);
    assert.deepEqual(await f.repository.listAttachments(f.tenant.id, entityType, f.ator.id), []);
    // invisível na porta de escrita: o 404 da entidade ausente (nunca 403 — sem oráculo de existência)
    const esperado404 = { statusCode: 404, code: "ATTACHMENT_ENTITY_NOT_FOUND", reason: "entity_not_found", message: "The target entity was not found." };
    assert.deepEqual(await errorShape(() => f.descriptor.assertWritable!(f.gestor, f.alvoFora.id)), esperado404);
    assert.deepEqual(await errorShape(() => f.descriptor.assertWritable!(f.gestor, randomUUID())), esperado404);
  } finally {
    f.coreMod.coreSaasService.reset();
  }
});

test("T-ANX-08b · CA-11: administrador da organização inteira grava e apaga para qualquer pessoa", async () => {
  const f = await identidadeFixture(fixedReach(orgScope(), new Map()));
  try {
    await f.descriptor.assertWritable!(f.gestor, f.alvoFora.id); // resolve sem erro: a organização inteira gere
    await f.descriptor.assertWritable!(f.gestor, f.gestor.userId); // inclusive a si mesma (organizationWide antes do sameUser)
    const { configureAttachmentScannerForTests, resetAttachmentScannerForTests } = await import("../src/modules/attachments/attachment.storage.js");
    const { FakeEvidenceScanner } = await import("../src/modules/evidence/evidence-storage.js");
    const { PNG_BYTES, uploadFile } = await import("./helpers/upload-fixtures.js");
    configureAttachmentScannerForTests(new FakeEvidenceScanner({ status: "clean" }));
    try {
      const criado = await f.service.createUploadedAttachment(f.gestor, "user_term_identity", f.alvoFora.id, {
        entityType: "user_term_identity",
        entityId: f.alvoFora.id,
        documentType: "signature",
        file: uploadFile(PNG_BYTES, "assinatura.png", "image/png"),
      });
      assert.equal(criado.status, "stored");
      const removido = await f.service.deleteAttachment(f.gestor, criado.id);
      assert.ok(removido.purgeRequestedAt);
      assert.equal(removido.deletedAt, undefined);
    } finally {
      resetAttachmentScannerForTests();
    }
  } finally {
    f.coreMod.coreSaasService.reset();
  }
});

test("T-ANX-09 · CA-13: pessoa sem alcance gravado lê a própria assinatura — a emissão de termos não muda", async () => {
  const f = await identidadeFixture(fixedReach(emptyScope(), new Map()));
  try {
    // A emissão lista a imagem do PRÓPRIO ator (resolveDefaultResponsibleAgentIdentity, impound.document.service.ts):
    // sameUser por isSamePerson, independente de alcance. Vermelho-controle: M-ANX-13.
    assert.deepEqual(await f.descriptor.get(f.leitor, f.leitor.userId), { id: f.leitor.userId });
    const anexoSelf = await f.repository.createAttachment({ tenantId: f.tenant.id, entityType: "user_term_identity", entityId: f.leitor.userId, fileUrl: "internal://fixture", status: "pending_review" });
    assert.ok(anexoSelf);
    const lista = await f.service.listAttachments(f.leitor, "user_term_identity", f.leitor.userId);
    assert.deepEqual(lista.map((item) => item.id), [anexoSelf.id]);
    // alcance vazio não vê mais ninguém: o mesmo undefined do inexistente
    assert.equal(await f.descriptor.get(f.leitor, f.alvoDentro.id), undefined);
  } finally {
    f.coreMod.coreSaasService.reset();
  }
});

test("T-ANX-10 · CA-10: erro na leitura do alcance sobe e nunca vira acesso", async () => {
  const failure = new Error("alcance indisponível");
  const f = await identidadeFixture(async () => {
    throw failure;
  });
  try {
    const anexo = await f.repository.createAttachment({ tenantId: f.tenant.id, entityType: "user_term_identity", entityId: f.alvoDentro.id, fileUrl: "internal://fixture", status: "pending_review" });
    assert.ok(anexo);
    await assert.rejects(() => f.descriptor.get(f.leitor, f.alvoDentro.id), (error: unknown) => error === failure);
    await assert.rejects(() => f.service.getAttachmentDownload(f.leitor, anexo.id), (error: unknown) => error === failure);
    await assert.rejects(() => f.descriptor.assertWritable!(f.gestor, f.alvoDentro.id), (error: unknown) => error === failure);
    assert.ok(await f.repository.findById(f.tenant.id, anexo.id), "a linha segue intacta");
  } finally {
    f.coreMod.coreSaasService.reset();
  }
});
