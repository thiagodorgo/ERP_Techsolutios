import "./helpers/forcar-prisma.js";
import assert from "node:assert/strict";
import test, { before, after } from "node:test";
import { ensurePermission } from "./helpers/db-permissions.js";
import { TODOS_OS_MODULOS } from "./helpers/san3-18-modulos.js";
import { montarSessaoReal, desmontarSessaoReal, novaOrganizacao, novoUsuario, entrar, portador, type SessaoRealHarness } from "./helpers/users-seg-desativado-sessao.js";

// Executar exclusivamente na janela de banco, com DATABASE_URL do banco descartável migrado.
if (!process.env.DATABASE_URL) {
  test("d01-ajaprova: matriz REST com banco exige DATABASE_URL", { skip: "Janela de banco" });
} else {
  process.env.CORE_SAAS_PERSISTENCE = "prisma";
  process.env.LOG_LEVEL = "silent";
  let h: SessaoRealHarness;
  let tenantId: string;
  let yardA: string;
  let yardB: string;
  let supplierId: string;
  let creatorId: string;
  const actors = {} as Record<"tenant_admin" | "finance" | "group", Record<string, string>>;
  before(async () => {
    h = await montarSessaoReal(process.env.DATABASE_URL!);
    ({ tenantId } = await novaOrganizacao(h, "ajaprova"));
    await h.admin.$executeRaw`UPDATE tenants SET modules = ${[...TODOS_OS_MODULOS]}::text[] WHERE id = ${tenantId}::uuid`;
    const branch = await h.admin.branch.create({ data: { tenant_id: tenantId, name: "Filial sintética", code: "AP" } });
    yardA = (await h.admin.yard.create({ data: { tenant_id: tenantId, branch_id: branch.id, name: "A", address: "Sintético" } })).id;
    yardB = (await h.admin.yard.create({ data: { tenant_id: tenantId, branch_id: branch.id, name: "B", address: "Sintético" } })).id;
    supplierId = (await h.admin.supplier.create({ data: { tenant_id: tenantId, name: "Fornecedor sintético" } })).id;
    creatorId = (await novoUsuario(h, tenantId, "autor", "operator")).userId;
    for (const kind of ["tenant_admin", "finance", "group"] as const) {
      // O gestor do grupo atua como tenant_admin na organização, com alcance ORGANIZATION.
      const roleKey = kind === "group" ? "tenant_admin" : kind;
      const user = await novoUsuario(h, tenantId, kind, roleKey);
      const role = (await h.admin.role.findFirst({ where: { tenant_id: tenantId, key: roleKey } }))!;
      for (const key of ["work_orders:read", "work_orders:approve", "purchase_orders:read", "purchase_quotes:read", "purchase_quotes:approve"]) {
        const permission = await ensurePermission(h.admin, key);
        await h.admin.rolePermission.upsert({ where: { role_id_permission_id: { role_id: role.id, permission_id: permission.id } }, update: {}, create: { role_id: role.id, permission_id: permission.id } });
      }
      await h.admin.userAccessScope.create({ data: { tenant_id: tenantId, user_id: user.userId, scope_type: kind === "group" ? "ORGANIZATION" : "YARD", yard_id: kind === "group" ? null : yardA, created_by: user.userId, updated_by: user.userId } });
      const session = await entrar(h, { tenantId, email: user.email, password: user.password });
      actors[kind] = portador(session.accessToken);
    }
  });
  after(async () => { if (h) await desmontarSessaoReal(h); });
  for (const entityType of ["purchase_order", "purchase_quote"] as const) {
    for (const kind of ["tenant_admin", "finance", "group"] as const) {
      for (const yard of ["own", "other", "none"] as const) {
        for (const action of ["list", "get", "approve", "reject"] as const) {
          test(`DB-${entityType}-${kind}-${yard}-${action}`, async () => {
            const data = { tenant_id: tenantId, supplier_id: supplierId, requested_by: creatorId, title: "Compra sintética", yard_id: yard === "none" ? null : yard === "own" ? yardA : yardB };
            const document = entityType === "purchase_order" ? await h.admin.purchaseOrder.create({ data }) : await h.admin.purchaseQuote.create({ data });
            const { createDefaultApprovalService } = await import("../src/modules/work-orders/approval.service.js");
            const approval = await (await createDefaultApprovalService()).request({ tenantId, entityType, entityId: document.id, requestedByUserId: creatorId, pendingReason: "Compra" });
            const allowed = kind === "group" || yard === "own";
            const path = action === "list" ? "pending" : `${approval.id}${action === "get" ? "" : `/${action}`}`;
            const auditBefore = await h.admin.auditLog.count({ where: { tenant_id: tenantId } });
            const noticesBefore = await h.admin.notification.count({ where: { tenant_id: tenantId } });
            const response = await fetch(`${h.baseUrl}/api/v1/approvals/${path}`, { method: action === "list" || action === "get" ? "GET" : "POST", headers: { ...actors[kind], "content-type": "application/json" }, ...(action === "approve" || action === "reject" ? { body: JSON.stringify({ reason: "Recusada" }) } : {}) });
            const body = await response.json();
            if (action === "list") {
              assert.equal(response.status, 200);
              assert.equal(body.data.some((row: { id: string }) => row.id === approval.id), allowed);
            } else if (!allowed) {
              assert.equal(response.status, 404, JSON.stringify(body));
              assert.equal(body.error.code, "APPROVAL_NOT_FOUND");
              assert.equal(body.error.reason, "not_found");
              assert.equal((await h.admin.operationalApproval.findFirst({ where: { tenant_id: tenantId, id: approval.id } }))?.status, "pending_approval");
              assert.equal(await h.admin.auditLog.count({ where: { tenant_id: tenantId } }), auditBefore);
              assert.equal(await h.admin.notification.count({ where: { tenant_id: tenantId } }), noticesBefore);
            } else if (entityType === "purchase_quote" && kind === "finance" && action !== "get") {
              assert.equal(response.status, 403, JSON.stringify(body));
              assert.equal(body.error.reason, "purchase_quote_spending_limit_required");
            } else {
              assert.equal(response.status, 200, JSON.stringify(body));
              assert.equal(body.data.status, action === "get" ? "pending_approval" : action === "approve" ? "approved" : "rejected");
            }
          });
        }
      }
    }
  }
}
