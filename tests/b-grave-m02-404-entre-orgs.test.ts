import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";

import type { AttachmentActorContext } from "../src/modules/attachments/attachment.types.js";
import type { User } from "../src/modules/core-saas/types/core-saas.types.js";

// B-GRAVE-M02-404-ENTRE-ORGS — usuário de OUTRA organização tem de responder exatamente como um id
// sem cadastro. Enquanto a primitiva devolveu 403 tenant_access_denied para o alvo alheio e 404
// user_not_found para o id sem cadastro, o PAR de respostas distintas foi um oráculo de existência
// entre organizações. Estes testes exercitam a cadeia REAL do modo memória (singleton → CoreSaasRegistry
// .getUserForTenant → descriptor user_term_identity → AttachmentService), sem resolvedor dublê.

process.env.CORE_SAAS_PERSISTENCE = "memory";
process.env.LOG_LEVEL = "silent";

type ErrorShape = {
  readonly name: string;
  readonly statusCode: number;
  readonly code: string;
  readonly reason: string;
  readonly message: string;
};

// Compara a FORMA INTEIRA do erro (status/code/reason/mensagem), não só o status: é o que prova que
// não sobrou 1 bit de oráculo (R3 do plano).
function shapeOf(error: unknown): ErrorShape {
  assert.equal(typeof error, "object", `esperava um erro, veio ${String(error)}`);
  assert.notEqual(error, null);
  const candidate = error as Partial<ErrorShape>;
  return {
    name: String(candidate.name),
    statusCode: Number(candidate.statusCode),
    code: String(candidate.code),
    reason: String(candidate.reason),
    message: String(candidate.message),
  };
}

async function captureError(run: () => Promise<unknown>): Promise<ErrorShape> {
  try {
    await run();
  } catch (error) {
    return shapeOf(error);
  }
  return assert.fail("a chamada deveria ter rejeitado, mas resolveu");
}

// O modo memória gera id `usr_000001` (`nextId`), que NÃO é UUID: `parseRequiredUuid` barraria
// `listAttachments` com 422 ANTES da checagem de posse, e a cadeia real do anexo nunca seria
// exercitada. Em produção (modo Prisma) o id do usuário É um UUID. Semear pelo store real com id
// UUID mantém o modo memória fiel ao contrato de produção e faz a chamada chegar ao assertOwnership.
function seedUser(store: { saveUser(user: User): User }, tenantId: string, email: string): User {
  const user: User = {
    id: randomUUID(),
    tenantId,
    name: `Agente de ${email}`,
    email,
    roles: ["manager"],
    branchIds: [],
    teams: [],
    status: "active",
    createdAt: new Date(),
  };
  return store.saveUser(user);
}

function actorOf(tenantId: string, userId: string): AttachmentActorContext {
  return { tenantId, userId, roles: ["manager"], permissions: ["release:process"] };
}

async function setup() {
  const [coreMod, resolverMod, serviceMod, typesMod] = await Promise.all([
    import("../src/modules/core-saas/index.js"),
    import("../src/modules/attachments/attachment-entity-resolver.js"),
    import("../src/modules/attachments/attachment.service.js"),
    import("../src/modules/attachments/attachment.types.js"),
  ]);

  coreMod.coreSaasService.reset();
  serviceMod.resetAttachmentRuntimeForTests();
  resolverMod.resetAttachmentEntityResolverForTests();

  const suffix = `${Date.now()}-${Math.random().toString(16).slice(2)}`;
  const tenantA = coreMod.coreSaasService.createTenant({ name: `Organizacao A ${suffix}`, modules: ["operacao"] });
  const tenantB = coreMod.coreSaasService.createTenant({ name: `Organizacao B ${suffix}`, modules: ["operacao"] });
  const userA = seedUser(coreMod.coreSaasStore, tenantA.id, `agente-a-${suffix}@example.com`);
  const userB = seedUser(coreMod.coreSaasStore, tenantB.id, `agente-b-${suffix}@example.com`);

  const resolver = resolverMod.createDefaultAttachmentEntityResolver();
  const attachmentService = await serviceMod.createDefaultAttachmentService();
  const descriptor = resolver.descriptorFor(typesMod.USER_TERM_IDENTITY_ENTITY_TYPE);
  assert.ok(descriptor, "o descriptor real de user_term_identity tem de existir");

  return {
    coreMod,
    typesMod,
    descriptor: descriptor!,
    attachmentService,
    entityType: typesMod.USER_TERM_IDENTITY_ENTITY_TYPE,
    tenantA,
    tenantB,
    userA,
    userB,
    actorA: actorOf(tenantA.id, userA.id),
  };
}

test("B-GRAVE-M02-404: getUserForTenant mascara usuario de outra organizacao com 404 identico ao de id sem cadastro", async () => {
  const fixture = await setup();
  try {
    const { createCoreSaasService } = fixture.coreMod;
    const service = await createCoreSaasService();
    const unknownId = randomUUID();

    const crossTenant = await captureError(() => service.getUserForTenant(fixture.userB.id, fixture.tenantA.id));
    const missing = await captureError(() => service.getUserForTenant(unknownId, fixture.tenantA.id));

    assert.deepEqual(crossTenant, {
      name: "CoreSaasError",
      statusCode: 404,
      code: "NOT_FOUND",
      reason: "user_not_found",
      message: `User not found: ${fixture.userB.id}`,
    });
    // Mesma forma inteira; a única diferença é o id que o próprio chamador forneceu — sem oráculo.
    assert.deepEqual(missing, { ...crossTenant, message: `User not found: ${unknownId}` });
    assert.equal(missing.statusCode, crossTenant.statusCode);
    assert.equal(missing.code, crossTenant.code);
    assert.equal(missing.reason, crossTenant.reason);
  } finally {
    fixture.coreMod.coreSaasService.reset();
  }
});

test("B-GRAVE-M02-404: descriptor real user_term_identity devolve undefined para usuario de outra organizacao", async () => {
  const fixture = await setup();
  try {
    assert.equal(fixture.descriptor.permRead, "release:process");
    assert.equal(fixture.descriptor.permCreate, "users.manage");
    assert.equal(fixture.descriptor.permUpdate, "users.manage");

    assert.equal(await fixture.descriptor.get(fixture.actorA, fixture.userB.id), undefined);
    assert.equal(await fixture.descriptor.get(fixture.actorA, randomUUID()), undefined);
  } finally {
    fixture.coreMod.coreSaasService.reset();
  }
});

test("B-GRAVE-M02-404: AttachmentService real da 404 entity_not_found para usuario de outra organizacao", async () => {
  const fixture = await setup();
  try {
    const unknownId = randomUUID();
    const crossTenant = await captureError(() =>
      fixture.attachmentService.listAttachments(fixture.actorA, fixture.entityType, fixture.userB.id),
    );
    const missing = await captureError(() =>
      fixture.attachmentService.listAttachments(fixture.actorA, fixture.entityType, unknownId),
    );

    assert.deepEqual(crossTenant, {
      name: "AttachmentError",
      statusCode: 404,
      code: "ATTACHMENT_ENTITY_NOT_FOUND",
      reason: "entity_not_found",
      message: "The target entity was not found.",
    });
    assert.deepEqual(missing, crossTenant);
  } finally {
    fixture.coreMod.coreSaasService.reset();
  }
});

test("B-GRAVE-M02-404: usuario da propria organizacao continua resolvendo", async () => {
  const fixture = await setup();
  try {
    assert.deepEqual(await fixture.descriptor.get(fixture.actorA, fixture.userA.id), { id: fixture.userA.id });
    assert.deepEqual(await fixture.attachmentService.listAttachments(fixture.actorA, fixture.entityType, fixture.userA.id), []);

    const resolved = await fixture.coreMod.createCoreSaasService();
    assert.equal((await resolved.getUserForTenant(fixture.userA.id, fixture.tenantA.id)).id, fixture.userA.id);
  } finally {
    fixture.coreMod.coreSaasService.reset();
  }
});
