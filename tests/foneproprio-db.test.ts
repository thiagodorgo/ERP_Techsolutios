import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { Server } from "node:http";
import test, { after, before } from "node:test";

import express from "express";

import { closeServer, getBaseUrl } from "./helpers/auth-identity-fixture.js";

const databaseUrl = process.env.DATABASE_URL;
process.env.CORE_SAAS_PERSISTENCE = databaseUrl ? "prisma" : "memory";
process.env.JWT_SECRET ||= "dev-only-change-me";

let server: Server | undefined;
let phoneUrl: string;

before(async () => {
  const [{ attachAuthenticatedActor }, { createAccountRouter }] = await Promise.all([
    import("../src/modules/auth/middleware/authenticated-actor.middleware.js"),
    import("../src/modules/account/account.routes.js"),
  ]);
  const app = express();
  app.use("/api/v1", attachAuthenticatedActor(), createAccountRouter());
  server = app.listen(0, "127.0.0.1");
  phoneUrl = `${await getBaseUrl(server)}/api/v1/me/phone`;
});

after(async () => {
  if (server) await closeServer(server);
});

test("F6: GET /me/phone sem token responde 401", async () => {
  const response = await fetch(phoneUrl);
  assert.equal(response.status, 401);
  assert.equal((await response.json()).error.reason, "authentication_required");
});

test("F6: GET /me/phone lê exclusivamente o telefone do perfil ativo da sessão", {
  skip: databaseUrl ? false : "Requer DATABASE_URL com as migrações aplicadas.",
}, async (t) => {
  const [{ prisma }, { withTenantRls }, { signAccessToken }] = await Promise.all([
    import("../src/database/prisma.js"),
    import("../src/database/rls.js"),
    import("../src/modules/auth/services/jwt.service.js"),
  ]);
  const suffix = randomUUID();
  let tenantId: string | undefined;

  t.after(async () => {
    try {
      if (tenantId) {
        const id = tenantId;
        await withTenantRls(prisma, id, async (tx) => {
          await tx.user.deleteMany({ where: { tenant_id: id } });
          await tx.tenant.delete({ where: { id } });
        });
      }
    } finally {
      await prisma.$disconnect();
    }
  });

  const tenant = await prisma.tenant.create({ data: { name: "Telefone próprio", slug: `foneproprio-${suffix}` } });
  tenantId = tenant.id;

  const ownPhone = "+5511990000001";
  const otherPhone = "+5511990000002";
  const [owner, other, withoutProfile, inactive, withoutPhone] = await withTenantRls(prisma, tenant.id, async (tx) => {
    return Promise.all(["titular", "outro", "sem-perfil", "inativo", "sem-telefone"].map(async (label) => {
      const email = `${label}-${suffix}@example.invalid`;
      const user = await tx.user.create({ data: { tenant_id: tenant.id, status: "active", name: label, email } });
      const session = await tx.authSession.create({ data: {
        tenant_id: tenant.id,
        user_id: user.id,
        refresh_token_hash: randomUUID(),
        expires_at: new Date(Date.now() + 15 * 60_000),
      } });
      return { userId: user.id, email, sessionId: session.id };
    }));
  });

  await withTenantRls(prisma, tenant.id, (tx) => tx.operatorProfile.createMany({ data: [
    { tenant_id: tenant.id, user_id: owner.userId, phone: ownPhone, cnh_number: "98765432100", notes: "Nota do cadastro" },
    { tenant_id: tenant.id, user_id: other.userId, phone: otherPhone },
    { tenant_id: tenant.id, user_id: inactive.userId, phone: "+5511990000003", is_active: false },
    { tenant_id: tenant.id, user_id: withoutPhone.userId, phone: null },
  ] }));

  async function headersFor(person: typeof owner) {
    const token = await signAccessToken({
      tenant_id: tenant.id,
      user_id: person.userId,
      session_id: person.sessionId,
      email: person.email,
      roles: ["operator"],
    });
    return { authorization: `Bearer ${token}` };
  }

  async function assertPhone(person: typeof owner, data: { phone?: string }) {
    const response = await fetch(phoneUrl, { headers: await headersFor(person) });
    assert.equal(response.status, 200, person.email);
    assert.equal(response.headers.get("cache-control"), "no-store");
    assert.deepEqual(await response.json(), { data });
  }

  await assertPhone(owner, { phone: ownPhone });
  await assertPhone(other, { phone: otherPhone });
  await assertPhone(withoutProfile, {});
  await assertPhone(inactive, {});
  await assertPhone(withoutPhone, {});
  const edit = await fetch(phoneUrl, { method: "PATCH", headers: await headersFor(owner) });
  assert.equal(edit.status, 404);
  await edit.arrayBuffer();
  await assertPhone(owner, { phone: ownPhone });
});
