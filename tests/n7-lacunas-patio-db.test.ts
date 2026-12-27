import "dotenv/config";
import assert from "node:assert/strict";
import test from "node:test";
import { desmontarSessaoReal, montarSessaoReal, novaOrganizacao } from "./helpers/users-seg-desativado-sessao.js";

const connectionString = process.env.DATABASE_URL;
process.env.CORE_SAAS_PERSISTENCE = "prisma";
process.env.LOG_LEVEL = "silent";
process.env.JWT_SECRET ||= "dev-only-change-me";

test("edição recusa perda de alcance após leitura e preserva o guincheiro", { timeout: 120_000 }, async () => {
  assert.ok(connectionString, "DATABASE_URL é necessário");
  const h = await montarSessaoReal(connectionString);
  try {
    const org = await novaOrganizacao(h, "n7-patio", { roleKey: "manager" });
    const branch = await h.admin.branch.create({ data: { tenant_id: org.tenantId, name: "Filial", code: `N7-${org.userId.slice(0, 8)}` } });
    const yard = await h.admin.yard.create({ data: { tenant_id: org.tenantId, branch_id: branch.id, name: "Pátio", address: "Endereço" } });
    const scope = await h.admin.userAccessScope.create({ data: { tenant_id: org.tenantId, user_id: org.userId, scope_type: "YARD", yard_id: yard.id, created_by: org.userId, updated_by: org.userId } });
    const supplier = await h.admin.supplier.create({ data: { tenant_id: org.tenantId, name: "Prestador" } });
    await h.admin.supplierAccessScope.create({ data: { tenant_id: org.tenantId, supplier_id: supplier.id, scope_type: "YARD", yard_id: yard.id, created_by: org.userId, updated_by: org.userId } });
    const driver = await h.admin.towDriver.create({ data: { tenant_id: org.tenantId, supplier_id: supplier.id, full_name: "Original", yard_id: yard.id } });
    const [{ RlsPrismaTowDriverRepository }, { buildPrismaTowDriverService }] = await Promise.all([
      import("../src/modules/tow-drivers/tow-driver-prisma.repository.js"),
      import("../src/modules/tow-drivers/tow-driver.service.js"),
    ]);
    const service = buildPrismaTowDriverService(h.client);
    const original = RlsPrismaTowDriverRepository.prototype.update;
    RlsPrismaTowDriverRepository.prototype.update = async function (...args) {
      await h.admin.userAccessScope.delete({ where: { id: scope.id } });
      return original.apply(this, args);
    };
    try {
      await assert.rejects(
        () => service.update({ tenantId: org.tenantId, userId: org.userId, roles: ["manager"], permissions: ["tow_drivers:update"] }, driver.id, { full_name: "Alterado" }),
        (error: unknown) => typeof error === "object" && error !== null && "statusCode" in error && error.statusCode === 404 && "code" in error && error.code === "TOW_DRIVER_YARD_NOT_FOUND",
      );
    } finally {
      RlsPrismaTowDriverRepository.prototype.update = original;
    }
    const intact = await h.admin.towDriver.findUniqueOrThrow({ where: { tenant_id_id: { tenant_id: org.tenantId, id: driver.id } } });
    assert.equal(intact.full_name, "Original");
    assert.equal(intact.yard_id, yard.id);
  } finally {
    await desmontarSessaoReal(h);
  }
});
