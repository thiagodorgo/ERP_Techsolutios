import assert from "node:assert/strict";
import test from "node:test";

import { requestJson } from "./helpers/auth-identity-fixture.js";
import { TODOS_OS_MODULOS } from "./helpers/san3-18-modulos.js";
import { desmontarSessaoReal, montarSessaoReal, novaOrganizacao, type SessaoRealHarness } from "./helpers/users-seg-desativado-sessao.js";
import { garantirPatioDaOs, novaPessoa } from "./helpers/work-order-yard.js";

process.env.CORE_SAAS_PERSISTENCE = "prisma";
process.env.LOG_LEVEL = "silent";
process.env.JWT_SECRET ||= "dev-only-change-me";

test("T-F3-DB-02: erro afterArchive pela rota reverte a troca inteira", { timeout: 120_000 }, async (t) => {
  const connectionString = process.env.DATABASE_URL;
  assert.ok(connectionString, "DATABASE_URL é obrigatório para T-F3-DB-02");

  const { withTenantRls } = await import("../src/database/rls.js");
  const { RlsUserAccessScopeRepository } = await import("../src/modules/core-saas/repositories/user-access-scope.repository.js");
  const { RlsPrismaPayoutRepository } = await import("../src/modules/payouts/payout-prisma.repository.js");
  const { PayoutService } = await import("../src/modules/payouts/payout.service.js");

  const effectiveFrom = "2026-01-01T00:00:00.000Z";
  let now = new Date("2026-02-01T00:00:00.000Z");
  let injectFailure = false;
  let afterArchiveCalls = 0;
  const h: SessaoRealHarness = await montarSessaoReal(connectionString, {
    appOptions: {
      resolvePayoutService: async () => new PayoutService(
        new RlsPrismaPayoutRepository(h.role.client, injectFailure ? {
          afterArchive() {
            afterArchiveCalls += 1;
            throw new Error("falha sintética após arquivar a regra anterior e o rascunho");
          },
        } : {}),
        () => now,
        new RlsUserAccessScopeRepository(h.role.client),
      ),
    },
  });

  try {
    const { tenantId } = await novaOrganizacao(h, "repasse-rollback");
    await h.admin.tenant.update({
      where: { id: tenantId },
      data: { modules: [...TODOS_OS_MODULOS] },
    });
    const { yardId } = await garantirPatioDaOs(h.admin, tenantId);
    const finance = await novaPessoa(h, tenantId, "finance", { patios: [yardId] });

    const post = (suffix: string, body: Record<string, unknown>) =>
      requestJson(h.baseUrl, `/api/v1/payouts/yards/${yardId}${suffix}`, {
        method: "POST", headers: finance.headers, body,
      });
    const created = await post("/recipients", {
      displayName: "Recebedor sintético", paymentAccountRef: "conta-sintetica", effectiveFrom,
    });
    assert.equal(created.status, 201, JSON.stringify(created.body));
    const recipientId = created.body.id;
    assert.equal(typeof recipientId, "string");

    const confirmed = await post(`/recipients/${recipientId}/confirm-account`, { effectiveFrom });
    assert.equal(confirmed.status, 200, JSON.stringify(confirmed.body));
    assert.equal(confirmed.body.accountConfirmed, true);

    const draft = async (percentage: string) => {
      const result = await post("/rules", {
        scope: "YARD", recipientId, percentage, effectiveFrom, reason: "rascunho de repasse",
      });
      assert.equal(result.status, 201, JSON.stringify(result.body));
      assert.equal(result.body.status, "DRAFT");
      assert.equal(typeof result.body.id, "string");
      return result.body.id as string;
    };
    const firstDraftId = await draft("10.25");
    const firstActivation = await post(`/rules/${firstDraftId}/activate`, {
      reason: "ativação inicial", expectedActiveRuleId: null,
    });
    assert.equal(firstActivation.status, 200, JSON.stringify(firstActivation.body));
    const previousId = firstActivation.body.id;
    assert.equal(typeof previousId, "string");

    const replacementId = await draft("12.5");
    const snapshot = () => withTenantRls(h.role.client, tenantId, async (tx) => {
      const allRows = { where: { tenant_id: tenantId }, orderBy: { id: "asc" as const } };
      return {
        rules: await tx.payoutRule.findMany(allRows),
        audits: await tx.auditLog.findMany(allRows),
        outbox: {
          patioCharge: await tx.patioChargeOutbox.findMany(allRows),
          impound: await tx.impoundOutboxEvent.findMany(allRows),
          billing: await tx.billingOutbox.findMany(allRows),
        },
      };
    });
    const before = await snapshot();
    const previous = before.rules.find(({ id }) => id === previousId);
    const replacement = before.rules.find(({ id }) => id === replacementId);
    assert.ok(previous);
    assert.ok(replacement);
    assert.deepEqual([previous.status, previous.version, previous.effective_to], ["ACTIVE", 1, null]);
    assert.deepEqual([replacement.status, replacement.version], ["DRAFT", 0]);
    assert.ok(before.audits.some((row) => row.action === "payout_rule.activate" && row.entity_id === previousId));

    const activate = () => post(`/rules/${replacementId}/activate`, {
      reason: "troca de regra de repasse", expectedActiveRuleId: previousId,
    });

    await t.test("relógio regressivo recusa a troca antes de arquivar", async () => {
      assert.ok(previous.effective_from);
      now = new Date(previous.effective_from.getTime() - 1);
      const rejected = await activate();
      assert.deepEqual(
        [rejected.status, rejected.body.error?.reason],
        [409, "payout_rule_vigency_conflict"],
        JSON.stringify(rejected.body),
      );
      assert.deepEqual(await snapshot(), before);
    });

    now = new Date("2026-03-01T00:00:00.000Z");
    injectFailure = true;
    const failed = await activate();
    assert.equal(failed.status, 400, JSON.stringify(failed.body));
    assert.equal(failed.body.error?.reason, "invalid_request");
    assert.equal(afterArchiveCalls, 1, "o POST precisa atingir a falha depois de arquivar");
    assert.deepEqual(await snapshot(), before, "o erro HTTP deve preservar todas as linhas e seus campos");

    injectFailure = false;
    const succeeded = await activate();
    assert.equal(succeeded.status, 200, JSON.stringify(succeeded.body));
    const activeId = succeeded.body.id;
    assert.equal(typeof activeId, "string");
    const after = await snapshot();
    const active = after.rules.find(({ id }) => id === activeId);
    assert.ok(active);
    assert.deepEqual(after.rules.filter((row) => row.status === "ACTIVE").map((row) => row.id), [activeId]);
    assert.deepEqual(
      [active.version, active.supersedes_rule_id, active.recipient_id, active.percentage?.toFixed(6),
        active.reason, active.confirmed_by, active.effective_from, active.effective_to],
      [2, previousId, recipientId, "12.500000", "troca de regra de repasse", finance.userId, now, null],
    );
    assert.deepEqual(after.rules.filter(({ id }) => id !== activeId), before.rules.map((row) => {
      if (row.id === previousId) {
        return { ...row, status: "ARCHIVED", effective_to: now, updated_at: now, updated_by: finance.userId };
      }
      if (row.id === replacementId) {
        return { ...row, status: "ARCHIVED", updated_at: now, updated_by: finance.userId };
      }
      return row;
    }));
    const newAudits = after.audits.filter((row) => row.action === "payout_rule.activate" && row.entity_id === activeId);
    assert.deepEqual(newAudits.map((row) => [row.entity, row.actor_user_id, row.metadata]), [
      ["payout_rule", finance.userId, { hasReason: true }],
    ]);
    assert.deepEqual(after.audits.filter((row) => row.id !== newAudits[0]?.id), before.audits);
    assert.deepEqual(after.outbox, before.outbox);
  } finally {
    await desmontarSessaoReal(h);
  }
});
