import "dotenv/config";

import assert from "node:assert/strict";
import test from "node:test";

import { createEphemeralRole, type EphemeralRole } from "./helpers/auth-identity-fixture.js";

const connectionString = process.env.DATABASE_URL;

if (!connectionString) {
  test("authority units -db requires DATABASE_URL", { skip: "PostgreSQL integration" });
} else {
  // B-LEG-M09-02 §7.6 — T-021-db..T-027-db: o cinto do BANCO do módulo de unidades/credenciais —
  // RLS ENABLE+FORCE (leitura e WITH CHECK), UNIQUE(tenant_id, username), CHECK de status e de kind,
  // FKs compostas tenant-first (pareamento cross-tenant não existe) e a CTE recursiva do escopo sob
  // papel NOSUPERUSER NOBYPASSRLS (raiz de outro tenant ⇒ VAZIO, fail-closed).
  test("B-LEG-M09-02 (T-021-db..T-027-db): RLS, UNIQUE, CHECK e FK composta de unidades/credenciais", async () => {
    const { createPrismaClient } = await import("../src/database/pg-connection.js");
    const { withTenantRls } = await import("../src/database/rls.js");
    const { PrismaAuthorityUnitRepository } = await import("../src/modules/authority/authority-unit.repository.js");
    const admin = createPrismaClient(connectionString);
    const suffix = `${Date.now()}-${Math.random().toString(16).slice(2)}`;
    const tenantIds: string[] = [];
    const unitIds: Record<string, string> = {};
    let role: EphemeralRole | undefined;

    const insertUnit = async (tenantId: string, key: string, kind: string, parentKey?: string) => {
      const rows = await admin.$queryRaw<Array<{ id: string }>>`
        INSERT INTO authority_units (tenant_id, kind, name, parent_unit_id, is_active)
        VALUES (${tenantId}::uuid, ${kind}::text, ${`Unidade ${key} ${suffix}`}, ${parentKey ? unitIds[parentKey]! : null}::uuid, true)
        RETURNING id
      `;
      unitIds[key] = rows[0]!.id;
    };

    try {
      const tenantA = await admin.tenant.create({ data: { name: `Unidades A ${suffix}`, slug: `m0902-un-a-${suffix}` } });
      const tenantB = await admin.tenant.create({ data: { name: `Unidades B ${suffix}`, slug: `m0902-un-b-${suffix}` } });
      tenantIds.push(tenantA.id, tenantB.id);

      // Árvore de A: a1 (ORGAO) → a2 (DELEGACIA) → a3 (SETOR); a4 (SETOR) pendurado direto em a1.
      await insertUnit(tenantA.id, "a1", "ORGAO");
      await insertUnit(tenantA.id, "a2", "DELEGACIA", "a1");
      await insertUnit(tenantA.id, "a3", "SETOR", "a2");
      await insertUnit(tenantA.id, "a4", "SETOR", "a1");
      await insertUnit(tenantB.id, "b1", "ORGAO");

      await admin.$executeRaw`
        INSERT INTO authority_credentials (tenant_id, authority_name, username, password_hash)
        VALUES (${tenantA.id}::uuid, 'Autoridade A', ${`ua-${suffix}`}, 'scrypt$1024$8$1$c2FsdA$aGFzaA')
      `;
      await admin.$executeRaw`
        INSERT INTO authority_credentials (tenant_id, authority_name, username, password_hash)
        VALUES (${tenantB.id}::uuid, 'Autoridade B', ${`ub-${suffix}`}, 'scrypt$1024$8$1$c2FsdA$aGFzaA')
      `;
      await admin.$executeRaw`
        INSERT INTO work_orders (tenant_id, code, title, authority_unit_id)
        VALUES (${tenantA.id}::uuid, ${`WO-A-${suffix}`}, 'Remocao sintetica A', ${unitIds.a1}::uuid)
      `;
      await admin.$executeRaw`
        INSERT INTO work_orders (tenant_id, code, title, authority_unit_id)
        VALUES (${tenantB.id}::uuid, ${`WO-B-${suffix}`}, 'Remocao sintetica B', ${unitIds.b1}::uuid)
      `;

      role = await createEphemeralRole(admin, connectionString);
      // T-021-db — RLS authority_units: sob o GUC de A só a árvore de A existe; INSERT de unidade com
      // tenant_id de B é recusado pelo braço WITH CHECK da política (transações separadas: um erro não
      // contamina o estado abortado da seguinte).
      const visibleUnits = await withTenantRls(role.client, tenantA.id, (tx) =>
        tx.$queryRaw<Array<{ id: string }>>`SELECT id FROM authority_units`,
      );
      assert.deepEqual(
        new Set(visibleUnits.map((row) => row.id)),
        new Set([unitIds.a1, unitIds.a2, unitIds.a3, unitIds.a4]),
      );
      await assert.rejects(
        () => withTenantRls(role.client, tenantA.id, (tx) => tx.$executeRaw`
          INSERT INTO authority_units (tenant_id, kind, name)
          VALUES (${tenantB.id}::uuid, 'ORGAO', 'Invasao de escopo')
        `),
        /row-level security|42501/i,
      );

      // T-022-db — RLS authority_credentials: mesmo cinto (leitura e escrita).
      const visibleCreds = await withTenantRls(role.client, tenantA.id, (tx) =>
        tx.$queryRaw<Array<{ username: string }>>`SELECT username FROM authority_credentials`,
      );
      assert.deepEqual(visibleCreds.map((row) => row.username), [`ua-${suffix}`]);
      await assert.rejects(
        () => withTenantRls(role.client, tenantA.id, (tx) => tx.$executeRaw`
          INSERT INTO authority_credentials (tenant_id, authority_name, username, password_hash)
          VALUES (${tenantB.id}::uuid, 'Autoridade B', ${`forjada-${suffix}`}, 'scrypt$1024$8$1$c2FsdA$aGFzaA')
        `),
        /row-level security|42501/i,
      );

      // T-023-db — UNIQUE(tenant_id, username): duplicata rejeitada pelo índice único.
      await assert.rejects(
        () => withTenantRls(role.client, tenantA.id, (tx) => tx.$executeRaw`
          INSERT INTO authority_credentials (tenant_id, authority_name, username, password_hash)
          VALUES (${tenantA.id}::uuid, 'Autoridade A', ${`ua-${suffix}`}, 'scrypt$1024$8$1$c2FsdA$aGFzaA')
        `),
        /authority_credentials_tenant_id_username_key|duplicate key/i,
      );

      // T-024-db — CHECK de status: 'INVALIDO' rejeitado pelo predicado do banco.
      await assert.rejects(
        () => withTenantRls(role.client, tenantA.id, (tx) => tx.$executeRaw`
          INSERT INTO authority_credentials (tenant_id, authority_name, username, password_hash, status)
          VALUES (${tenantA.id}::uuid, 'Autoridade A', ${`uc-${suffix}`}, 'scrypt$1024$8$1$c2FsdA$aGFzaA', 'INVALIDO')
        `),
        /authority_credentials_status_chk/i,
      );

      // T-025-db — CHECK de kind da unidade: 'INVALIDO' rejeitado.
      await assert.rejects(
        () => withTenantRls(role.client, tenantA.id, (tx) => tx.$executeRaw`
          INSERT INTO authority_units (tenant_id, kind, name)
          VALUES (${tenantA.id}::uuid, 'INVALIDO', 'Especie invalida')
        `),
        /authority_units_kind_chk/i,
      );
      // T-026-db — FKs compostas tenant-first: parear tenant A com unidade de B não existe como linha —
      // o INSERT é rejeitado nas DUAS tabelas que referenciam authority_units (credenciais e OS).
      await assert.rejects(
        () => admin.$executeRaw`
          INSERT INTO authority_credentials (tenant_id, authority_name, username, password_hash, authority_unit_id)
          VALUES (${tenantA.id}::uuid, 'Autoridade A', ${`ud-${suffix}`}, 'scrypt$1024$8$1$c2FsdA$aGFzaA', ${unitIds.b1}::uuid)
        `,
        /authority_credentials_tenant_id_authority_unit_id_fkey|foreign key/i,
      );
      await assert.rejects(
        () => admin.$executeRaw`
          INSERT INTO work_orders (tenant_id, code, title, authority_unit_id)
          VALUES (${tenantA.id}::uuid, ${`WO-X-${suffix}`}, 'OS com unidade de outro tenant', ${unitIds.b1}::uuid)
        `,
        /work_orders_tenant_id_authority_unit_id_fkey|foreign key/i,
      );

      // T-027-db — CTE recursiva sob RLS (papel NOSUPERUSER NOBYPASSRLS): devolve SÓ a subárvore do
      // tenant corrente; filha não puxa o pai; raiz de outro tenant ⇒ VAZIO (fail-closed).
      const units = new PrismaAuthorityUnitRepository(role.client);
      assert.deepEqual(
        new Set(await units.descendantUnitIds(tenantA.id, unitIds.a1!)),
        new Set([unitIds.a1, unitIds.a2, unitIds.a3, unitIds.a4]),
      );
      assert.deepEqual(
        new Set(await units.descendantUnitIds(tenantA.id, unitIds.a2!)),
        new Set([unitIds.a2, unitIds.a3]),
      );
      assert.deepEqual(await units.descendantUnitIds(tenantA.id, unitIds.b1!), []);
      assert.deepEqual(new Set(await units.descendantUnitIds(tenantB.id, unitIds.b1!)), new Set([unitIds.b1]));
    } finally {
      try {
        if (role) await role.drop();
      } catch {
        // limpeza do papel efêmero é melhor-esforço; o sweep de órfãs do helper recolhe depois.
      }
      if (tenantIds.length > 0) {
        await admin.$transaction(async (tx) => {
          await tx.$executeRawUnsafe("SET LOCAL session_replication_role = 'replica'");
          await tx.$executeRaw`DELETE FROM work_orders WHERE tenant_id = ANY(${tenantIds}::uuid[])`;
          await tx.$executeRaw`DELETE FROM authority_credentials WHERE tenant_id = ANY(${tenantIds}::uuid[])`;
          await tx.$executeRaw`DELETE FROM authority_units WHERE tenant_id = ANY(${tenantIds}::uuid[])`;
          await tx.$executeRaw`DELETE FROM audit_logs WHERE tenant_id = ANY(${tenantIds}::uuid[])`;
        });
        await admin.tenant.deleteMany({ where: { id: { in: tenantIds } } });
      }
      await admin.$disconnect();
    }
  });
}