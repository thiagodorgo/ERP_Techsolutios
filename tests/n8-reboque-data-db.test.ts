import "dotenv/config";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { ensurePermission } from "./helpers/db-permissions.js";
import { TODOS_OS_MODULOS } from "./helpers/san3-18-modulos.js";
import { ensureSharedGlobalRole } from "./helpers/shared-global-roles.js";
import { desmontarSessaoReal, entrar, montarSessaoReal, novaOrganizacao, novoUsuario, portador } from "./helpers/users-seg-desativado-sessao.js";

process.env.CORE_SAAS_PERSISTENCE = "prisma";
process.env.LOG_LEVEL = "silent";
process.env.JWT_SECRET = process.env.JWT_SECRET || "dev-only-change-me";
const url = process.env.DATABASE_URL;
test("PATCH com data esperada malformada retorna 400 e não grava", { skip: !url ? "Exige banco migrado" : false }, async () => {
  const h = await montarSessaoReal(url!);
  try {
    const roleGlobal = await ensureSharedGlobalRole(h.admin, { key: "tenant_admin" });
    if (roleGlobal.created) h.createdGlobalRoleIds.push(roleGlobal.id);
    const { tenantId } = await novaOrganizacao(h, "n8-data");
    await h.admin.$executeRawUnsafe(`UPDATE tenants SET modules = $1::text[] WHERE id = $2::uuid`, [...TODOS_OS_MODULOS], tenantId);
    const branch = await h.admin.branch.create({ data: { tenant_id: tenantId, name: "Filial", code: `F${randomUUID().slice(0, 8)}` } });
    const yard = await h.admin.yard.create({ data: { tenant_id: tenantId, branch_id: branch.id, name: "Pátio", address: "x" } });
    const user = await novoUsuario(h, tenantId, "gestor", "tenant_admin");
    const role = await h.admin.role.findFirstOrThrow({ where: { tenant_id: tenantId, key: "tenant_admin" } });
    const { PERMISSION_CATALOG } = await import("../src/modules/core-saas/permissions/catalog.js");
    if ((await h.admin.rolePermission.count({ where: { role_id: role.id } })) === 0) {
      for (const key of PERMISSION_CATALOG) {
        const permission = await ensurePermission(h.admin, key);
        await h.admin.rolePermission.create({ data: { role_id: role.id, permission_id: permission.id } });
      }
    }
    await h.admin.userAccessScope.create({ data: { tenant_id: tenantId, user_id: user.userId, created_by: user.userId, updated_by: user.userId, scope_type: "ORGANIZATION" } });
    const session = await entrar(h, { tenantId, email: user.email, password: user.password });
    const headers = { ...portador(session.accessToken), "content-type": "application/json" };
    const supplier = await h.admin.supplier.create({ data: { tenant_id: tenantId, name: "Fornecedor", document: "12345678000190", email: `${randomUUID()}@example.invalid` } });
    const vehicle = await h.admin.providerVehicle.create({ data: { tenant_id: tenantId, branch_id: branch.id, yard_id: yard.id, supplier_id: supplier.id, plate: `R${randomUUID().replaceAll("-", "").slice(0, 6)}`.toUpperCase(), kind: "RAMPA", authorized_until: new Date("2030-01-16T02:59:59.999Z") } });
    const before = await h.admin.providerVehicle.findUniqueOrThrow({ where: { id: vehicle.id } });
    const response = await fetch(`${h.baseUrl}/api/v1/provider-vehicles/${vehicle.id}`, { method: "PATCH", headers, body: JSON.stringify({ authorized_until: "2030-02-15", expected_authorized_until: "1" }) });
    const body: any = await response.json();
    assert.equal(response.status, 400, JSON.stringify(body));
    assert.equal(body.error?.reason, "invalid_date");
    const after = await h.admin.providerVehicle.findUniqueOrThrow({ where: { id: vehicle.id } });
    assert.deepEqual(after, before);
  } finally {
    await desmontarSessaoReal(h);
  }
});
