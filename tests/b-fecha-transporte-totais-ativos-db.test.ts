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

const connectionString = process.env.DATABASE_URL;
if (!connectionString) {
  test("F5a totais ativos requer banco migrado", { skip: "Executado no backend-postgres do CI." });
} else {
  test("CA-13 · totais HTTP por autorização incluem todos os ativos além da página", async (t) => {
    // Congelar no instante de início mantém a sessão válida e fixa o relógio das consultas.
    const now = Date.now();
    t.mock.timers.enable({ apis: ["Date"], now });
    let h: Awaited<ReturnType<typeof montarSessaoReal>> | undefined;
    try {
      h = await montarSessaoReal(connectionString);
      const admin = h.admin;
      const role = await ensureSharedGlobalRole(admin, { key: "tenant_admin" });
      if (role.created) h.createdGlobalRoleIds.push(role.id);
      const { tenantId } = await novaOrganizacao(h, "reb-totais");
      await admin.$executeRawUnsafe(`UPDATE tenants SET modules = $1::text[] WHERE id = $2::uuid`, [...TODOS_OS_MODULOS], tenantId);
      const user = await novoUsuario(h, tenantId, "totais", "tenant_admin");
      const localRole = await admin.role.findFirstOrThrow({ where: { tenant_id: tenantId, key: "tenant_admin" } });
      const permission = await ensurePermission(admin, "provider_vehicles:read");
      if (!(await admin.rolePermission.findFirst({ where: { role_id: localRole.id, permission_id: permission.id } }))) {
        await admin.rolePermission.create({ data: { role_id: localRole.id, permission_id: permission.id } });
      }
      await admin.userAccessScope.create({ data: { tenant_id: tenantId, user_id: user.userId, scope_type: "ORGANIZATION", created_by: user.userId, updated_by: user.userId } });
      const session = await entrar(h, { tenantId, email: user.email, password: user.password });
      const branch = await admin.branch.create({ data: { tenant_id: tenantId, name: "Filial", code: `T${randomUUID().slice(0, 6)}` } });
      const yard = await admin.yard.create({ data: { tenant_id: tenantId, branch_id: branch.id, name: "Pátio", address: "Sintético" } });
      const supplier = await admin.supplier.create({ data: { tenant_id: tenantId, name: "Prestador sintético", status: "active" } });

      const day = 24 * 60 * 60 * 1000;
      const groups = [
        { filter: "none", count: 130, until: null },
        { filter: "expired", count: 3, until: new Date(now - 30 * day) },
        { filter: "expiring", count: 4, until: new Date(now + day) },
        { filter: "valid", count: 5, until: new Date(now + 90 * day) },
      ] as const;
      let sequence = 0;
      const rows = groups.flatMap((group) => Array.from({ length: group.count }, () => {
        const n = sequence++;
        return { tenant_id: tenantId, branch_id: branch.id, yard_id: yard.id, supplier_id: supplier.id, plate: `T${String(n).padStart(6, "0")}`, kind: "RAMPA" as const, is_active: true, authorized_until: group.until, created_at: new Date(now - n * 1000) };
      }));
      for (const group of [groups[0], groups[1]]) {
        const n = sequence++;
        rows.push({ tenant_id: tenantId, branch_id: branch.id, yard_id: yard.id, supplier_id: supplier.id, plate: `T${String(n).padStart(6, "0")}`, kind: "RAMPA", is_active: false, authorized_until: group.until, created_at: new Date(now + n * 1000) });
      }
      await admin.providerVehicle.createMany({ data: rows });

      for (const group of groups) {
        const seen = new Set<string>();
        for (const offset of [0, 1, group.count - 1]) {
          const response = await fetch(`${h.baseUrl}/api/v1/provider-vehicles?authorization=${group.filter}&is_active=true&limit=1&offset=${offset}`, { headers: portador(session.accessToken) });
          const body = await response.json() as { items: Array<{ id: string; isActive: boolean; authorizationStatus: string }>; pagination: { total: number; limit: number; offset: number } };
          assert.equal(response.status, 200, JSON.stringify(body));
          assert.equal(body.pagination.total, group.count, `${group.filter}, offset ${offset}: total deve contar todos os ativos`);
          assert.equal(body.pagination.limit, 1);
          assert.equal(body.pagination.offset, offset);
          assert.equal(body.items.length, 1);
          assert.equal(body.items[0]!.isActive, true);
          assert.equal(body.items[0]!.authorizationStatus, group.filter.toUpperCase());
          seen.add(body.items[0]!.id);
        }
        assert.equal(seen.size, 3, `${group.filter}: páginas distintas preservam o filtro`);
      }
    } finally {
      t.mock.timers.reset();
      if (h) await desmontarSessaoReal(h);
    }
  });
}
