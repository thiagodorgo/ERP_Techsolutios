import assert from "node:assert/strict";
import test from "node:test";

import { requestJson } from "./helpers/auth-identity-fixture.js";
import { desmontarSessaoReal, montarSessaoReal, novaOrganizacao } from "./helpers/users-seg-desativado-sessao.js";
import { garantirPatioDaOs, novaPessoa } from "./helpers/work-order-yard.js";

const effectiveFrom = "2024-01-01T00:00:00.000Z";
const confirmationReason = "Confirmação da regra selecionada";

// O job pode partir de memory. Esta suíte usa o app e os repositórios reais em PostgreSQL.
process.env.CORE_SAAS_PERSISTENCE = "prisma";
process.env.LOG_LEVEL = "silent";
process.env.JWT_SECRET ||= "dev-only-change-me";

test("T-F3-DB-04: ativação HTTP de rascunho comum de repasse", { timeout: 120_000 }, async (t) => {
  const databaseUrl = process.env.DATABASE_URL;
  assert.ok(databaseUrl, "DATABASE_URL do banco descartável é obrigatória");
  const { withTenantRls } = await import("../src/database/rls.js");
  const h = await montarSessaoReal(databaseUrl);
  try {
    assert.deepEqual(await h.client.$queryRaw<Array<{ rolsuper: boolean; rolbypassrls: boolean }>>`
      SELECT rolsuper, rolbypassrls FROM pg_roles WHERE rolname = current_user
    `, [{ rolsuper: false, rolbypassrls: false }]);

    const { tenantId } = await novaOrganizacao(h, "repasseversao");
    await h.admin.tenant.update({ where: { id: tenantId }, data: { modules: ["patios"] } });
    const { yardId } = await garantirPatioDaOs(h.admin, tenantId);
    const finance = await novaPessoa(h, tenantId, "finance", "empresa");
    const post = (suffix: string, body: Record<string, unknown>) =>
      requestJson(h.baseUrl, `/api/v1/payouts/yards/${yardId}${suffix}`, { method: "POST", headers: finance.headers, body });
    const activate = (draftId: string, expectedActiveRuleId: string | null) =>
      post(`/rules/${draftId}/activate`, { expectedActiveRuleId, reason: confirmationReason });

    async function createRecipient(displayName: string): Promise<string> {
      const response = await post("/recipients", { displayName, effectiveFrom, paymentAccountRef: `sintetica-${displayName}` });
      assert.equal(response.status, 201, JSON.stringify(response.body));
      assert.equal(response.body.status, "PENDING_ACCOUNT");
      assert.ok(typeof response.body.id === "string");
      return response.body.id;
    }

    async function confirmRecipient(recipientId: string): Promise<void> {
      const response = await post(`/recipients/${recipientId}/confirm-account`, {});
      assert.equal(response.status, 200, JSON.stringify(response.body));
      assert.equal(response.body.accountConfirmed, true);
    }

    async function createDraft(recipientId: string, percentage: string): Promise<string> {
      const response = await post("/rules", { scope: "YARD", recipientId, percentage, reason: "Motivo do rascunho", effectiveFrom });
      assert.equal(response.status, 201, JSON.stringify(response.body));
      assert.deepEqual([response.body.status, response.body.version], ["DRAFT", 0]);
      assert.ok(typeof response.body.id === "string");
      return response.body.id;
    }

    const snapshot = () => withTenantRls(h.client, tenantId, async (tx) => ({
      rules: await tx.payoutRule.findMany({ where: { tenant_id: tenantId }, orderBy: { id: "asc" } }),
      recipients: await tx.payoutRecipient.findMany({ where: { tenant_id: tenantId }, orderBy: { id: "asc" } }),
      profiles: await tx.yardPayoutProfile.findMany({ where: { tenant_id: tenantId }, orderBy: { id: "asc" } }),
      shares: await tx.yardPayoutProfileShare.findMany({ where: { tenant_id: tenantId }, orderBy: { id: "asc" } }),
      audit: await tx.auditLog.findMany({ where: { tenant_id: tenantId }, orderBy: { id: "asc" } }),
    }));

    const originalRecipient = await createRecipient("Recebedor vigente");
    await confirmRecipient(originalRecipient);
    const selectedRecipient = await createRecipient("Recebedor da troca");
    await confirmRecipient(selectedRecipient);
    const pendingRecipient = await createRecipient("Conta sem confirmação");

    // As versões são produzidas pela rota, inclusive a v1 com ausência de ACTIVE observada (null).
    const activeIds: string[] = [];
    for (const [index, percentage] of ["10", "20", "30", "40"].entries()) {
      const draftId = await createDraft(originalRecipient, percentage);
      const response = await activate(draftId, activeIds.at(-1) ?? null);
      assert.equal(response.status, 200, JSON.stringify(response.body));
      assert.deepEqual([response.body.status, response.body.version], ["ACTIVE", index + 1]);
      assert.ok(typeof response.body.id === "string");
      assert.notEqual(response.body.id, draftId);
      activeIds.push(response.body.id);
    }
    const [, , v3, v4] = activeIds;
    assert.ok(v3 && v4);

    const staleDraft = await createDraft(originalRecipient, "42");
    const selectedDraft = await createDraft(selectedRecipient, "37.125");
    const ineligibleDraft = await createDraft(pendingRecipient, "50");
    const before = await snapshot();
    assert.deepEqual(before.rules.filter((row) => row.status === "ACTIVE").map((row) => [row.id, row.version]), [[v4, 4]]);
    assert.deepEqual(before.rules.filter((row) => row.id === v3).map((row) => [row.status, row.version]), [["ARCHIVED", 3]]);
    assert.deepEqual(before.recipients.filter((row) => row.id === pendingRecipient).map((row) => [row.status, row.account_confirmed_at]), [["PENDING_ACCOUNT", null]]);

    await t.test("v3 observada diante da v4 devolve 409 e preserva o snapshot integral", async () => {
      const denied = await activate(staleDraft, v3);
      assert.deepEqual([denied.status, denied.body.error?.reason], [409, "payout_active_rule_changed"], JSON.stringify(denied.body));
      assert.deepEqual(await snapshot(), before);
    });

    await t.test("v4 observada com conta sem confirmação devolve 422 e preserva o snapshot integral", async () => {
      const denied = await activate(ineligibleDraft, v4);
      assert.deepEqual([denied.status, denied.body.error?.reason], [422, "recipient_not_eligible"], JSON.stringify(denied.body));
      assert.deepEqual(await snapshot(), before);
    });

    await t.test("v4 observada arquiva só o rascunho indicado e cria uma única ACTIVE v5", async () => {
      const response = await activate(selectedDraft, v4);
      assert.equal(response.status, 200, JSON.stringify(response.body));
      const activeId = response.body.id;
      assert.ok(typeof activeId === "string");
      assert.notEqual(activeId, selectedDraft);
      assert.deepEqual([response.body.status, response.body.version, response.body.recipientId], ["ACTIVE", 5, selectedRecipient]);

      const after = await snapshot();
      assert.deepEqual(after.rules.filter((row) => row.status === "ACTIVE").map((row) => ({
        id: row.id, yardId: row.yard_id, scope: row.scope, version: row.version,
        recipientId: row.recipient_id, reason: row.reason, percentage: row.percentage?.toFixed(6),
        supersedes: row.supersedes_rule_id, closedAt: row.effective_to,
      })), [{
        id: activeId, yardId, scope: "YARD", version: 5,
        recipientId: selectedRecipient, reason: confirmationReason, percentage: "37.125000",
        supersedes: v4, closedAt: null,
      }]);
      const archivedDraft = after.rules.find((row) => row.id === selectedDraft);
      assert.ok(archivedDraft);
      assert.deepEqual([archivedDraft.status, archivedDraft.version, archivedDraft.effective_to], ["ARCHIVED", 0, null]);
      assert.deepEqual(after.rules.filter((row) => row.id !== selectedDraft && row.id !== v4 && row.id !== activeId),
        before.rules.filter((row) => row.id !== selectedDraft && row.id !== v4));
      assert.equal(after.rules.length, before.rules.length + 1);
      const previous = after.rules.find((row) => row.id === v4);
      const current = after.rules.find((row) => row.id === activeId);
      assert.equal(previous?.status, "ARCHIVED");
      assert.ok(previous.effective_to && current?.effective_from);
      assert.deepEqual(previous.effective_to, current.effective_from);
      assert.deepEqual(after.recipients, before.recipients);
      assert.equal(after.audit.length, before.audit.length + 1);
      const addedAudit = after.audit.filter((row) => !before.audit.some((prior) => prior.id === row.id));
      assert.deepEqual(addedAudit.map((row) => [row.action, row.entity_id, row.actor_user_id]), [["payout_rule.activate", activeId, finance.userId]]);
    });
    await t.test("T-F3-DB-07: perfil exige percentual do pátio sem escrita no erro e preserva a divisão na confirmação", async () => {
      const [{ PayoutService }, { RlsPrismaPayoutRepository }, { RlsUserAccessScopeRepository }] = await Promise.all([
        import("../src/modules/payouts/payout.service.js"),
        import("../src/modules/payouts/payout-prisma.repository.js"),
        import("../src/modules/core-saas/repositories/user-access-scope.repository.js"),
      ]);
      const service = new PayoutService(new RlsPrismaPayoutRepository(h.client), () => new Date(), new RlsUserAccessScopeRepository(h.client));
      const profile = await service.publishYardPayoutProfile({ tenantId, userId: finance.userId }, {
        yardId, receiptMode: "PLATFORM_ACCOUNT", shares: [
          { recipientId: originalRecipient, percentage: "62.5" },
          { recipientId: selectedRecipient, percentage: "37.5" },
        ],
      });
      const draft = await post("/rules", { scope: "YARD", profileId: profile.id, effectiveFrom, reason: confirmationReason });
      assert.equal(draft.status, 201, JSON.stringify(draft.body));
      const beforeProfile = await snapshot();
      const previous = beforeProfile.rules.find((row) => row.status === "ACTIVE")!;
      const input = { reason: confirmationReason, expectedActiveRuleId: previous.id };
      for (const yardPercentage of [undefined, "100.000001", "-1"]) {
        const refused = await post(`/rules/${draft.body.id}/activate`, { ...input, ...(yardPercentage === undefined ? {} : { yardPercentage }) });
        assert.equal(refused.status, 422, JSON.stringify(refused.body));
        assert.equal(refused.body.error?.reason, yardPercentage === undefined ? "payout_yard_percentage_required" : "invalid_percentage");
        assert.deepEqual(await snapshot(), beforeProfile);
      }
      const body = { ...input, yardPercentage: "0" };
      const confirmed = await post(`/rules/${draft.body.id}/activate`, body);
      assert.equal(confirmed.status, 200, JSON.stringify(confirmed.body));
      assert.equal(confirmed.body.yardPercentage, "0.000000");
      const after = await snapshot();
      assert.equal(after.rules.filter((row) => row.status === "ACTIVE").length, 1);
      assert.equal(after.rules.length, beforeProfile.rules.length + 1);
      assert.equal(after.audit.length, beforeProfile.audit.length + 1);
      assert.deepEqual(after.profiles, beforeProfile.profiles);
      assert.deepEqual(after.shares, beforeProfile.shares);
      assert.deepEqual(after.recipients, beforeProfile.recipients);
      const active = await requestJson(h.baseUrl, `/api/v1/payouts/yards/${yardId}/rules?scope=YARD`, { headers: finance.headers });
      assert.deepEqual(active.body.shares.map((part: { recipientId: string; percentage: string }) => [part.recipientId, part.percentage]), [
        [originalRecipient, "62.500000"], [selectedRecipient, "37.500000"],
      ]);
      assert.deepEqual(await post(`/rules/${draft.body.id}/activate`, body), confirmed);
      assert.deepEqual(await snapshot(), after, "reenvio não cria versão nem auditoria adicional");
    });
  } finally {
    await desmontarSessaoReal(h);
  }
});
