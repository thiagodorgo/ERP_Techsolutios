import "./fixtures/legacy-m01/prisma-mode.js";

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { Server } from "node:http";
import test from "node:test";

import { createPrismaClient } from "../src/database/pg-connection.js";
import { closeServer, createEphemeralRole, getBaseUrl, type EphemeralRole } from "./helpers/auth-identity-fixture.js";
import { ensurePermission } from "./helpers/db-permissions.js";

type Client = ReturnType<typeof createPrismaClient>;

async function seedYards(admin: Client, tenantId: string, labels: readonly ("A" | "B" | "C")[]) {
  const branch = await admin.branch.create({ data: { tenant_id: tenantId, name: "Filial F09", code: "F09" } });
  const profile = await admin.jurisdictionProfile.create({
    data: { tenant_id: tenantId, name: "Autoridade F09", scope: "PUBLIC_AGREEMENT" },
  });
  const entries = [];
  for (const label of labels) {
    const yard = await admin.yard.create({
      data: { tenant_id: tenantId, branch_id: branch.id, name: `Pátio ${label}`, address: `Rua ${label}` },
    });
    const plate = `FQ${label}1${label}01`;
    const enteredAt = new Date(label === "B" ? "2025-11-04T12:00:00Z" : "2025-11-05T12:00:00Z");
    const [process] = await admin.$queryRaw<[{ id: string }]>`
      INSERT INTO impound_processes (
        tenant_id, branch_id, profile_id, yard_id, vehicle_plate, origin_authority, vehicle_unidentified,
        status, entered_at, regime_scope, regime_owner_notif_days, regime_notice_edict_day,
        regime_auction_eligible_day, regime_auction_edict_business_days, regime_daily_model,
        regime_daily_cap, regime_release_requirements
      ) VALUES (
        ${tenantId}::uuid, ${branch.id}::uuid, ${profile.id}::uuid, ${yard.id}::uuid, ${plate}, 'Autoridade F09', false,
        'ACTIVE_CUSTODY', ${enteredAt}, 'PUBLIC_AGREEMENT', 1, 2, 30, 5, 'CALENDAR_DAY', '0', '{}'::jsonb
      ) RETURNING id
    `;
    entries.push({ yardId: yard.id, processId: process.id, plate });
  }
  return { branchId: branch.id, entries };
}

type Entry = Awaited<ReturnType<typeof seedYards>>["entries"][number];

test("T-F09-DB · total, próximo prazo e CSV respeitam o mesmo recorte na rota HTTP", async () => {
  const url = process.env.DATABASE_URL;
  assert.ok(url, "DATABASE_URL do Postgres descartável é obrigatória");
  const admin = createPrismaClient(url);
  let role: EphemeralRole | undefined;
  let server: Server | undefined;
  try {
    role = await createEphemeralRole(admin, url);
    const posture = await role.client.$queryRaw<Array<{ rolsuper: boolean; rolbypassrls: boolean }>>`
      SELECT rolsuper, rolbypassrls FROM pg_roles WHERE rolname = current_user
    `;
    assert.deepEqual(posture, [{ rolsuper: false, rolbypassrls: false }]);

    const createTenant = (label: string) => admin.tenant.create({
      data: { name: `Organização F09 ${label}`, slug: `f09-${label}-${randomUUID()}`, modules: ["patios"] },
    });
    const tenant = await createTenant("principal");
    const otherTenant = await createTenant("externa");
    const { branchId, entries: [a, b] } = await seedYards(admin, tenant.id, ["A", "B"]);
    const { entries: [other] } = await seedYards(admin, otherTenant.id, ["C"]);
    assert.ok(a && b && other);

    const manager = await admin.role.create({
      data: { tenant_id: tenant.id, key: "manager", name: "Gerente F09", scope: "TENANT" },
    });
    for (const key of ["impound:read", "impound:read_dashboard", "reports:export"]) {
      const permission = await ensurePermission(admin, key);
      await admin.rolePermission.create({ data: { role_id: manager.id, permission_id: permission.id } });
    }

    // O mesmo papel isola o efeito da concessão e da filial legada no resultado.
    async function createUser(label: string, legacyBranchId?: string) {
      const user = await admin.user.create({
        data: {
          tenant_id: tenant.id, branch_id: legacyBranchId, name: label,
          email: `f09-${label}-${randomUUID()}@example.invalid`, status: "active",
        },
      });
      await admin.userRoleAssignment.create({ data: { tenant_id: tenant.id, user_id: user.id, role_id: manager.id } });
      return user;
    }
    const userA = await createUser("patio");
    const userOrg = await createUser("organizacao");
    const userBranch = await createUser("filial", branchId);
    const userWithoutScope = await createUser("sem-alcance");
    await admin.userAccessScope.create({
      data: { tenant_id: tenant.id, user_id: userA.id, scope_type: "YARD", yard_id: a.yardId, created_by: userA.id, updated_by: userA.id },
    });
    await admin.userAccessScope.create({
      data: { tenant_id: tenant.id, user_id: userOrg.id, scope_type: "ORGANIZATION", created_by: userOrg.id, updated_by: userOrg.id },
    });

    Object.assign(globalThis, { prisma: role.client });
    const [{ createApp }, { signAccessToken }, { createCoreSaasService }] = await Promise.all([
      import("../src/app.js"),
      import("../src/modules/auth/index.js"),
      import("../src/modules/core-saas/core-saas-runtime.js"),
    ]);
    server = createApp(await createCoreSaasService()).listen(0, "127.0.0.1");
    const base = await getBaseUrl(server);
    const tokenFor = (user: typeof userA) =>
      signAccessToken({ user_id: user.id, tenant_id: tenant.id, email: user.email, roles: ["manager"] });

    function request(token: string, format?: "csv", yardId?: string) {
      const query = new URLSearchParams({ startDate: "2025-11-01", endDate: "2025-11-30" });
      if (format) query.set("format", format);
      if (yardId) query.set("yardId", yardId);
      return fetch(`${base}/api/v1/patios/dashboard/summary?${query}`, { headers: { authorization: `Bearer ${token}` } });
    }

    async function verify(token: string, entries: Entry[], nextProcessId: string | undefined, yardId?: string) {
      const json = await request(token, undefined, yardId);
      const body = await json.json() as { data: {
        totalProcesses: number;
        occupancy: { yardId: string }[];
        deadlineAlerts: { processId: string }[];
        statistics: { analyticalList: { processId: string }[] };
      } };
      assert.equal(json.status, 200, JSON.stringify(body));
      const data = body.data;
      assert.equal(data.totalProcesses, entries.length, "total do resumo");
      assert.deepEqual(data.occupancy.map((row) => row.yardId).sort(), entries.map((entry) => entry.yardId).sort());
      assert.equal(data.deadlineAlerts[0]?.processId, nextProcessId, "primeiro prazo do resumo");
      const expectedIds = entries.map((entry) => entry.processId).sort();
      assert.deepEqual([...new Set(data.deadlineAlerts.map((row) => row.processId))].sort(), expectedIds);
      assert.deepEqual(data.statistics.analyticalList.map((row) => row.processId).sort(), expectedIds);

      const csv = await request(token, "csv", yardId);
      const payload = await csv.text();
      assert.equal(csv.status, 200, payload);
      assert.match(csv.headers.get("content-type") ?? "", /^text\/csv\b/i);
      const rows = payload.trim().split(/\r?\n/).slice(1);
      assert.equal(rows.pop()?.split(";")[0], "TOTAL");
      const plates = rows.map((row) => row.split(";")[0]);
      assert.deepEqual(plates.sort(), entries.map((entry) => entry.plate).sort());
    }

    const tokenA = await tokenFor(userA);
    const tokenOrg = await tokenFor(userOrg);
    await verify(tokenA, [a], a.processId);
    await verify(tokenA, [a], a.processId, a.yardId);
    await verify(tokenOrg, [a, b], b.processId);
    await verify(tokenOrg, [a], a.processId, a.yardId);
    await verify(await tokenFor(userBranch), [a, b], b.processId);
    await verify(await tokenFor(userWithoutScope), [], undefined);

    const missingYard = randomUUID();
    for (const format of [undefined, "csv"] as const) {
      async function unavailable(token: string, yardId: string) {
        const response = await request(token, format, yardId);
        const body = await response.json() as { error: { reason: string } };
        assert.equal(response.status, 404, JSON.stringify(body));
        assert.equal(body.error.reason, "yard_not_found");
        return body;
      }
      const missing = await unavailable(tokenA, missingYard);
      assert.deepEqual(await unavailable(tokenA, b.yardId), missing);
      assert.deepEqual(await unavailable(tokenA, other.yardId), missing);
      assert.deepEqual(await unavailable(tokenOrg, other.yardId), missing);
    }
  } finally {
    try {
      if (server) await closeServer(server);
    } finally {
      try {
        await role?.drop();
      } finally {
        await admin.$disconnect();
      }
    }
  }
});
