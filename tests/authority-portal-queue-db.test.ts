import "dotenv/config";

import assert from "node:assert/strict";
import test from "node:test";

import { createEphemeralRole, type EphemeralRole } from "./helpers/auth-identity-fixture.js";

const connectionString = process.env.DATABASE_URL;

if (!connectionString) {
  test("authority portal queue -db requires DATABASE_URL", { skip: "PostgreSQL integration" });
} else {
  // B-LEG-M09-02 §7.6 — T-029-db: o join REAL do banco (impound_processes → work_orders.authority_unit_id)
  // sob papel efêmero NOSUPERUSER NOBYPASSRLS: devolve SÓ o escopo da unidade (raiz + descendentes);
  // OS sem unidade nunca entra (= ANY não casa NULL — fail-closed); unidade fora do escopo e linha de
  // outro tenant são invisíveis; unitIds VAZIO ⇒ página vazia sem consultar.
  test("B-LEG-M09-02 (T-029-db): fila do portal devolve só o escopo da unidade sob RLS", async () => {
    const { createPrismaClient } = await import("../src/database/pg-connection.js");
    const { PrismaAuthorityPortalQueueRepository } = await import("../src/modules/authority/authority-portal-queue.repository.js");
    const { PrismaAuthorityUnitRepository } = await import("../src/modules/authority/authority-unit.repository.js");
    const admin = createPrismaClient(connectionString);
    const suffix = `${Date.now()}-${Math.random().toString(16).slice(2)}`;
    const tenantIds: string[] = [];
    let role: EphemeralRole | undefined;

    const seedTenant = async (label: string) => {
      const tenant = await admin.tenant.create({ data: { name: `Fila portal ${label} ${suffix}`, slug: `m0902-q-${label}-${suffix}` } });
      tenantIds.push(tenant.id);
      const [profile] = await admin.$queryRaw<Array<{ id: string }>>`
        INSERT INTO jurisdiction_profiles (tenant_id, name, scope)
        VALUES (${tenant.id}::uuid, ${`Perfil ${label}`}, 'PUBLIC_AGREEMENT') RETURNING id
      `;
      return { tenantId: tenant.id, profileId: profile!.id };
    };

    const insertUnit = async (tenantId: string, name: string, parentId: string | null) => {
      const [row] = await admin.$queryRaw<Array<{ id: string }>>`
        INSERT INTO authority_units (tenant_id, kind, name, parent_unit_id, is_active)
        VALUES (${tenantId}::uuid, 'ORGAO', ${name}, ${parentId}::uuid, true) RETURNING id
      `;
      return row!.id;
    };

    const insertProcess = async (
      tenantId: string,
      profileId: string,
      unitId: string | null,
      plate: string,
      status: string,
      woCode: string,
    ) => {
      const [wo] = await admin.$queryRaw<Array<{ id: string }>>`
        INSERT INTO work_orders (tenant_id, code, title, authority_unit_id)
        VALUES (${tenantId}::uuid, ${woCode}, 'Remocao sintetica', ${unitId}::uuid) RETURNING id
      `;
      const [proc] = await admin.$queryRaw<Array<{ id: string }>>`
        INSERT INTO impound_processes
          (tenant_id, profile_id, service_order_id, origin_authority, vehicle_unidentified, status, entered_at, vehicle_plate)
        VALUES
          (${tenantId}::uuid, ${profileId}::uuid, ${wo!.id}::uuid, 'Autoridade sintetica', false, ${status}::text, now(), ${plate})
        RETURNING id
      `;
      return proc!.id;
    };
    try {
      const a = await seedTenant("a");
      const b = await seedTenant("b");
      const unitA1 = await insertUnit(a.tenantId, `Orgao A1 ${suffix}`, null);
      const unitA2 = await insertUnit(a.tenantId, `Delegacia A2 ${suffix}`, unitA1);
      const unitA3 = await insertUnit(a.tenantId, `Setor A3 ${suffix}`, null);
      const unitB1 = await insertUnit(b.tenantId, `Orgao B1 ${suffix}`, null);

      // P1 na raiz do escopo; P2 na filha; P3 FORA do escopo; P4 com OS SEM unidade (fail-closed); PB de B.
      const p1 = await insertProcess(a.tenantId, a.profileId, unitA1, "TST0A01", "ACTIVE_CUSTODY", `WO-A1-${suffix}`);
      const p2 = await insertProcess(a.tenantId, a.profileId, unitA2, "TST0A02", "RELEASED", `WO-A2-${suffix}`);
      const p3 = await insertProcess(a.tenantId, a.profileId, unitA3, "TST0A03", "ACTIVE_CUSTODY", `WO-A3-${suffix}`);
      const p4 = await insertProcess(a.tenantId, a.profileId, null, "TST0A04", "ACTIVE_CUSTODY", `WO-A4-${suffix}`);
      const pb = await insertProcess(b.tenantId, b.profileId, unitB1, "TST0B01", "ACTIVE_CUSTODY", `WO-B1-${suffix}`);

      role = await createEphemeralRole(admin, connectionString);
      const queue = new PrismaAuthorityPortalQueueRepository(role.client);
      const units = new PrismaAuthorityUnitRepository(role.client);

      const scopeA1 = await units.descendantUnitIds(a.tenantId, unitA1);
      assert.deepEqual(new Set(scopeA1), new Set([unitA1, unitA2]));

      const page = await queue.listProcesses({
        tenantId: a.tenantId,
        unitIds: scopeA1,
        statuses: ["ACTIVE_CUSTODY", "RELEASED"],
        limit: 50,
        offset: 0,
      });
      assert.deepEqual(new Set(page.items.map((item) => item.processId)), new Set([p1, p2]));
      assert.equal(page.total, 2);
      const p1Row = page.items.find((item) => item.processId === p1)!;
      assert.equal(p1Row.vehiclePlate, "TST0A01");
      assert.equal(p1Row.status, "ACTIVE_CUSTODY");

      // O filtro de estado é do banco (ANY(statuses)), não pós-filtro: só RELEASED ⇒ só P2.
      const releasedOnly = await queue.listProcesses({
        tenantId: a.tenantId,
        unitIds: scopeA1,
        statuses: ["RELEASED"],
        limit: 50,
        offset: 0,
      });
      assert.deepEqual(releasedOnly.items.map((item) => item.processId), [p2]);
      assert.equal(releasedOnly.total, 1);

      // unitIds VAZIO ⇒ vazio sem consultar (fail-closed — nunca "a organização inteira").
      assert.deepEqual(
        await queue.listProcesses({ tenantId: a.tenantId, unitIds: [], statuses: ["ACTIVE_CUSTODY"], limit: 50, offset: 0 }),
        { items: [], total: 0 },
      );

      // Binding em A com conjunto forjado contendo unidade de B: RLS + join tenant-first ⇒ vazio.
      assert.deepEqual(
        await queue.listProcesses({ tenantId: a.tenantId, unitIds: [unitB1], statuses: ["ACTIVE_CUSTODY"], limit: 50, offset: 0 }),
        { items: [], total: 0 },
      );

      // O binding correto (B) lê a própria fila — prova de que o vazio acima é isolamento, não bug.
      const ownB = await queue.listProcesses({
        tenantId: b.tenantId,
        unitIds: [unitB1],
        statuses: ["ACTIVE_CUSTODY"],
        limit: 50,
        offset: 0,
      });
      assert.deepEqual(ownB.items.map((item) => item.processId), [pb]);
      assert.equal(ownB.total, 1);
      assert.equal(Object.keys(ownB.items[0]!).includes("tenantId"), false, "DTO do banco não carrega tenant_id");
    } finally {
      try {
        if (role) await role.drop();
      } catch {
        // limpeza do papel efêmero é melhor-esforço; o sweep de órfãs do helper recolhe depois.
      }
      if (tenantIds.length > 0) {
        await admin.$transaction(async (tx) => {
          await tx.$executeRawUnsafe("SET LOCAL session_replication_role = 'replica'");
          await tx.$executeRaw`DELETE FROM impound_processes WHERE tenant_id = ANY(${tenantIds}::uuid[])`;
          await tx.$executeRaw`DELETE FROM work_orders WHERE tenant_id = ANY(${tenantIds}::uuid[])`;
          await tx.$executeRaw`DELETE FROM authority_units WHERE tenant_id = ANY(${tenantIds}::uuid[])`;
          await tx.$executeRaw`DELETE FROM jurisdiction_profiles WHERE tenant_id = ANY(${tenantIds}::uuid[])`;
          await tx.$executeRaw`DELETE FROM audit_logs WHERE tenant_id = ANY(${tenantIds}::uuid[])`;
        });
        await admin.tenant.deleteMany({ where: { id: { in: tenantIds } } });
      }
      await admin.$disconnect();
    }
  });
}