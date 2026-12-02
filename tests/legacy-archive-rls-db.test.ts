import "dotenv/config";

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test, { after } from "node:test";

import type { PrismaClient } from "@prisma/client";

import { createPrismaClient } from "../src/database/pg-connection.js";
import { withTenantRls } from "../src/database/rls.js";
import { PrismaLegacyArchiveRepository } from "../src/modules/legacy-archive/legacy-archive.repository.js";
import { createEphemeralRole, type EphemeralRole } from "./helpers/auth-identity-fixture.js";

const connectionString = process.env.DATABASE_URL;

if (!connectionString) {
  test("B-LEG-M14-02 · RLS do arquivo histórico exige DATABASE_URL e banco migrado", {
    skip: "Defina DATABASE_URL para executar o isolamento das três tabelas do arquivo histórico.",
  });
} else {
  type Harness = Awaited<ReturnType<typeof bootstrap>>;
  let harnessPromise: Promise<Harness> | undefined;
  const harness = (): Promise<Harness> => (harnessPromise ??= bootstrap());

  after(async () => {
    if (!harnessPromise) return;
    const h = await harnessPromise;
    try {
      if (h.tenantIds.length > 0) {
        await h.admin.$executeRawUnsafe(`DELETE FROM historical_links WHERE tenant_id = ANY($1::uuid[])`, h.tenantIds);
        await h.admin.$executeRawUnsafe(
          `DELETE FROM historical_attachments WHERE tenant_id = ANY($1::uuid[])`,
          h.tenantIds,
        );
        await h.admin.$executeRawUnsafe(`DELETE FROM historical_records WHERE tenant_id = ANY($1::uuid[])`, h.tenantIds);
        await h.admin.tenant.deleteMany({ where: { id: { in: h.tenantIds } } });
      }
    } finally {
      await h.role.drop();
      await h.admin.$disconnect();
    }
  });

  test("B-LEG-M14-02 R1: as três tabelas têm ENABLE + FORCE e política USING/WITH CHECK", async () => {
    const h = await harness();
    const rows = await h.admin.$queryRawUnsafe<
      Array<{ table: string; enabled: boolean; forced: boolean; policies: number; using_count: number; check_count: number }>
    >(
      `SELECT c.relname::text AS table,
              c.relrowsecurity AS enabled,
              c.relforcerowsecurity AS forced,
              (SELECT count(*)::int FROM pg_policies p WHERE p.schemaname = 'public' AND p.tablename = c.relname) AS policies,
              (SELECT count(*)::int FROM pg_policies p WHERE p.schemaname = 'public' AND p.tablename = c.relname
                AND p.qual LIKE '%app.current_tenant_id%') AS using_count,
              (SELECT count(*)::int FROM pg_policies p WHERE p.schemaname = 'public' AND p.tablename = c.relname
                AND p.with_check LIKE '%app.current_tenant_id%') AS check_count
         FROM pg_class c
        WHERE c.relname IN ('historical_records', 'historical_attachments', 'historical_links')
        ORDER BY c.relname`,
    );
    assert.deepEqual(
      rows,
      ["historical_attachments", "historical_links", "historical_records"].map((table) => ({
        table,
        enabled: true,
        forced: true,
        policies: 1,
        using_count: 1,
        check_count: 1,
      })),
    );
  });

  test("B-LEG-M14-02 R2: papel NOBYPASSRLS vê somente a organização corrente nas três tabelas", async () => {
    const h = await harness();
    const posture = await h.role.client.$queryRawUnsafe<Array<{ rolsuper: boolean; rolbypassrls: boolean }>>(
      "SELECT rolsuper, rolbypassrls FROM pg_roles WHERE rolname = current_user",
    );
    assert.deepEqual(posture, [{ rolsuper: false, rolbypassrls: false }]);

    const tenants = await Promise.all([newTenant(h, "a"), newTenant(h, "b"), newTenant(h, "c")]);
    const repository = new PrismaLegacyArchiveRepository(h.role.client as PrismaClient);
    const records = [];
    for (const [index, tenantId] of tenants.entries()) {
      const record = await repository.createRecord(tenantId, {
        sourceTable: "status_veiculos",
        sourceKey: "origem-compartilhada",
        recordClass: "historical",
        periodState: "closed",
        payload: { sv_id: index + 1, sv_descricao: `Situação sintética ${index + 1}` },
      });
      records.push(record);
      await repository.createAttachment(tenantId, {
        historicalRecordId: record.id,
        sourceTable: "fotos",
        sourceColumn: "ft_foto1",
        kind: "photo",
        status: "missing",
        manifestRef: `manifesto-sintetico-${index + 1}`,
      });
      await repository.createLink(tenantId, {
        historicalRecordId: record.id,
        targetEntityType: "synthetic_target",
        targetEntityId: randomUUID(),
        relation: "origin",
        matchConfidence: "exact",
      });
    }

    const withoutContext = await counts(h.role.client);
    assert.deepEqual(withoutContext, { records: 0, attachments: 0, links: 0 });

    const visibleA = await withTenantRls(h.role.client as PrismaClient, tenants[0]!, (tx) => counts(tx));
    assert.deepEqual(visibleA, { records: 1, attachments: 1, links: 1 });
    const foundA = await repository.findRecordByOrigin(tenants[0]!, "status_veiculos", "origem-compartilhada");
    assert.equal(foundA?.tenant_id, tenants[0]);

    await assert.rejects(
      repository.createAttachment(tenants[0]!, {
        historicalRecordId: records[1]!.id,
        sourceTable: "fotos",
        sourceColumn: "ft_foto1",
        kind: "photo",
        status: "missing",
      }),
      "a organização A não pode vincular anexo ao registro de B",
    );
    await assert.rejects(
      repository.createLink(tenants[0]!, {
        historicalRecordId: records[2]!.id,
        targetEntityType: "synthetic_target",
        targetEntityId: randomUUID(),
        relation: "origin",
        matchConfidence: "pending",
      }),
      "a organização A não pode vincular domínio vivo ao registro de C",
    );
  });
}

async function bootstrap() {
  const admin = createPrismaClient(connectionString!);
  const role: EphemeralRole = await createEphemeralRole(admin, connectionString!);
  return { admin, role, tenantIds: [] as string[] };
}

type Harness = Awaited<ReturnType<typeof bootstrap>>;

async function newTenant(h: Harness, tag: string): Promise<string> {
  const suffix = randomUUID().replaceAll("-", "").slice(0, 10);
  const tenant = await h.admin.tenant.create({
    data: { name: `Arquivo histórico ${tag}-${suffix}`, slug: `legacy-archive-${tag}-${suffix}` },
  });
  h.tenantIds.push(tenant.id);
  return tenant.id;
}

async function counts(client: {
  $queryRawUnsafe<T>(query: string, ...values: unknown[]): Promise<T>;
}): Promise<{ records: number; attachments: number; links: number }> {
  const [row] = await client.$queryRawUnsafe<Array<{ records: number; attachments: number; links: number }>>(
    `SELECT
       (SELECT count(*)::int FROM historical_records) AS records,
       (SELECT count(*)::int FROM historical_attachments) AS attachments,
       (SELECT count(*)::int FROM historical_links) AS links`,
  );
  return row!;
}
