import assert from "node:assert/strict";
import test from "node:test";
import { randomUUID } from "node:crypto";
import { InMemoryPayoutRepository, PayoutService } from "../src/modules/payouts/index.js";

test("T-19: escopo de pátio impede cadastro em outro pátio", async () => {
  const tenantId = randomUUID();
  const yardId = randomUUID();
  const otherYardId = randomUUID();
  const actor = { tenantId, userId: randomUUID() };
  const reader = { async listByUserForTenant() { return [{ scope_type: "YARD", yard_id: yardId }]; } };
  const repository = new InMemoryPayoutRepository();

  const service = new PayoutService(repository, () => new Date(), reader);
  const allowed = await service.createRecipient(actor, { effectiveFrom: "2026-01-01T00:00:00.000Z", yardId, displayName: "Recebedor", paymentAccountRef: "conta-sintetica" });
  assert.equal(allowed.yardId, yardId);
  assert.equal(allowed.tenantId, tenantId);
  assert.equal(allowed.displayName, "Recebedor");
  assert.equal(allowed.status, "PENDING_ACCOUNT");
  await assert.rejects(
    service.createRecipient(actor, { effectiveFrom: "2026-01-01T00:00:00.000Z", yardId: otherYardId, displayName: "Outro" }),
    (error: unknown) => typeof error === "object" && error !== null && "statusCode" in error && error.statusCode === 404,
  );
});

test("T-19: confirmação de conta respeita escopo do pátio", async () => {
  const tenantId = randomUUID();
  const allowedYard = randomUUID();
  const otherYard = randomUUID();
  const actor = { tenantId, userId: randomUUID() };
  const reader = { async listByUserForTenant() { return [{ scope_type: "YARD", yard_id: allowedYard }]; } };
  const repository = new InMemoryPayoutRepository();
  const recipient = await repository.createRecipient({ tenantId, yardId: otherYard, displayName: "Outro", actorId: actor.userId, occurredAt: new Date() });
  const service = new PayoutService(repository, () => new Date(), reader);
  await assert.rejects(service.confirmRecipientAccount(actor, recipient.id, "conta"), (error: unknown) =>
    typeof error === "object" && error !== null && "statusCode" in error && error.statusCode === 404);
  assert.equal((await repository.findRecipient(tenantId, recipient.id))?.status, "PENDING_ACCOUNT");
});

test("T-19: ativação de regra respeita escopo do pátio", async () => {
  const tenantId = randomUUID();
  const yardId = randomUUID();
  const actor = { tenantId, userId: randomUUID() };
  const reader = { async listByUserForTenant() { return [{ scope_type: "YARD", yard_id: randomUUID() }]; } };
  const repository = new InMemoryPayoutRepository();
  const recipient = await repository.createRecipient({ tenantId, yardId, displayName: "Recebedor", paymentAccountRef: "conta", actorId: actor.userId, occurredAt: new Date() });
  await repository.confirmRecipientAccount(tenantId, recipient.id, "conta", actor.userId, new Date());
  const draft = await repository.createDraftRule({ tenantId, yardId, scope: "YARD", recipientId: recipient.id, percentage: "10.000000", reason: "Teste", actorId: actor.userId, occurredAt: new Date() });
  const service = new PayoutService(repository, () => new Date(), reader);
  await assert.rejects(service.activateDraftRule(actor, draft.id, { reason: "Teste" }), (error: unknown) =>
    typeof error === "object" && error !== null && "statusCode" in error && error.statusCode === 404);
  assert.equal((await repository.findRule(tenantId, draft.id))?.status, "DRAFT");
});

test("T-19: criação de regra por perfil respeita escopo do pátio", async () => {
  const tenantId = randomUUID();
  const yardId = randomUUID();
  const actor = { tenantId, userId: randomUUID() };
  const reader = { async listByUserForTenant() { return [{ scope_type: "YARD", yard_id: randomUUID() }]; } };
  const repository = new InMemoryPayoutRepository();
  const profile = await repository.publishYardPayoutProfile({ tenantId, yardId, receiptMode: "PLATFORM_ACCOUNT", shares: [{ recipientId: randomUUID(), percentage: "100" }], actorId: actor.userId, occurredAt: new Date() });
  const service = new PayoutService(repository, () => new Date(), reader);
  await assert.rejects(service.createDraftRuleFromProfile(actor, { yardId, profileId: profile.id, reason: "Teste" }), (error: unknown) =>
    typeof error === "object" && error !== null && "statusCode" in error && error.statusCode === 404);
  assert.equal(repository.listRules(tenantId).length, 0);
});

test("T-19: publicação de perfil respeita escopo do pátio", async () => {
  const tenantId = randomUUID();
  const yardId = randomUUID();
  const actor = { tenantId, userId: randomUUID() };
  const reader = { async listByUserForTenant() { return [{ scope_type: "YARD", yard_id: randomUUID() }]; } };
  const repository = new InMemoryPayoutRepository();
  const service = new PayoutService(repository, () => new Date(), reader);
  await assert.rejects(service.publishYardPayoutProfile(actor, { yardId, receiptMode: "CARD_MACHINE_MANUAL", shares: [] }), (error: unknown) =>
    typeof error === "object" && error !== null && "statusCode" in error && error.statusCode === 404);
  assert.equal(await repository.findActiveYardPayoutProfile(tenantId, yardId), null);
});

test("T-19: leitura de regra respeita escopo do pátio", async () => {
  const tenantId = randomUUID();
  const yardId = randomUUID();
  const actor = { tenantId, userId: randomUUID() };
  const reader = { async listByUserForTenant() { return [{ scope_type: "YARD", yard_id: randomUUID() }]; } };
  const service = new PayoutService(new InMemoryPayoutRepository(), () => new Date(), reader);
  await assert.rejects(service.getActiveRule(actor, { yardId, scope: "YARD" }), (error: unknown) =>
    typeof error === "object" && error !== null && "statusCode" in error && error.statusCode === 404);
});

test("T-19: fábrica Prisma usa leitor persistido de escopo", async () => {
  const { readFile } = await import("node:fs/promises");
  const source = await readFile(new URL("../src/modules/payouts/index.ts", import.meta.url), "utf8");
  assert.match(source, /createPrismaPayoutService/);
  assert.match(source, /new RlsUserAccessScopeRepository\(prisma\)/);
});

test("T-19: ator sem concessão não publica perfil", async () => {
  const tenantId = randomUUID();
  const yardId = randomUUID();
  const actor = { tenantId, userId: randomUUID() };
  const repository = new InMemoryPayoutRepository();
  const service = new PayoutService(repository, () => new Date(), { async listByUserForTenant() { return []; } });
  await assert.rejects(service.publishYardPayoutProfile(actor, { yardId, receiptMode: "CARD_MACHINE_MANUAL", shares: [] }), (error: unknown) =>
    typeof error === "object" && error !== null && "reason" in error && error.reason === "not_found");
  assert.equal(await repository.findActiveYardPayoutProfile(tenantId, yardId), null);
});

test("T-07: Q14-A concede repasse aos papéis tenant aprovados", async () => {
  const { getRolePermissions } = await import("../src/modules/core-saas/permissions/catalog.js");
  const expected = {
    super_admin: [], platform_admin: [],
    tenant_admin: ["payouts:read", "payouts:manage_rules"],
    finance: ["payouts:read", "payouts:manage_rules"],
    manager: ["payouts:read"],
    auditor: ["payouts:read"],
    operator: [], inventory: [], field_technician: [], support: [],
  } as const;
  for (const [role, permissions] of Object.entries(expected)) {
    const actual: readonly string[] = getRolePermissions(role as keyof typeof expected);
    assert.deepEqual(actual.filter((key) => key === "payouts:read" || key === "payouts:manage_rules").sort(), [...permissions].sort(), role);
  }
});

test("T-19 HTTP: erro de escopo do serviço conserva 404 opaco no serializador comum", async () => {
  const { sendRouteError } = await import("../src/modules/core-saas/routes/http.js");
  const actor = { tenantId: randomUUID(), userId: randomUUID() };
  const service = new PayoutService(new InMemoryPayoutRepository(), () => new Date(), {
    async listByUserForTenant() { return [{ scope_type: "YARD", yard_id: randomUUID() }]; },
  });
  const error = await service.createRecipient(actor, { effectiveFrom: "2026-01-01T00:00:00.000Z", yardId: randomUUID(), displayName: "Outro" }).then(() => null, (e: unknown) => e);
  assert.ok(error, "o serviço deve recusar o pátio fora do escopo");
  let status = 0;
  let body: unknown;
  const response = { status(code: number) { status = code; return this; }, json(value: unknown) { body = value; return this; } };
  sendRouteError(response as never, error);
  assert.equal(status, 404);
  assert.deepEqual(body, { error: { code: "NOT_FOUND", reason: "not_found", message: "Payout resource was not found." } });
});

test("T-12 HTTP: erro de percentual conserva 422 e não expõe o percentual de entrada", async () => {
  const { sendRouteError } = await import("../src/modules/core-saas/routes/http.js");
  const actor = { tenantId: randomUUID(), userId: randomUUID() };
  const yardId = randomUUID();
  const service = new PayoutService(new InMemoryPayoutRepository(), () => new Date(), {
    async listByUserForTenant() { return [{ scope_type: "ORGANIZATION" }]; },
  });
  const recipient = await service.createRecipient(actor, { effectiveFrom: "2026-01-01T00:00:00.000Z", yardId, displayName: "Recebedor", paymentAccountRef: "conta-sintetica" });
  const error = await service.createDraftRule(actor, { effectiveFrom: "2026-01-01T00:00:00.000Z", yardId, scope: "YARD", recipientId: recipient.id, percentage: "segredo", reason: "teste" }).then(() => null, (e: unknown) => e);
  assert.ok(error);
  let status = 0;
  let body: unknown;
  const response = { status(code: number) { status = code; return this; }, json(value: unknown) { body = value; return this; } };
  sendRouteError(response as never, error);
  assert.equal(status, 422);
  assert.deepEqual(body, { error: { code: "UNPROCESSABLE_ENTITY", reason: "invalid_percentage", message: "Percentage must be an exact decimal from 0 to 100." } });
});

test("T-19: listagem de recebedores é filtrada por organização e pátio", async () => {
  const tenantId = randomUUID();
  const yardId = randomUUID();
  const otherYard = randomUUID();
  const actor = { tenantId, userId: randomUUID() };
  const repo = new InMemoryPayoutRepository();
  const add = (t: string, y: string, name: string) => repo.createRecipient({ tenantId: t, yardId: y, displayName: name, actorId: actor.userId, occurredAt: new Date() });
  const visible = await add(tenantId, yardId, "Visível");
  await add(tenantId, otherYard, "Outro pátio");
  await add(randomUUID(), yardId, "Outra organização");
  const service = new PayoutService(repo, () => new Date(), { async listByUserForTenant() { return [{ scope_type: "YARD", yard_id: yardId }]; } });
  const result = await service.listRecipients(actor, yardId);
  assert.deepEqual(result.map((row) => row.id), [visible.id]);
  await assert.rejects(service.listRecipients(actor, otherYard), (error: unknown) =>
    typeof error === "object" && error !== null && "statusCode" in error && error.statusCode === 404);
});

test("T-19: confirmação não usa recebedor de outro pátio do mesmo tenant", async () => {
  const actor = { tenantId: randomUUID(), userId: randomUUID() };
  const yardId = randomUUID();
  const otherYard = randomUUID();
  const repo = new InMemoryPayoutRepository();
  const service = new PayoutService(repo, () => new Date(), { async listByUserForTenant() { return [{ scope_type: "ORGANIZATION" }]; } });
  const recipient = await service.createRecipient(actor, { effectiveFrom: "2026-01-01T00:00:00.000Z", yardId: otherYard, displayName: "Outro", paymentAccountRef: "conta-sintetica" });
  await assert.rejects(service.confirmRecipientAccountInYard(actor, yardId, recipient.id), (error: unknown) =>
    typeof error === "object" && error !== null && "statusCode" in error && error.statusCode === 404);
  assert.equal((await repo.findRecipient(actor.tenantId, recipient.id))?.status, "PENDING_ACCOUNT");
  assert.equal((await service.confirmRecipientAccountInYard(actor, otherYard, recipient.id)).status, "ACTIVE");
});

test("T-19: ativação não usa rascunho de outro pátio do mesmo tenant", async () => {
  const actor = { tenantId: randomUUID(), userId: randomUUID() };
  const yardId = randomUUID();
  const otherYard = randomUUID();
  const repo = new InMemoryPayoutRepository();
  const service = new PayoutService(repo, () => new Date(), { async listByUserForTenant() { return [{ scope_type: "ORGANIZATION" }]; } });
  const recipient = await service.createRecipient(actor, { effectiveFrom: "2026-01-01T00:00:00.000Z", yardId: otherYard, displayName: "Outro", paymentAccountRef: "conta-sintetica" });
  await service.confirmRecipientAccount(actor, recipient.id);
  const draft = await service.createDraftRule(actor, { effectiveFrom: "2026-01-01T00:00:00.000Z", yardId: otherYard, scope: "YARD", recipientId: recipient.id, percentage: "10", reason: "teste" });
  await assert.rejects(service.activateDraftRuleInYard(actor, yardId, draft.id, { reason: "teste" }), (error: unknown) =>
    typeof error === "object" && error !== null && "statusCode" in error && error.statusCode === 404);
  assert.equal((await repo.findRule(actor.tenantId, draft.id))?.status, "DRAFT");
  assert.equal((await service.activateDraftRuleInYard(actor, otherYard, draft.id, { reason: "teste" })).status, "ACTIVE");
});

test("T-19: confirmação Prisma inclui pátio no predicado de escrita", async () => {
  const { PrismaPayoutRepository } = await import("../src/modules/payouts/payout-prisma.repository.js");
  const tenantId = randomUUID(), yardId = randomUUID(), recipientId = randomUUID();
  let where: unknown;
  const client = { payoutRecipient: { async updateMany(input: { where: unknown }) { where = input.where; return { count: 0 }; } } };
  const repo = new PrismaPayoutRepository(client as never);
  assert.equal(await repo.confirmRecipientAccount(tenantId, recipientId, "conta-sintetica", randomUUID(), new Date(), yardId), undefined);
  assert.deepEqual(where, { tenant_id: tenantId, kind: "YARD", id: recipientId, yard_id: yardId });
});

test("T-19: fábrica de memória usa concessão gravada e compartilha o repositório", async () => {
  const { createMemoryPayoutService } = await import("../src/modules/payouts/index.js");
  const { getMemoryUserAccessScopeStoreForTests } = await import("../src/modules/core-saas/services/user-access-scope.service.js");
  const actor = { tenantId: randomUUID(), userId: randomUUID() };
  const yardId = randomUUID();
  const otherYard = randomUUID();
  await getMemoryUserAccessScopeStoreForTests().replace({ tenantId: actor.tenantId, userId: actor.userId,
    actorUserId: actor.userId, scopes: [{ scopeType: "YARD", resourceId: yardId }] });
  const first = await createMemoryPayoutService();
  const recipient = await first.createRecipient(actor, { effectiveFrom: "2026-01-01T00:00:00.000Z", yardId, displayName: "Recebedor", paymentAccountRef: "conta-sintetica" });
  const second = await createMemoryPayoutService();
  assert.deepEqual((await second.listRecipients(actor, yardId)).map((row) => row.id), [recipient.id]);
  await assert.rejects(second.listRecipients(actor, otherYard), (error: unknown) =>
    typeof error === "object" && error !== null && "statusCode" in error && error.statusCode === 404);
});
