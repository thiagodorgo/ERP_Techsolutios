const organizationScope = { async listByUserForTenant() { return [{ scope_type: "ORGANIZATION" }]; } };
import assert from "node:assert/strict";
import test from "node:test";

import { randomUUID } from "node:crypto";

import { PrismaLegacyImportRepository } from "../src/modules/legacy-import/legacy-import-prisma.repository.js";
import { InMemoryPayoutRepository } from "../src/modules/payouts/payout.repository.js";
import { PayoutService } from "../src/modules/payouts/payout.service.js";
import { PayoutError } from "../src/modules/payouts/payout.types.js";
import { parseActivationBody, parseRuleBody } from "../src/modules/payouts/payout.validators.js";
import { toPayoutRuleViewDto } from "../src/modules/payouts/payout.dto.js";
import { getMemoryUserAccessScopeStoreForTests } from "../src/modules/core-saas/services/user-access-scope.service.js";

const tenantA = randomUUID();
const tenantB = randomUUID();
const yardA = randomUUID();
const yardB = randomUUID();
const userA = randomUUID();
const actorA = { tenantId: tenantA, userId: userA };
const actorB = { tenantId: tenantB, userId: randomUUID() };
test.before(async () => {
  const store = getMemoryUserAccessScopeStoreForTests();
  for (const actor of [actorA, actorB]) await store.replace({ tenantId: actor.tenantId, userId: actor.userId, actorUserId: actor.userId, scopes: [{ scopeType: "ORGANIZATION", resourceId: null }] });
});

test("T-19 maquininha não gera DRAFT e PLATFORM_ACCOUNT exige partes", async () => {
  const repository = new InMemoryPayoutRepository();
  const service = new PayoutService(repository, () => new Date("2026-01-01T00:00:00Z"), organizationScope);
  const card = await service.publishYardPayoutProfile(actorA, { yardId: yardA, receiptMode: "CARD_MACHINE_MANUAL", shares: [] });
  await assert.rejects(
    service.createDraftRuleFromProfile(actorA, { yardId: yardA, profileId: card.id, reason: "importação" }),
    (error: unknown) => error instanceof PayoutError && error.reason === "payout_profile_not_platform",
  );
  assert.equal(repository.listRules(tenantA).length, 0);
  await assert.rejects(
    service.publishYardPayoutProfile(actorA, {
      yardId: yardA,
      receiptMode: "CARD_MACHINE_MANUAL",
      shares: [{ recipientId: randomUUID(), percentage: "100" }],
    }),
    (error: unknown) => error instanceof PayoutError && error.reason === "payout_profile_shares_forbidden",
  );
});

test("T-20 perfil de um recebedor gera DRAFT por profileId e ativa sem escalares legados", async () => {
  const repository = new InMemoryPayoutRepository();
  const service = new PayoutService(repository, () => new Date("2026-01-01T00:00:00Z"), organizationScope);
  const recipient = await service.createRecipient(actorA, { effectiveFrom: "2026-01-01T00:00:00Z", yardId: yardA, displayName: "Recebedor A", paymentAccountRef: "conta-sintetica" });
  // Perfil histórico incompleto, anterior à validação de publicação.
  const profile = await repository.publishYardPayoutProfile({
    tenantId: tenantA, actorId: userA, occurredAt: new Date("2026-01-01T00:00:00Z"),
    yardId: yardA,
    receiptMode: "PLATFORM_ACCOUNT",
    shares: [{ recipientId: recipient.id, percentage: "100" }],
  });
  const draft = await service.createDraftRuleFromProfile(actorA, { effectiveFrom: "2026-01-01T00:00:00.000Z", yardId: yardA, profileId: profile.id, reason: "importação" });
  assert.equal(draft.status, "DRAFT");
  assert.equal(draft.profileId, profile.id);
  assert.equal(draft.recipientId, undefined);
  assert.equal(draft.percentage, undefined);
  // E-1155-04: conta não confirmada falha sem escrita; a DRAFT continua DRAFT e nada ACTIVE nasce.
  const recipientsBefore = repository.listRecipients(tenantA).length;
  await assert.rejects(
    service.activateDraftRule(actorA, draft.id, { reason: "confirmação" }),
    (error: unknown) => error instanceof PayoutError && error.statusCode === 422 && error.reason === "recipient_not_eligible",
  );
  assert.deepEqual(
    repository.listRules(tenantA).map((rule) => rule.status),
    ["DRAFT"],
  );
  await service.confirmRecipientAccount(actorA, recipient.id, "conta-opaca-a");
  const active = await service.activateDraftRule(actorA, draft.id, { yardPercentage: "100", reason: "confirmação" });
  assert.equal(active.status, "ACTIVE");
  assert.equal(active.profileId, profile.id);
  assert.equal(active.recipientId, undefined);
  assert.equal(active.percentage, undefined);
  assert.equal(repository.listRecipients(tenantA).length, recipientsBefore);
});

test("B-LEG-M05-10: a regra por perfil sai com as partes e o nome de cada recebedor, sem a conta", async () => {
  const repository = new InMemoryPayoutRepository();
  const service = new PayoutService(repository, () => new Date("2026-01-01T00:00:00Z"), organizationScope);
  const parts = [];
  for (const [displayName, percentage] of [["Recebedor A", "62.5"], ["Recebedor B", "37.5"]]) {
    const recipient = await service.createRecipient(actorA, { effectiveFrom: "2026-01-01T00:00:00Z", yardId: yardA, displayName, paymentAccountRef: "conta-sintetica" });
    await service.confirmRecipientAccount(actorA, recipient.id, "conta-opaca");
    parts.push({ recipientId: recipient.id, percentage });
  }
  const profile = await service.publishYardPayoutProfile(actorA, { yardId: yardA, receiptMode: "PLATFORM_ACCOUNT", shares: parts });
  // Regra importada: o rascunho nasce sem vigência.
  await repository.createDraftRuleFromProfile({ tenantId: tenantA, yardId: yardA, scope: "YARD", profileId: profile.id, reason: "importação", actorId: userA, occurredAt: new Date("2026-01-01T00:00:00Z") });
  const expected = [
    { recipientId: parts[0].recipientId, recipientName: "Recebedor A", percentage: "62.500000" },
    { recipientId: parts[1].recipientId, recipientName: "Recebedor B", percentage: "37.500000" },
  ];
  const [draft] = (await service.listDraftRulesMissingVigency(actorA, yardA)).map(toPayoutRuleViewDto);
  assert.deepEqual(draft.shares, expected);
  assert.doesNotMatch(JSON.stringify(draft), /conta-|tenant/i);
  const activation = { reason: "confirmação", effectiveFrom: "2026-01-01" };
  for (const [yardPercentage, errorReason] of [[undefined, "payout_yard_percentage_required"], ["100.000001", "invalid_percentage"]]) {
    const body = yardPercentage === undefined ? activation : { ...activation, yardPercentage };
    await assert.rejects(service.activateDraftRule(actorA, draft.id, parseActivationBody(body)), { statusCode: 422, reason: errorReason });
    assert.deepEqual(repository.listRules(tenantA).map((rule) => rule.status), ["DRAFT"]);
  }
  const published = await service.activateDraftRule(actorA, draft.id, parseActivationBody({ ...activation, yardPercentage: "80" }));
  assert.equal(published.yardPercentage, "80.000000");
  const replay = await service.activateDraftRule(actorA, draft.id, parseActivationBody({ ...activation, yardPercentage: "80.0" }));
  assert.equal(replay.id, published.id);
  await assert.rejects(service.activateDraftRule(actorA, draft.id, parseActivationBody({ ...activation, yardPercentage: "81" })),
    { statusCode: 409, reason: "payout_yard_percentage_changed" });
  const active = await service.getActiveRule(actorA, { yardId: yardA, scope: "YARD" });
  assert.deepEqual(active && toPayoutRuleViewDto(active).shares, expected);
  assert.equal(active && toPayoutRuleViewDto(active).yardPercentage, "80.000000");
  const profileDraft = { scope: "YARD", profileId: profile.id, ...activation };
  assert.deepEqual(parseRuleBody(profileDraft), profileDraft);
  assert.throws(() => parseRuleBody({ ...profileDraft, percentage: "80" }), { statusCode: 422 });
});

test("T-20 profileId inexistente falha sem DRAFT inventada", async () => {
  const repository = new InMemoryPayoutRepository();
  const service = new PayoutService(repository, () => new Date(), organizationScope);
  await service.createRecipient(actorA, { effectiveFrom: "2026-01-01T00:00:00Z", yardId: yardA, displayName: "Recebedor solto", paymentAccountRef: "conta-sintetica" });
  const recipientsBefore = repository.listRecipients(tenantA).length;
  await assert.rejects(
    service.createDraftRuleFromProfile(actorA, { yardId: yardA, profileId: randomUUID(), reason: "importação" }),
    (error: unknown) => error instanceof PayoutError && error.statusCode === 404 && error.reason === "payout_profile_not_found",
  );
  assert.equal(repository.listRules(tenantA).length, 0);
  assert.equal(repository.listRecipients(tenantA).length, recipientsBefore);
});

test("T-23 memória: perfil da organização B não influencia A", async () => {
  const repository = new InMemoryPayoutRepository();
  const service = new PayoutService(repository, () => new Date(), organizationScope);
  const recipientB = await service.createRecipient(actorB, { effectiveFrom: "2026-01-01T00:00:00Z", yardId: yardB, displayName: "Recebedor B", paymentAccountRef: "conta-sintetica" });
  await service.confirmRecipientAccount(actorB, recipientB.id, "conta-opaca-b");
  await service.publishYardPayoutProfile(actorB, {
    yardId: yardB,
    receiptMode: "PLATFORM_ACCOUNT",
    shares: [{ recipientId: recipientB.id, percentage: "100" }],
  });
  assert.equal(await repository.findActiveYardPayoutProfile(tenantA, yardB), null);
  assert.ok(await repository.findActiveYardPayoutProfile(tenantB, yardB));
});

test("M05-PRAZO: transação expirada não repete mesmo com causa interna de serialização", async () => {
  const timeout = Object.assign(new Error("Transação expirada"), {
    code: "P2028",
    meta: { driverAdapterError: { cause: { originalCode: "40001" } } },
  });
  let attempts = 0;
  const repository = new PrismaLegacyImportRepository({
    $transaction: async () => {
      attempts += 1;
      throw timeout;
    },
  } as never);

  await assert.rejects(repository.projectM05Archive(tenantA, {
    sourceSystem: "synthetic-m05", importBatchId: randomUUID(), inventory: [], rows: {},
  }), (error) => error === timeout);
  assert.equal(attempts, 1);
});

test("M05-PRAZO: falha de serialização do adaptador continua repetível", async () => {
  const conflict = Object.assign(new Error("Conflito de serialização"), {
    code: "P2010",
    meta: { driverAdapterError: { cause: { originalCode: "40001" } } },
  });
  const terminal = new Error("Falha posterior");
  let attempts = 0;
  const repository = new PrismaLegacyImportRepository({
    $transaction: async () => {
      attempts += 1;
      throw attempts === 1 ? conflict : terminal;
    },
  } as never);

  await assert.rejects(repository.projectM05Archive(tenantA, {
    sourceSystem: "synthetic-m05", importBatchId: randomUUID(), inventory: [], rows: {},
  }), (error) => error === terminal);
  assert.equal(attempts, 2);
});
