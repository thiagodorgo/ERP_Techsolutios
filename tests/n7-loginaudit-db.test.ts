import "dotenv/config";

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";

import {
  cleanupIdentityFixture,
  closeServer,
  createOrgWithUser,
  getBaseUrl,
  requestJson,
} from "./helpers/auth-identity-fixture.js";

const connectionString = process.env.DATABASE_URL;

test("T-N7-DB: as duas portas gravam auditoria de sucesso somente na entrada completa", {
  skip: connectionString ? false : "Executado no backend-postgres do CI.",
}, async (t) => {
  assert(connectionString);
  process.env.CORE_SAAS_PERSISTENCE = "prisma";
  const [
    { PrismaPg }, { PrismaClient }, { createApp }, { PrismaCoreSaasService },
    { createTotpSecret, encryptTotpSecret, generateTotp, hashOpaqueValue }, { getAccountSecurityRootSecret },
    { AuditLogRepository },
  ] = await Promise.all([
    import("@prisma/adapter-pg"), import("@prisma/client"), import("../src/app.js"),
    import("../src/modules/core-saas/services/prisma-core-saas.service.js"),
    import("../src/modules/auth/services/account-security.crypto.js"), import("../src/config/env.js"),
    import("../src/modules/core-saas/repositories/audit-log.repository.js"),
  ]);
  const db = new PrismaClient({ adapter: new PrismaPg({ connectionString }) });
  const server = createApp(new PrismaCoreSaasService()).listen(0, "127.0.0.1");
  const tenantIds: string[] = [];
  try {
    const url = await getBaseUrl(server);
    const post = (path: string, body: Record<string, unknown>, userAgent = "initial-browser") =>
      requestJson(url, "/api/v1/auth" + path, {
        method: "POST", body, headers: { "user-agent": userAgent },
      });

    for (const anonymous of [false, true]) {
      await t.test(anonymous ? "sem organização" : "com organização", async () => {
        const id = randomUUID();
        const email = `audit-${id}@example.test`;
        const password = "AuditFixturePassword!";
        const org = await createOrgWithUser(db, {
          name: `Audit ${id}`, slug: `audit-${id}`, email, password, roleKey: "operator",
        });
        tenantIds.push(org.tenantId);
        const where = { tenant_id: org.tenantId, actor_user_id: org.userId };
        const successes = () => db.auditLog.findMany({ where: { ...where, action: "auth.login.success" } });
        const login = () => post("/login", { email, password, ...(anonymous ? {} : { tenantId: org.tenantId }) });

        assert.equal((await login()).status, 200);
        assert.equal((await successes()).length, 1);

        const totpSecret = createTotpSecret();
        const encrypted = encryptTotpSecret(totpSecret, getAccountSecurityRootSecret());
        const enrollment = await db.mfaEnrollment.create({
          data: {
            tenant_id: org.tenantId, user_id: org.userId, status: "active",
            encrypted_secret: encrypted.encrypted, secret_iv: encrypted.iv, secret_auth_tag: encrypted.authTag,
            verified_at: new Date(), created_by: org.userId, updated_by: org.userId,
          },
        });
        const recoveryCode = randomUUID().replaceAll("-", "").slice(0, 20).toUpperCase();
        await db.mfaRecoveryCode.create({
          data: { tenant_id: org.tenantId, user_id: org.userId, enrollment_id: enrollment.id, code_hash: hashOpaqueValue(recoveryCode) },
        });

        const pending = await login();
        assert.equal(pending.status, 401);
        const error = pending.body.error as { code: string; challenge_token: string };
        assert.equal(error.code, "MFA_REQUIRED");
        assert.equal(await db.auditLog.count({ where: { ...where, action: "auth.login.second_factor_required" } }), 1);
        assert.equal((await successes()).length, 1);
        const verify = (code: string) => post("/mfa/verify", { challengeToken: error.challenge_token, code }, "confirmation-browser");
        const wrong = (recoveryCode[0] === "A" ? "B" : "A") + recoveryCode.slice(1);
        assert.equal((await verify(wrong)).status, 401);
        assert.equal((await successes()).length, 1);
        const validCode = anonymous ? recoveryCode : generateTotp(totpSecret).code;
        const accepted = await verify(validCode);
        assert.equal(accepted.status, 200);
        const { second_factor } = accepted.body.data as { second_factor: { method: string } };
        assert.equal(second_factor.method, anonymous ? "recovery_code" : "totp");
        assert.equal((await verify(validCode)).status, 401);
        const audits = await successes();
        assert.equal(audits.length, 2);
        for (const audit of audits) {
          assert.equal(audit.entity, "auth_session");
          assert.equal(audit.entity_id, org.userId);
          const metadata = audit.metadata as Record<string, unknown>;
          assert.equal(metadata.email, email);
          assert.equal(metadata.roleCount, 1);
          assert.equal(metadata.loginMode, anonymous ? "without_org" : undefined);
          assert.equal(metadata.userAgent, "initial-browser");
          assert.ok(metadata.ipAddress);
        }
      });
    }

    await t.test("T-N9-DB: falha ao registrar sucesso reverte sessão, prazo e auditoria", async (t) => {
      const id = randomUUID();
      const email = `audit-${id}@example.test`;
      const password = "AuditFixturePassword!";
      const org = await createOrgWithUser(db, {
        name: `Audit ${id}`, slug: `audit-${id}`, email, password, roleKey: "operator",
      });
      tenantIds.push(org.tenantId);
      await db.user.update({
        where: { id: org.userId, tenant_id: org.tenantId },
        data: { personal_data_origin: "legacy", personal_data_completed_at: null, personal_data_clock_started_at: null },
      });
      const createAudit = AuditLogRepository.prototype.create;
      let injected = 0;
      t.mock.method(AuditLogRepository.prototype, "create", async function (
        this: AuditLogRepository,
        data: Parameters<AuditLogRepository["create"]>[0],
      ) {
        const event = await createAudit.call(this, data);
        if (data.tenant_id === org.tenantId && data.action === "auth.login.success") {
          injected += 1;
          throw new Error("Injected login success audit failure");
        }
        return event;
      });

      const login = await post("/login", { email, password, tenantId: org.tenantId });
      assert.equal(login.status, 500);
      assert.equal(login.body.data, undefined);
      assert.equal(injected, 1);

      const scope = { tenant_id: org.tenantId };
      assert.equal(await db.authSession.count({ where: { ...scope, user_id: org.userId } }), 0);
      const user = await db.user.findFirstOrThrow({ where: { ...scope, id: org.userId } });
      assert.equal(user.personal_data_clock_started_at, null);
      const events = await db.auditLog.findMany({
        where: { ...scope, action: { in: ["auth.login.success", "auth.login.failed", "auth.session.created", "account.personal_data_clock_started"] } },
      });
      assert.deepEqual(events.map((event) => event.action), ["auth.login.failed"]);
      assert.equal(events[0].actor_user_id, null);
      assert.equal(events[0].entity_id, null);
    });
  } finally {
    await closeServer(server);
    try {
      await cleanupIdentityFixture(db, tenantIds);
    } finally {
      await db.$disconnect();
    }
  }
});
