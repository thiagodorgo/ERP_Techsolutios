import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";

import { requestJson } from "./helpers/auth-identity-fixture.js";
import { desmontarSessaoReal, montarSessaoReal, novaOrganizacao } from "./helpers/users-seg-desativado-sessao.js";
import { garantirPatioDaOs, novaPessoa, type Pessoa } from "./helpers/work-order-yard.js";

process.env.CORE_SAAS_PERSISTENCE = "prisma";
process.env.LOG_LEVEL = "silent";

const effectiveFrom = "2024-01-01T00:00:00.000Z";
const reason = "Regra sintética de repasse";

test("T-EIX-PAT-01: regras de pátio fora do alcance devolvem 404 uniforme", { timeout: 120_000 }, async () => {
  const databaseUrl = process.env.DATABASE_URL;
  assert.ok(databaseUrl, "DATABASE_URL do backend-postgres é obrigatória");
  const { env } = await import("../src/config/env.js");
  assert.equal(env.CORE_SAAS_PERSISTENCE, "prisma");

  const { withTenantRls } = await import("../src/database/rls.js");
  const h = await montarSessaoReal(databaseUrl);
  try {
    assert.deepEqual(await h.client.$queryRaw<Array<{ rolsuper: boolean; rolbypassrls: boolean }>>`
      SELECT rolsuper, rolbypassrls FROM pg_roles WHERE rolname = current_user
    `, [{ rolsuper: false, rolbypassrls: false }]);

    const { tenantId } = await novaOrganizacao(h, "repasse-regra");
    const { tenantId: otherTenantId } = await novaOrganizacao(h, "repasse-regra-outra");
    await h.admin.tenant.updateMany({
      where: { id: { in: [tenantId, otherTenantId] } },
      data: { modules: ["patios"] },
    });
    const { branchId, yardId } = await garantirPatioDaOs(h.admin, tenantId);
    const { id: secondYardId } = await h.admin.yard.create({
      data: { tenant_id: tenantId, branch_id: branchId, name: "Segundo pátio sintético", address: "Rua Sintética" },
      select: { id: true },
    });
    const { yardId: otherTenantYardId } = await garantirPatioDaOs(h.admin, otherTenantId);
    const finance = await novaPessoa(h, tenantId, "finance", { patios: [yardId] });
    const tenantAdmin = await novaPessoa(h, tenantId, "tenant_admin", "empresa");
    const otherFinance = await novaPessoa(h, otherTenantId, "finance", { patios: [otherTenantYardId] });

    const call = (person: Pessoa, targetYardId: string, suffix: string, body?: Record<string, unknown>) =>
      requestJson(h.baseUrl, `/api/v1/payouts/yards/${targetYardId}${suffix}`, {
        method: body === undefined ? "GET" : "POST",
        headers: person.headers,
        body,
      });

    async function seedRules(person: Pessoa, targetYardId: string) {
      const recipient = await call(person, targetYardId, "/recipients", {
        displayName: "Recebedor sintético", effectiveFrom, paymentAccountRef: "conta-sintetica",
      });
      assert.equal(recipient.status, 201, JSON.stringify(recipient.body));
      const recipientId = recipient.body.id;
      assert.equal(typeof recipientId, "string");
      const confirmed = await call(person, targetYardId, `/recipients/${recipientId}/confirm-account`, {});
      assert.equal(confirmed.status, 200, JSON.stringify(confirmed.body));

      const input = { scope: "YARD", recipientId, percentage: "10", effectiveFrom, reason };
      const initialDraft = await call(person, targetYardId, "/rules", input);
      assert.equal(initialDraft.status, 201, JSON.stringify(initialDraft.body));
      const initialDraftId = initialDraft.body.id;
      assert.equal(typeof initialDraftId, "string");
      const active = await call(person, targetYardId, `/rules/${initialDraftId}/activate`, {
        expectedActiveRuleId: null, reason,
      });
      assert.equal(active.status, 200, JSON.stringify(active.body));
      assert.equal(typeof active.body.id, "string");

      const replacement = { ...input, percentage: "12.5" };
      const draft = await call(person, targetYardId, "/rules", replacement);
      assert.equal(draft.status, 201, JSON.stringify(draft.body));
      const draftId = draft.body.id;
      assert.equal(typeof draftId, "string");
      return {
        targetYardId, activeId: active.body.id, draftId, replacement,
        activationPath: `/rules/${draftId}/activate`,
        activation: { expectedActiveRuleId: active.body.id, reason },
      };
    }

    const own = await seedRules(finance, yardId);
    const sameTenant = await seedRules(tenantAdmin, secondYardId);
    const otherTenant = await seedRules(otherFinance, otherTenantYardId);

    const tenantSnapshot = (organizationId: string) => withTenantRls(h.client, organizationId, async (tx) => ({
      rules: await tx.payoutRule.findMany({ where: { tenant_id: organizationId }, orderBy: { id: "asc" } }),
      ruleAudit: await tx.auditLog.findMany({
        where: { tenant_id: organizationId, action: { startsWith: "payout_rule." } },
        orderBy: { id: "asc" },
      }),
    }));
    const snapshot = async () => [await tenantSnapshot(tenantId), await tenantSnapshot(otherTenantId)];

    const read = await call(finance, yardId, "/rules?scope=YARD");
    assert.equal(read.status, 200, JSON.stringify(read.body));
    assert.equal(read.body.id, own.activeId);

    const before = await snapshot();
    for (const [target, tenantState, label] of [
      [sameTenant, before[0], "outro pátio da organização"],
      [otherTenant, before[1], "pátio de outra organização"],
    ] as const) {
      assert.equal(tenantState.rules.find(({ id }) => id === target.activeId)?.status, "ACTIVE");
      assert.equal(tenantState.rules.find(({ id }) => id === target.draftId)?.status, "DRAFT");
      const missingYardId = randomUUID();
      for (const [suffix, body] of [
        ["/rules?scope=YARD", undefined],
        ["/rules/history", undefined],
        ["/rules", target.replacement],
        [target.activationPath, target.activation],
      ] as const) {
        const missing = await call(finance, missingYardId, suffix, body);
        assert.deepEqual([missing.status, missing.body.error?.reason], [404, "not_found"], JSON.stringify(missing.body));
        assert.deepEqual(await call(finance, target.targetYardId, suffix, body), missing, `${label} · ${suffix}`);
      }
    }
    assert.deepEqual(await snapshot(), before);

    const activated = await call(finance, yardId, own.activationPath, own.activation);
    assert.equal(activated.status, 200, JSON.stringify(activated.body));
    assert.deepEqual([activated.body.status, activated.body.version], ["ACTIVE", 2]);
  } finally {
    await desmontarSessaoReal(h);
  }
});
