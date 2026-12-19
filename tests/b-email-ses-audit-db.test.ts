// B-EMAIL-SES — T-09 · CA-09: a auditoria da falha de envio nasce na organização CERTA, sob RLS, com o papel
// EFÊMERO NOSUPERUSER NOBYPASSRLS (arnês de `tests/helpers/auth-identity-fixture.ts`, o mesmo das suítes do M11).
// O `DATABASE_URL` é o administrador do cluster e só monta, mede e desmonta a fixture.
//
// O que prova: `recordEmailDeliveryFailure` para usuário da organização A grava 1 linha `auth.email.delivery_failed`
// com `tenant_id` A e `metadata.severity = critical`; lida com o contexto de A acha 1, com o de B acha 0; `audit_logs`
// está com RLS FORÇADA. Vermelho-controle: M-09 (o `withTenantRls` com outra organização → a política recusa a linha).
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test, { after } from "node:test";

import type { PrismaClient } from "@prisma/client";

import { cleanupIdentityFixture, createEphemeralRole, createOrgWithUser, type EphemeralRole } from "./helpers/auth-identity-fixture.js";

const connectionString = process.env.DATABASE_URL;

if (!connectionString) {
  test("B-EMAIL-SES · auditoria da falha de envio exige DATABASE_URL e um PostgreSQL migrado", {
    skip: "Defina DATABASE_URL e rode as migrações para executar esta suíte.",
  });
} else {
  process.env.LOG_LEVEL = "silent";
  process.env.JWT_SECRET = process.env.JWT_SECRET || "dev-only-change-me";

  const tenantIds: string[] = [];
  let admin: PrismaClient | undefined;
  let role: EphemeralRole | undefined;

  after(async () => {
    try {
      if (admin) await cleanupIdentityFixture(admin, tenantIds);
    } finally {
      try {
        if (role) await role.drop();
      } finally {
        await admin?.$disconnect();
      }
    }
  });

  test("T-09 · CA-09: a linha auth.email.delivery_failed nasce na organização do usuário e não aparece em outra", async () => {
    const [{ createPrismaClient }, { withTenantRls }, { PrismaAccountSecurityRepository }] = await Promise.all([
      import("../src/database/pg-connection.js"),
      import("../src/database/rls.js"),
      import("../src/modules/auth/repositories/account-security.repository.js"),
    ]);
    admin = createPrismaClient(connectionString);
    role = await createEphemeralRole(admin, connectionString);

    const attributes = await admin.$queryRaw<Array<{ rolsuper: boolean; rolbypassrls: boolean }>>`
      SELECT rolsuper, rolbypassrls FROM pg_roles WHERE rolname = ${role.roleName}
    `;
    assert.deepEqual(attributes, [{ rolsuper: false, rolbypassrls: false }]);
    const forced = await admin.$queryRaw<Array<{ relrowsecurity: boolean; relforcerowsecurity: boolean }>>`
      SELECT relrowsecurity, relforcerowsecurity FROM pg_class WHERE relname = 'audit_logs' AND relkind = 'r'
    `;
    assert.deepEqual(forced, [{ relrowsecurity: true, relforcerowsecurity: true }]);

    const suffix = randomUUID().slice(0, 8);
    const orgA = await createOrgWithUser(admin, { name: `Org A ${suffix}`, slug: `email-ses-a-${suffix}`, email: `a-${suffix}@exemplo.com.br`, password: "senha-fixture-123" });
    tenantIds.push(orgA.tenantId);
    const orgB = await createOrgWithUser(admin, { name: `Org B ${suffix}`, slug: `email-ses-b-${suffix}`, email: `b-${suffix}@exemplo.com.br`, password: "senha-fixture-123" });
    tenantIds.push(orgB.tenantId);

    const repository = new PrismaAccountSecurityRepository(role.client);
    await repository.recordEmailDeliveryFailure({
      tenantId: orgA.tenantId,
      userId: orgA.userId,
      actorUserId: null,
      purpose: "password_recovery",
      failureClass: "throttled",
    });

    const readAs = (tenantId: string) =>
      withTenantRls(role!.client, tenantId, (tx) =>
        tx.auditLog.findMany({ where: { action: "auth.email.delivery_failed", entity_id: orgA.userId } }));

    const inA = await readAs(orgA.tenantId);
    assert.equal(inA.length, 1);
    const row = inA[0]!;
    assert.equal(row.tenant_id, orgA.tenantId);
    assert.equal(row.entity, "user");
    assert.equal(row.actor_user_id, null);
    const metadata = row.metadata as Record<string, unknown>;
    assert.equal(metadata.severity, "critical");
    assert.equal(metadata.outcome, "failure");
    assert.deepEqual(
      { purpose: metadata.purpose, failureClass: metadata.failureClass, provider: metadata.provider },
      { purpose: "password_recovery", failureClass: "throttled", provider: "ses" },
    );
    assert.equal(JSON.stringify(metadata).includes(orgA.email), false);

    assert.equal((await readAs(orgB.tenantId)).length, 0);

    // Controle positivo: o administrador (fora do RLS) enxerga exatamente 1 linha, a de A.
    const all = await admin.auditLog.findMany({ where: { action: "auth.email.delivery_failed", tenant_id: { in: tenantIds } } });
    assert.deepEqual(all.map((entry) => entry.tenant_id), [orgA.tenantId]);
  });
}
