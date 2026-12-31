import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { openPrismaKit } from "./helpers/ass-08c3-prisma-kit.js";
import { IdentityLinkService } from "../src/modules/auth/services/identity-link.service.js";

// A catraca comum aos resets de senha e segundo fator usa o cliente de aplicação.
test("P-10 banco: designado vivo é protegido sem grupo e a revogação devolve o fluxo comum", { timeout: 900000 }, async t => {
  assert.ok(process.env.DATABASE_URL, "Exige PostgreSQL descartável migrado no GitHub");
  const kit = await openPrismaKit(process.env.DATABASE_URL, "provreset");
  t.after(() => kit.close());
  const tenantId = randomUUID(), admin = randomUUID(), target = randomUUID();
  await kit.owner.tenant.create({ data: { id: tenantId, name: "Organização de teste", slug: tenantId } });
  await kit.owner.user.createMany({ data: [admin, target].map(id => ({ id, tenant_id: tenantId, name: "Usuário de teste", email: id + "@example.invalid", status: "active" })) });
  const designation = await kit.owner.providerChangeConfirmer.create({ data: {
    tenant_id: tenantId, user_id: target, designated_basis: "platform", reason: "Designação para teste de proteção",
  } });
  const check = Reflect.get(IdentityLinkService, "assertTargetIsNotGroupManager");
  const actor = { tenantId, userId: admin, roles: ["tenant_admin"] };
  await assert.rejects(() => kit.role.client.$transaction(tx => check(tx, actor, target, Date.now() + 10000)),
    { message: "group_manager_reset_forbidden" });
  await kit.owner.providerChangeConfirmer.updateMany({ where: { tenant_id: tenantId, id: designation.id }, data: {
    revoked_at: new Date(), revoked_basis: "platform", revoke_reason: "Revogação para teste de proteção",
  } });
  await kit.role.client.$transaction(tx => check(tx, actor, target, Date.now() + 10000));
  assert.equal(await kit.owner.providerChangeConfirmer.count({ where: { tenant_id: tenantId, id: designation.id } }), 1);
});
