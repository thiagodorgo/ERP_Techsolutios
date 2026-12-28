import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";

import { requestJson } from "./helpers/auth-identity-fixture.js";
import {
  assegurarPapeisGlobais,
  criarGrupo,
  desmontarPlatOrgReal,
  montarPlatOrgReal,
} from "./helpers/plat-org-real.js";

process.env.CORE_SAAS_PERSISTENCE = "prisma";
process.env.JWT_SECRET ||= "dev-only-change-me";
process.env.JWT_EXPIRES_IN ||= "15m";

const connectionString = process.env.DATABASE_URL;

test("T-35: grupo existente exige primeiro administrador antes de criar organização ou convite", {
  skip: connectionString ? false : "Defina DATABASE_URL e rode as migrations.",
}, async () => {
  const h = await montarPlatOrgReal(connectionString!);
  try {
    await h.admin.tenant.upsert({
      where: { slug: "platform" },
      create: { slug: "platform", name: "Plataforma" },
      update: {},
    });
    await assegurarPapeisGlobais(h, ["tenant_admin"]);

    const suffix = randomUUID();
    const group = await criarGrupo(h, `Grupo T35 ${suffix}`);
    const name = `Organização T35 ${suffix}`;
    const post = async (body: Record<string, unknown>) => {
      const response = await requestJson(h.baseUrl, "/api/v1/platform/tenants", {
        method: "POST",
        headers: h.platformHeaders,
        body,
      });
      const data = response.body.data as {
        organization?: { id: string; group: { id: string } };
        provisioning?: { admin: { status: string } };
      } | undefined;
      if (data?.organization) h.tenantIds.push(data.organization.id);
      return { response, data };
    };

    const payload = { name, group: { id: group.id } };
    const { response: missing } = await post(payload);
    assert.deepEqual({
      status: missing.status,
      reason: missing.body.error?.reason,
      organizations: await h.admin.tenant.count({ where: { name } }),
      members: await h.admin.economicGroupMember.count({ where: { group_id: group.id } }),
      invitations: await h.admin.userInvitation.count({ where: { tenant: { name } } }),
    }, {
      status: 422,
      reason: "first_account_required",
      organizations: 0,
      members: 0,
      invitations: 0,
    });
    assert.equal(missing.body.error?.code, "UNPROCESSABLE_ENTITY");

    const email = `admin-${suffix}@example.com`;
    const { response: created, data } = await post({ ...payload, admin: { name: "Admin T35", email } });
    assert.equal(created.status, 201, JSON.stringify(created.body));
    assert.ok(data?.organization);
    assert.equal(data.organization.group.id, group.id);
    assert.equal(data.provisioning?.admin.status, "done");
    assert.equal(await h.admin.user.count({
      where: { tenant_id: data.organization.id, email, name: "Admin T35" },
    }), 1);
  } finally {
    await desmontarPlatOrgReal(h);
  }
});
