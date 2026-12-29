import "dotenv/config";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { montarSessaoReal, desmontarSessaoReal, novaOrganizacao, novoUsuario } from "./helpers/users-seg-desativado-sessao.js";
import { insertFilialSql } from "./helpers/yard-branch-seed.js";

process.env.CORE_SAAS_PERSISTENCE = "prisma";

test("T-USR-32 PostgreSQL aplica o mesmo alcance ao count, página e detalhe", async () => {
  const h = await montarSessaoReal(process.env.DATABASE_URL!);
  try {
    const { tenantId, userId } = await novaOrganizacao(h, "perfil-alvo", { roleKey: "viewer" });
    const actor = { tenantId, userId, roles: [], permissions: [] };
    const { OperatorProfileService } = await import("../src/modules/operator-profiles/operator-profile.service.js");
    const { RlsPrismaOperatorProfileRepository } = await import("../src/modules/operator-profiles/operator-profile-prisma.repository.js");
    const service = new OperatorProfileService(new RlsPrismaOperatorProfileRepository(h.client));
    const profiles = [];
    for (const name of ["A", "B"]) {
      const yard = await h.admin.yard.create({ data: { tenant_id: tenantId, branch_id: await insertFilialSql(h.admin, tenantId), name, address: "Rua Central" } });
      const target = await novoUsuario(h, tenantId, "perfil-" + name);
      for (const id of name === "A" ? [userId, target.userId] : [target.userId]) {
        await h.admin.userAccessScope.create({ data: {
          tenant_id: tenantId, user_id: id, scope_type: "YARD", yard_id: yard.id, created_by: userId, updated_by: userId,
        } });
      }
      profiles.push(await h.admin.operatorProfile.create({ data: { tenant_id: tenantId, user_id: target.userId } }));
    }
    const page = await service.list(actor, { limit: 1 });
    assert.equal(page.total, 1);
    assert.equal(page.items[0]?.id, profiles[0].id);
    assert.equal((await service.list(actor, { offset: 1 })).items.length, 0);
    const missing = await service.get(actor, randomUUID()).catch(error => error);
    assert.equal(missing.statusCode, 404);
    await assert.rejects(service.get(actor, profiles[1].id), missing);
    await assert.rejects(service.update(actor, profiles[1].id, { notes: "teste" }), missing);
  } finally {
    await desmontarSessaoReal(h);
  }
});
