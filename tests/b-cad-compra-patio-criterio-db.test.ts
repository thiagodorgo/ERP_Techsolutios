import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";

const orderPath = "/api/v1/purchase-orders";
const missingYard = {
  code: "creation_requirement_missing",
  reason: "creation_requirement_missing",
  field: "yard_id",
};
const draft = (supplierId: string) => ({
  supplier_id: supplierId,
  title: "Peças da revisão",
  items: [{ description: "Filtro", quantity: "1", unit_value: "10.00" }],
});

if (process.env.CORE_SAAS_PERSISTENCE === "memory") {
  test("T-33 compra (memória): exige pátio antes de resolver o fornecedor", async () => {
    const { PurchaseOrderService } = await import("../src/modules/purchase-orders/purchase-order.service.js");
    const { InMemoryPurchaseOrderRepository } = await import("../src/modules/purchase-orders/purchase-order.repository.js");
    const actor = { tenantId: randomUUID(), userId: randomUUID(), roles: [], permissions: [] };
    const repository = new InMemoryPurchaseOrderRepository();
    let supplierLookups = 0;
    const service = new PurchaseOrderService(repository, {
      accessScopes: { listByUserForTenant: async () => [{ scope_type: "ORGANIZATION" }] },
      resolveSupplier: async (_actor, id) => {
        supplierLookups++;
        return { id, name: "Fornecedor sintético" };
      },
      resolveApprovals: async () => { throw new Error("O rascunho não usa aprovação."); },
    });
    const body = draft(randomUUID());
    const result = await service.create(actor, body).then(
      (created) => ({ statusCode: 201, yardId: created.yard_id }),
      ({ statusCode, code, reason, field }) => ({ statusCode, code, reason, field }),
    );
    assert.deepEqual(result, { statusCode: 422, ...missingYard });
    assert.equal(supplierLookups, 0);
    assert.equal((await service.list(actor, {})).total, 0);
  });
} else {
  test("T-33 compra (PostgreSQL): exige pátio no POST e preserva alcance e rascunho legado", async () => {
    const databaseUrl = process.env.DATABASE_URL;
    assert.ok(databaseUrl, "DATABASE_URL do PostgreSQL descartável é obrigatório");
    process.env.CORE_SAAS_PERSISTENCE = "prisma";
    process.env.JWT_SECRET ||= randomUUID();

    const { ensurePermission } = await import("./helpers/db-permissions.js");
    const { TODOS_OS_MODULOS } = await import("./helpers/san3-18-modulos.js");
    const { desmontarSessaoReal, entrar, montarSessaoReal, novaOrganizacao, novoUsuario, portador } =
      await import("./helpers/users-seg-desativado-sessao.js");
    const h = await montarSessaoReal(databaseUrl);
    try {
      const { tenantId } = await novaOrganizacao(h, "compra-patio");
      const { admin } = h;
      await admin.tenant.update({ where: { id: tenantId }, data: { modules: [...TODOS_OS_MODULOS] } });
      const branch = await admin.branch.create({
        data: { tenant_id: tenantId, name: "Filial de teste", code: "COMPRA", kind: "SETOR" },
      });
      const allowedYard = await admin.yard.create({
        data: { tenant_id: tenantId, branch_id: branch.id, name: "Pátio A", address: "Rua A" },
      });
      const otherYard = await admin.yard.create({
        data: { tenant_id: tenantId, branch_id: branch.id, name: "Pátio B", address: "Rua B" },
      });

      async function actor(name: string, yardId?: string) {
        const user = await novoUsuario(h, tenantId, name, "manager");
        await admin.userAccessScope.create({ data: {
          tenant_id: tenantId, user_id: user.userId, created_by: user.userId, updated_by: user.userId,
          ...(yardId ? { scope_type: "YARD", yard_id: yardId } : { scope_type: "ORGANIZATION" }),
        } });
        for (const key of ["purchase_orders:create", "purchase_orders:read", "purchase_orders:update", "screen:fleet.purchase-orders", "suppliers:create"]) {
          const permission = await ensurePermission(admin, key);
          await admin.userPermissionGrant.create({ data: {
            tenant_id: tenantId, user_id: user.userId, permission_id: permission.id, effect: "allow",
            reason: "Fixture de pedido de compra", expires_at: new Date(Date.now() + 3_600_000),
            created_by: user.userId, updated_by: user.userId,
          } });
        }
        const session = await entrar(h, { tenantId, email: user.email, password: user.password });
        return { id: user.userId, headers: { ...portador(session.accessToken), "content-type": "application/json" } };
      }

      async function request(headers: Record<string, string>, method: string, path: string, payload?: unknown) {
        const response = await fetch(h.baseUrl + path, { headers, method, body: JSON.stringify(payload) });
        return { status: response.status, body: await response.json() };
      }

      const full = await actor("empresa");
      const restricted = await actor("patio", allowedYard.id);
      const supplier = await request(full.headers, "POST", "/api/v1/suppliers", {
        name: "Fornecedor sintético", document: "12345678901", phone: "1123456789",
        accessScopes: [{ type: "BRANCH", resourceId: branch.id }, { type: "YARD", resourceId: allowedYard.id }],
      });
      assert.equal(supplier.status, 201, JSON.stringify(supplier.body));
      const supplierId = supplier.body.data.id;
      const body = draft(supplierId);

      for (const payload of [body, { ...body, yard_id: null }, { ...body, yardId: "" }]) {
        const response = await request(full.headers, "POST", orderPath, payload);
        assert.equal(response.status, 422, JSON.stringify(response.body));
        const { code, reason, field } = response.body.error;
        assert.deepEqual({ code, reason, field }, missingYard);
      }

      const denied = await request(restricted.headers, "POST", orderPath, { ...body, yard_id: otherYard.id });
      assert.equal(denied.status, 404, JSON.stringify(denied.body));
      assert.equal(denied.body.error.reason, "reference_not_found");
      assert.equal(denied.body.error.field, "yard_id");
      const where = { tenant_id: tenantId };
      assert.equal(await admin.purchaseOrder.count({ where }), 0);
      assert.equal(await admin.purchaseOrderItem.count({ where }), 0);

      const created = await request(restricted.headers, "POST", orderPath, { ...body, yardId: allowedYard.id });
      assert.equal(created.status, 201, JSON.stringify(created.body));
      assert.equal(created.body.data.yardId, allowedYard.id);
      assert.equal(created.body.data.status, "draft");
      const stored = await admin.purchaseOrder.findUniqueOrThrow({
        where: { id: created.body.data.id }, include: { items: true },
      });
      assert.equal(stored.yard_id, allowedYard.id);
      assert.equal(stored.items.length, 1);

      const legacy = await admin.purchaseOrder.create({ data: {
        tenant_id: tenantId, supplier_id: supplierId, requested_by: full.id, title: "Rascunho legado",
      } });
      const read = await request(full.headers, "GET", `${orderPath}/${legacy.id}`);
      assert.equal(read.status, 200, JSON.stringify(read.body));
      assert.equal(read.body.data.yardId, null);

      const edited = await request(full.headers, "PATCH", `${orderPath}/${legacy.id}`, { title: "Rascunho revisado" });
      assert.equal(edited.status, 200, JSON.stringify(edited.body));
      assert.equal(edited.body.data.title, "Rascunho revisado");
      assert.equal(edited.body.data.yardId, null);
      assert.equal(edited.body.data.status, "draft");
    } finally {
      await desmontarSessaoReal(h);
    }
  });
}
