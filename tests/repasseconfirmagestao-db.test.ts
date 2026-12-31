import { insertFilialSql } from "./helpers/yard-branch-seed.js";
import "./fixtures/legacy-m01/prisma-mode.js";

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import type { AddressInfo } from "node:net";
import test from "node:test";

import { createPrismaClient } from "../src/database/pg-connection.js";
import { withTenantRls } from "../src/database/rls.js";
import { createEphemeralRole } from "./helpers/auth-identity-fixture.js";

type PayoutResponse = {
  id?: string;
  yardId?: string;
  scope?: string;
  recipientId?: string;
  percentage?: string;
  status?: string;
  version?: number;
  accountConfirmed?: boolean;
  effectiveFrom?: string | null;
  error?: { code: string; reason: string };
};

test("T-F3-DB-01: auditor consulta a regra de repasse e só a gestão confirma no mesmo pátio", async (t) => {
  const url = process.env.DATABASE_URL;
  assert.ok(url, "DATABASE_URL do banco descartável migrado é obrigatória");
  process.env.JWT_SECRET ??= "dev-only-change-me";
  process.env.JWT_EXPIRES_IN ??= "15m";

  const admin = createPrismaClient(url);
  let runtime: Awaited<ReturnType<typeof createEphemeralRole>> | undefined;
  try {
    runtime = await createEphemeralRole(admin, url);
    const client = runtime.client;
    const posture = await client.$queryRaw<Array<{ rolsuper: boolean; rolbypassrls: boolean }>>`
      SELECT rolsuper, rolbypassrls FROM pg_roles WHERE rolname = current_user
    `;
    assert.deepEqual(posture, [{ rolsuper: false, rolbypassrls: false }]);

    (globalThis as { prisma?: typeof client }).prisma = client;
    const [{ createApp }, { createCoreSaasService }, { signAccessToken }] = await Promise.all([
      import("../src/app.js"),
      import("../src/modules/core-saas/core-saas-runtime.js"),
      import("../src/modules/auth/services/jwt.service.js"),
    ]);
    const { id: tenantId } = await admin.tenant.create({
      data: { name: "Organização sintética", slug: `repasse-confirmacao-${randomUUID()}`, modules: ["patios"] },
    });
    const { id: yardId } = await admin.yard.create({
      data: { tenant_id: tenantId, branch_id: await insertFilialSql(admin, tenantId), name: "Pátio sintético", address: "Endereço sintético" },
    });

    const readPermission = await admin.permission.findUniqueOrThrow({ where: { key: "payouts:read" } });
    const managePermission = await admin.permission.findUniqueOrThrow({ where: { key: "payouts:manage_rules" } });

    async function createIdentity(key: "auditor" | "finance", permissionIds: string[]) {
      // Papéis locais à fixture mantêm o teste independente do seed global do job backend.
      const role = await admin.role.create({ data: { tenant_id: tenantId, key, name: key, scope: "tenant" } });
      await admin.rolePermission.createMany({ data: permissionIds.map((permission_id) => ({ role_id: role.id, permission_id })) });
      const user = await admin.user.create({
        data: { tenant_id: tenantId, name: key, email: `${key}-${randomUUID()}@example.test` },
      });
      await admin.userRoleAssignment.create({ data: { tenant_id: tenantId, user_id: user.id, role_id: role.id } });
      await admin.userAccessScope.create({
        data: { tenant_id: tenantId, user_id: user.id, scope_type: "YARD", yard_id: yardId, created_by: user.id, updated_by: user.id },
      });
      const session = await admin.authSession.create({
        data: { tenant_id: tenantId, user_id: user.id, refresh_token_hash: randomUUID(), expires_at: new Date(Date.now() + 900_000) },
      });
      const token = await signAccessToken({ user_id: user.id, tenant_id: tenantId, email: user.email, roles: [key], session_id: session.id });
      return { userId: user.id, token };
    }

    const auditor = await createIdentity("auditor", [readPermission.id]);
    const finance = await createIdentity("finance", [readPermission.id, managePermission.id]);
    const snapshot = () => withTenantRls(client, tenantId, async (tx) => ({
      rules: await tx.payoutRule.findMany({ where: { tenant_id: tenantId }, orderBy: { id: "asc" } }),
      trail: await tx.auditLog.findMany({ where: { tenant_id: tenantId, entity: "payout_rule" }, orderBy: { id: "asc" } }),
    }));

    const server = createApp(await createCoreSaasService()).listen(0, "127.0.0.1");
    try {
      await once(server, "listening");
      const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/v1/payouts/yards/${yardId}`;
      async function request(token: string, path: string, payload?: object) {
        const response = await fetch(base + path, {
          method: payload === undefined ? "GET" : "POST",
          headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
          body: payload === undefined ? undefined : JSON.stringify(payload),
          signal: AbortSignal.timeout(15_000),
        });
        return { status: response.status, body: await response.json() as PayoutResponse | null };
      }

      const effectiveFrom = "2026-01-01T00:00:00.000Z";
      const recipient = await request(finance.token, "/recipients", {
        displayName: "Recebedor sintético", paymentAccountRef: "conta-sintetica", effectiveFrom,
      });
      assert.equal(recipient.status, 201, JSON.stringify(recipient.body));
      const recipientId = recipient.body?.id;
      assert.ok(recipientId);
      const confirmed = await request(finance.token, `/recipients/${recipientId}/confirm-account`, {});
      assert.deepEqual([confirmed.status, confirmed.body?.status, confirmed.body?.accountConfirmed], [200, "ACTIVE", true]);

      async function createDraft(percentage: string) {
        const draft = await request(finance.token, "/rules", {
          scope: "YARD", recipientId, percentage, reason: "Rascunho sintético", effectiveFrom,
        });
        assert.equal(draft.status, 201, JSON.stringify(draft.body));
        assert.equal(draft.body?.status, "DRAFT");
        assert.ok(draft.body?.id);
        return draft.body.id;
      }

      const firstDraftId = await createDraft("12.5");
      const initial = await request(finance.token, `/rules/${firstDraftId}/activate`, {
        reason: "Vigente sintética", expectedActiveRuleId: null,
      });
      assert.equal(initial.status, 200, JSON.stringify(initial.body));
      const activeId = initial.body?.id;
      assert.ok(activeId);
      const draftId = await createDraft("30");
      const read = await request(auditor.token, "/rules?scope=YARD");
      t.diagnostic(`GET auditor: ${read.status}, ${read.body?.status}, v${read.body?.version}`);
      assert.deepEqual(read, {
        status: 200,
        body: { id: activeId, yardId, scope: "YARD", recipientId, percentage: "12.500000", shares: [{ recipientId, recipientName: "Recebedor sintético", percentage: "12.500000" }], status: "ACTIVE", version: 1, effectiveFrom: initial.body?.effectiveFrom, example: null },
      });

      const before = await snapshot();
      assert.equal(before.rules.find((rule) => rule.id === activeId)?.status, "ACTIVE");
      assert.equal(before.rules.find((rule) => rule.id === draftId)?.status, "DRAFT");
      assert.ok(before.trail.some((event) => event.action === "payout_rule.activate" && event.entity_id === activeId));

      const path = `/rules/${draftId}/activate`;
      const input = { reason: "Nova regra sintética", expectedActiveRuleId: activeId };
      const deniedCreation = await request(auditor.token, "/rules", {
        scope: "YARD", recipientId, percentage: "20", reason: input.reason, effectiveFrom,
      });
      assert.deepEqual(
        [deniedCreation.status, deniedCreation.body?.error?.code, deniedCreation.body?.error?.reason],
        [403, "FORBIDDEN", "permission_required"],
      );
      assert.deepEqual(await snapshot(), before, "recusar a criação preserva regras e trilha de domínio");

      const denied = await request(auditor.token, path, input);
      const afterDenial = await snapshot();
      t.diagnostic(`POST auditor: ${denied.status}, ${denied.body?.error?.reason}; regras ${before.rules.length} → ${afterDenial.rules.length}, eventos ${before.trail.length} → ${afterDenial.trail.length}`);
      assert.deepEqual([denied.status, denied.body?.error?.code, denied.body?.error?.reason], [403, "FORBIDDEN", "permission_required"]);
      assert.deepEqual(afterDenial, before, "a recusa preserva todas as regras e a trilha de domínio");

      const allowed = await request(finance.token, path, input);
      t.diagnostic(`POST financeiro: ${allowed.status}, ${allowed.body?.status}, v${allowed.body?.version}`);
      assert.deepEqual([allowed.status, allowed.body?.status, allowed.body?.version], [200, "ACTIVE", 2]);
      const after = await snapshot();
      const activeRules = after.rules.filter((rule) => rule.status === "ACTIVE");
      assert.equal(activeRules.length, 1);
      const [newActive] = activeRules;
      assert.ok(newActive);
      assert.deepEqual(
        [newActive.id, newActive.version, newActive.supersedes_rule_id, newActive.confirmed_by, newActive.percentage?.toFixed(6)],
        [allowed.body?.id, 2, activeId, finance.userId, "30.000000"],
      );
      assert.equal(after.rules.find((rule) => rule.id === activeId)?.status, "ARCHIVED");
      assert.equal(after.rules.find((rule) => rule.id === draftId)?.status, "ARCHIVED");
      const newEvents = after.trail.filter((event) => !before.trail.some((prior) => prior.id === event.id));
      assert.deepEqual(newEvents.map((event) => [event.action, event.entity_id, event.actor_user_id]), [
        ["payout_rule.activate", newActive.id, finance.userId],
      ]);
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  } finally {
    try {
      await runtime?.drop();
    } finally {
      await admin.$disconnect();
    }
  }
});
