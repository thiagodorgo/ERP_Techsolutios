import { getMemoryUserAccessScopeStoreForTests } from "../src/modules/core-saas/services/user-access-scope.service.js";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";

import {
  InMemoryPayoutRepository,
  PayoutService,
} from "../src/modules/payouts/index.js";

const organizationScope = { async listByUserForTenant() { return [{ scope_type: "ORGANIZATION" }]; } };

const actor = (tenantId: string) => ({ tenantId, userId: randomUUID() });

test("T-01: DRAFT confirmado por pátio preserva zero ACTIVE e ausência continua ausente", async () => {
  const repository = new InMemoryPayoutRepository();
  const service = new PayoutService(
    repository,
    () => new Date("2026-12-11T12:00:00.000Z"),
    organizationScope,
  );
  const tenantId = randomUUID();
  const yardId = randomUUID();
  const user = actor(tenantId);
  await getMemoryUserAccessScopeStoreForTests().replace({ tenantId, userId: user.userId, actorUserId: user.userId, scopes: [{ scopeType: "ORGANIZATION", resourceId: null }] });

  const recipient = await service.createRecipient(user, { effectiveFrom: "2026-01-01T00:00:00Z",
    yardId,
    displayName: "Pátio sintético",
    paymentAccountRef: "acct_synthetic_01",
  });
  const draft = await service.createDraftRule(user, {
    effectiveFrom: "2026-01-01T00:00:00.000Z",
    yardId,
    scope: "YARD",
    recipientId: recipient.id,
    percentage: "0",
    reason: "Cadastro inicial sintético",
  });

  assert.equal(draft.status, "DRAFT");
  assert.equal(
    await service.getActiveRule(user, { yardId, scope: "YARD" }),
    null,
  );
  await assert.rejects(
    service.activateDraftRule(user, draft.id, {
      reason: "não pode ativar antes da confirmação",
    }),
    (error: unknown) =>
      typeof error === "object" &&
      error !== null &&
      "reason" in error &&
      (error as { reason?: unknown }).reason === "recipient_not_eligible",
  );

  await service.confirmRecipientAccount(user, recipient.id);
  const active = await service.activateDraftRule(user, draft.id, {
    reason: "Percentual confirmado pelo cliente",
  });
  assert.equal(active.status, "ACTIVE");
  assert.equal(active.percentage, "0.000000");
  assert.equal(active.version, 1);
  assert.equal(
    (await service.getActiveRule(user, { yardId, scope: "YARD" }))?.id,
    active.id,
  );
  assert.equal(
    await service.getActiveRule(user, { yardId: randomUUID(), scope: "YARD" }),
    null,
    "ausência de regra não pode ser convertida em zero",
  );
});

test("T-08: campos mortos do legado não ativam nem importam regra operacional", async () => {
  const repository = new InMemoryPayoutRepository();
  const service = new PayoutService(repository, () => new Date(), organizationScope);
  const tenantId = randomUUID();
  const yardId = randomUUID();
  const user = actor(tenantId);
  await getMemoryUserAccessScopeStoreForTests().replace({ tenantId, userId: user.userId, actorUserId: user.userId, scopes: [{ scopeType: "ORGANIZATION", resourceId: null }] });
  const recipient = await service.createRecipient(user, { effectiveFrom: "2026-01-01T00:00:00Z",
    yardId,
    displayName: "Recebedor sintético",
    paymentAccountRef: "conta-sintetica",
  });

  const draft = await service.createDraftRule(user, {
    effectiveFrom: "2026-01-01T00:00:00.000Z",
    yardId,
    scope: "YARD",
    recipientId: recipient.id,
    percentage: "12.5",
    reason: "Candidato fictício para conferência",
    patio_split: { ps_perc: "99" },
    ips_perc: "88",
  } as never);

  assert.equal(draft.status, "DRAFT");
  assert.equal(draft.percentage, "12.500000");
  assert.equal(
    await service.getActiveRule(user, { yardId, scope: "YARD" }),
    null,
  );
  assert.equal(
    repository.listRules(tenantId).length,
    1,
    "não nasce regra paralela a partir dos campos mortos",
  );
  assert.equal(
    repository.listRules(tenantId)[0]?.status,
    "DRAFT",
    "o que ficou guardado no repositório é só o rascunho",
  );
});

test("T-08 A-05: repositório em memória só ativa rascunho em DRAFT, como o do Prisma", async () => {
  const repository = new InMemoryPayoutRepository();
  let tick = 0;
  const clock = () => new Date(Date.parse("2026-12-11T12:00:00.000Z") + ++tick * 1000);
  const service = new PayoutService(repository, clock, organizationScope);
  const tenantId = randomUUID();
  const yardId = randomUUID();
  const user = actor(tenantId);
  await getMemoryUserAccessScopeStoreForTests().replace({ tenantId, userId: user.userId, actorUserId: user.userId, scopes: [{ scopeType: "ORGANIZATION", resourceId: null }] });
  const recipient = await service.createRecipient(user, { effectiveFrom: "2026-01-01T00:00:00Z",
    yardId,
    displayName: "Recebedor sintético",
    paymentAccountRef: "acct_synthetic_02",
  });
  await service.confirmRecipientAccount(user, recipient.id);
  const draft = await service.createDraftRule(user, {
    effectiveFrom: "2026-01-01T00:00:00.000Z",
    yardId,
    scope: "YARD",
    recipientId: recipient.id,
    percentage: "5",
    reason: "Rascunho sintético",
  });
  const active = await service.activateDraftRule(user, draft.id, {
    reason: "Ativação sintética",
  });
  const before = repository.listRules(tenantId).map((rule) => ({ ...rule }));

  for (const notDraftId of [draft.id, active.id]) {
    const result = await repository.activateDraftRule({
      tenantId,
      draftRuleId: notDraftId,
      reason: "reativar o que não é rascunho",
      actorId: user.userId,
      now: clock,
    });
    assert.equal(result, undefined, `${notDraftId} não é DRAFT e não pode virar versão nova`);
  }
  assert.deepEqual(repository.listRules(tenantId), before, "nada mudou no repositório");
});

test("F18 T-60: DRAFT exige vigência e ativação de DRAFT antigo exige completação", async () => {
  const repository = new InMemoryPayoutRepository();
  const user = { tenantId: randomUUID(), userId: randomUUID() };
  const yardId = randomUUID();
  const now = new Date("2026-12-26T18:00:00Z");
  const effectiveFrom = "2026-12-26T17:00:00Z";
  const service = new PayoutService(repository, () => now, organizationScope);
  const recipient = await service.createRecipient(user, { yardId, displayName: "F18", effectiveFrom, paymentAccountRef: "conta-opaca" });
  await service.confirmRecipientAccount(user, recipient.id);
  const input = { yardId, recipientId: recipient.id, scope: "YARD" as const, percentage: "10", reason: "F18" };
  await assert.rejects(service.createDraftRule(user, input), { statusCode: 422, reason: "payout_rule_vigency_required" });
  await assert.rejects(service.createDraftRule(user, { ...input, effectiveFrom: "inválida" }), { statusCode: 422, reason: "payout_rule_vigency_required" });
  assert.equal(repository.listRules(user.tenantId).length, 0);

  const legacy = await repository.createDraftRule({ ...input, tenantId: user.tenantId, actorId: user.userId, occurredAt: now });
  await repository.createDraftRule({ ...input, yardId: randomUUID(), tenantId: user.tenantId, actorId: user.userId, occurredAt: now });
  assert.deepEqual((await service.listDraftRulesMissingVigency(user, yardId)).map((rule) => rule.id), [legacy.id]);
  await assert.rejects(service.activateDraftRule(user, legacy.id, { reason: "F18" }), { statusCode: 422, reason: "payout_rule_vigency_required" });
  assert.equal((await repository.findRule(user.tenantId, legacy.id))?.status, "DRAFT");
  assert.equal(await service.getActiveRule(user, { yardId, scope: "YARD" }), null);
  const recovered = await service.activateDraftRule(user, legacy.id, { reason: "F18", effectiveFrom });
  assert.equal(recovered.status, "ACTIVE");
  const archivedLegacy = await repository.findRule(user.tenantId, legacy.id);
  assert.equal(archivedLegacy?.status, "ARCHIVED");
  assert.equal(archivedLegacy?.effectiveFrom, undefined, "o conteúdo do rascunho legado é imutável");
  assert.equal(recovered.effectiveFrom?.toISOString(), now.toISOString());

  const draft = await service.createDraftRule(user, { ...input, effectiveFrom });
  assert.equal(draft.effectiveFrom?.toISOString(), new Date(effectiveFrom).toISOString());
  assert.deepEqual(await service.listDraftRulesMissingVigency(user, yardId), []);
  const active = await service.activateDraftRule(user, draft.id, { reason: "F18" });
  assert.equal(active.effectiveFrom?.toISOString(), now.toISOString());

  const future = await service.createDraftRule(user, { ...input, effectiveFrom: "2026-12-27T00:00:00Z" });
  await assert.rejects(service.activateDraftRule(user, future.id, { reason: "F18" }),
    { statusCode: 422, reason: "payout_rule_vigency_not_started" });
  assert.equal((await repository.findRule(user.tenantId, future.id))?.status, "DRAFT");
  assert.equal((await service.getActiveRule(user, { yardId, scope: "YARD" }))?.id, active.id);
});
