import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";

import { toPayoutRuleViewDto } from "../src/modules/payouts/payout.dto.js";
import { RlsPrismaPayoutRepository } from "../src/modules/payouts/payout-prisma.repository.js";
import { InMemoryPayoutRepository } from "../src/modules/payouts/payout.repository.js";
import { PayoutService } from "../src/modules/payouts/payout.service.js";

const organizationScope = { async listByUserForTenant() { return [{ scope_type: "ORGANIZATION" as const }]; } };
const now = new Date("2026-12-29T12:00:00Z");
const effectiveFrom = "2026-01-01T00:00:00Z";
const refused = { statusCode: 409, reason: "payout_rule_history_not_confirmable" };

async function yardWithActiveRule() {
  const repository = new InMemoryPayoutRepository();
  const service = new PayoutService(repository, () => now, organizationScope);
  const user = { tenantId: randomUUID(), userId: randomUUID() };
  const yardId = randomUUID();
  const recipient = await service.createRecipient(user, { yardId, displayName: "Recebedor sintético", effectiveFrom, paymentAccountRef: "conta-sintetica" });
  await service.confirmRecipientAccount(user, recipient.id);
  const base = { yardId, recipientId: recipient.id, scope: "YARD" as const, percentage: "10", reason: "sintético" };
  const historical = (extra: Record<string, unknown> = {}) =>
    repository.createDraftRule({ ...base, ...extra, tenantId: user.tenantId, actorId: user.userId, occurredAt: now });
  const manual = await service.createDraftRule(user, { ...base, effectiveFrom });
  const active = await service.activateDraftRule(user, manual.id, { reason: "primeira regra" });
  return { repository, service, user, yardId, base, historical, active };
}

test("T-F3-DB-06 · rascunho histórico não substitui a regra em vigor, chegue antes ou depois dela", async () => {
  const h = await yardWithActiveRule();
  const late = await h.historical();
  const before = h.repository.listRules(h.user.tenantId).map((rule) => ({ ...rule }));
  for (const expectedActiveRuleId of [undefined, h.active.id]) {
    await assert.rejects(h.service.activateDraftRule(h.user, late.id, { reason: "confirmação", effectiveFrom, expectedActiveRuleId }), refused);
  }
  assert.deepEqual(h.repository.listRules(h.user.tenantId), before, "a recusa vem antes de toda escrita");
});

test("CA-Y5-ER5 · o histórico fica na lista de pendências com o motivo, por escopo", async () => {
  const h = await yardWithActiveRule();
  const sameScope = await h.historical();
  const item = await h.historical({ scope: "YARD_ITEM", yardPriceSheetId: randomUUID(), priceSheetItemId: randomUUID() });
  const pending = new Map((await h.service.listDraftRulesMissingVigency(h.user, h.yardId)).map(toPayoutRuleViewDto).map((rule) => [rule.id, rule]));
  assert.deepEqual([pending.get(sameScope.id)?.pendingReason, pending.get(sameScope.id)?.confirmable], ["active_rule_exists", false]);
  assert.deepEqual([pending.get(item.id)?.pendingReason, pending.get(item.id)?.confirmable], ["awaiting_confirmation", true]);
  assert.equal((await h.service.activateDraftRule(h.user, item.id, { reason: "primeira do item", effectiveFrom })).status, "ACTIVE");
  assert.equal((await h.service.getActiveRule(h.user, { yardId: h.yardId, scope: "YARD" }))?.id, h.active.id);
});

test("CA-Y5-ER5 · regra nova, criada aqui, continua trocando a que está em vigor", async () => {
  const h = await yardWithActiveRule();
  const draft = await h.service.createDraftRule(h.user, { ...h.base, percentage: "20", effectiveFrom });
  const replaced = await h.service.activateDraftRule(h.user, draft.id, { reason: "troca", expectedActiveRuleId: h.active.id });
  assert.deepEqual([replaced.version, replaced.supersedesRuleId], [2, h.active.id]);
});

test("CA-Y5-ER5 · no banco, o vínculo de origem basta para recusar mesmo com a vigência preenchida", async () => {
  const tenantId = randomUUID(), actorId = randomUUID(), yardId = randomUUID();
  const row = (status: string, version: number) => ({
    id: randomUUID(), tenant_id: tenantId, yard_id: yardId, scope: "YARD", yard_price_sheet_id: null, price_sheet_item_id: null,
    profile_id: null, recipient_id: randomUUID(), percentage: { toFixed: () => "10.000000" }, status, version, supersedes_rule_id: null,
    reason: "sintético", confirmed_by: null, confirmed_at: null, effective_from: now, effective_to: null,
    created_by: actorId, updated_by: actorId, created_at: now, updated_at: now,
  });
  const draft = row("DRAFT", 0), active = row("ACTIVE", 1);
  const origins: unknown[] = [];
  let reads = 0;
  const write = async () => assert.fail("nenhuma escrita antes da recusa");
  const tx = {
    $executeRaw: async () => 1,
    $queryRaw: async () => (reads++ === 0 ? [draft] : [active]),
    legacyRecordMap: { findFirst: async ({ where }: { where: unknown }) => { origins.push(where); return { id: randomUUID() }; } },
    payoutRule: { update: write, create: write },
    auditLog: { create: write },
  };
  const repository = new RlsPrismaPayoutRepository({ $transaction: (work: (client: unknown) => unknown) => work(tx) } as never);
  await assert.rejects(repository.activateDraftRule({ tenantId, draftRuleId: draft.id, actorId, reason: "confirmação",
    expectedActiveRuleId: active.id, now: () => now }), refused);
  assert.deepEqual(origins, [{ tenant_id: tenantId, target_model: "PayoutRule", target_id: draft.id }]);
});
