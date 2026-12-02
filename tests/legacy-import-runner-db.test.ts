import "dotenv/config";

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import test, { after } from "node:test";

import type { PrismaClient } from "@prisma/client";

import { createPrismaClient } from "../src/database/pg-connection.js";
import { withTenantRls } from "../src/database/rls.js";
import { LegacyImportBatchRunner } from "../src/modules/legacy-import/import-batch.runner.js";
import { compileLegacyColumnPlan, type LegacyColumnInventoryRow } from "../src/modules/legacy-import/legacy-column-plan.js";
import { PrismaLegacyImportRepository } from "../src/modules/legacy-import/legacy-import-prisma.repository.js";
import { createEphemeralRole, type EphemeralRole } from "./helpers/auth-identity-fixture.js";

const connectionString = process.env.DATABASE_URL;

if (!connectionString) {
  test("B-LEG-M14-05 · runner exige DATABASE_URL e banco migrado", { skip: "Executado no backend-postgres do CI." });
} else {
  type Harness = Awaited<ReturnType<typeof bootstrap>>;
  let harnessPromise: Promise<Harness> | undefined;
  const harness = (): Promise<Harness> => (harnessPromise ??= bootstrap());

  after(async () => {
    if (!harnessPromise) return;
    const h = await harnessPromise;
    const all = [h.tenantA, h.tenantB, ...h.extraTenants];
    await h.admin.historicalAttachment.deleteMany({ where: { tenant_id: { in: all } } });
    await h.admin.historicalRecord.deleteMany({ where: { tenant_id: { in: all } } });
    await h.admin.legacyRecordMap.deleteMany({ where: { tenant_id: { in: all } } });
    await h.admin.legacyImportIssue.deleteMany({ where: { tenant_id: { in: all } } });
    await h.admin.legacyImportBatch.deleteMany({ where: { tenant_id: { in: all } } });
    await h.admin.branch.deleteMany({ where: { tenant_id: { in: all } } });
    await h.admin.tenant.deleteMany({ where: { id: { in: all } } });
    await h.role.drop();
    await h.admin.$disconnect();
  });

  test("B-LEG-M14-05 C1/C2/C3/C5: carga e replay fecham contagem sob RLS sem escrever em B", async () => {
    const h = await harness();
    const runner = new LegacyImportBatchRunner(new PrismaLegacyImportRepository(h.role.client as PrismaClient));
    const columns = compileLegacyColumnPlan(readInventory());
    const tables = syntheticTables(columns);
    const input = {
      tenantId: h.tenantA,
      sourceSystem: "legacy-synthetic",
      sourceSnapshot: "synthetic-db-snapshot",
      extractorVersion: "extractor-v1",
      transformerVersion: "transformer-v1",
      dictionaryVersion: "dictionary-v1",
      scope: "archive" as const,
      columns,
      tables,
      manifest: syntheticManifest(tables),
      sourceOrganizationMapVersion: "synthetic-approved-map-v1",
      sourceOrganizationMap: {},
    };
    const first = await runner.run(input);
    assert.equal(first.state, "done");
    assert.equal(first.rows_read, 21n);
    assert.equal(first.rows_written, 21n);
    assert.deepEqual(first.checkpoint, { nextTableIndex: 27, complete: true });

    const replay = await runner.run({ ...input, existingBatchId: first.id });
    assert.equal(replay.rows_written, 21n);
    assert.equal(await h.admin.historicalRecord.count({ where: { tenant_id: h.tenantA } }), 21);
    assert.equal(await h.admin.historicalRecord.count({ where: { tenant_id: h.tenantB } }), 0);
  });

  test("B-LEG-M14-05 A3: as colunas record_map viram LegacyRecordMap da organização A, sem duplicar no replay e sem escrever em B", async () => {
    const h = await harness();
    const runner = new LegacyImportBatchRunner(new PrismaLegacyImportRepository(h.role.client as PrismaClient));
    const columns = compileLegacyColumnPlan(readInventory());
    const tables = syntheticTables(columns);
    const tenantA = await freshTenant(h, "a3");
    const input = baseInput(tenantA, columns, tables);
    const first = await runner.run(input);
    let expected = 0;
    for (const table of tables) {
      for (const row of table.rows) {
        for (const column of columns.filter((item) => item.table === table.name && item.destination === "record_map")) {
          const value = (row as Record<string, unknown>)[column.column];
          if (value !== null && value !== "") expected += 1;
        }
      }
    }
    assert.ok(expected > 0, "o lote sintético exercita colunas record_map");
    const maps = await h.admin.legacyRecordMap.findMany({ where: { tenant_id: tenantA, import_batch_id: first.id } });
    assert.equal(maps.length, expected);
    const recordIds = new Set((await h.admin.historicalRecord.findMany({ where: { tenant_id: tenantA }, select: { id: true } })).map((r) => r.id));
    assert.ok(maps.every((map) => map.target_model === "HistoricalRecord" && recordIds.has(map.target_id)), "todo mapa aponta para registro de A");
    assert.ok(maps.every((map) => columns.some((item) => item.itemId === map.source_table && item.destination === "record_map")));

    await runner.run({ ...input, existingBatchId: first.id });
    const second = await runner.run({ ...input, sourceSnapshot: "synthetic-db-snapshot-replay" });
    assert.equal(second.state, "done");
    assert.equal(await h.admin.legacyRecordMap.count({ where: { tenant_id: tenantA } }), expected, "replay, mesmo em lote novo, não duplica o de-para");
    assert.equal(await h.admin.legacyRecordMap.count({ where: { tenant_id: h.tenantB } }), 0);
  });

  test("B-LEG-M14-05 A1: de-para com filial de B na carga de A é recusado e nada é escrito; a filial de A é aceita", async () => {
    const h = await harness();
    const runner = new LegacyImportBatchRunner(new PrismaLegacyImportRepository(h.role.client as PrismaClient));
    const columns = compileLegacyColumnPlan(readInventory());
    const tenantA = await freshTenant(h, "a1");
    const branchA = (await h.admin.branch.create({ data: { tenant_id: tenantA, name: "Filial sintética A", code: "SA" } })).id;
    const tables = syntheticTables(columns).map((table) =>
      table.name === "status_veiculos"
        ? { ...table, rows: table.rows.map((row) => ({ ...row, sv_empresa: "2" })) }
        : table,
    );
    const input = baseInput(tenantA, columns, tables);

    await assert.rejects(
      runner.run({ ...input, sourceOrganizationMap: { "2": h.branchB } }),
      /legacy_import_branch_outside_tenant:2$/,
    );
    assert.equal(await h.admin.legacyImportBatch.count({ where: { tenant_id: tenantA } }), 0, "nenhum lote criado");
    assert.equal(await h.admin.historicalRecord.count({ where: { tenant_id: tenantA } }), 0, "nada escrito em A");
    assert.equal(await h.admin.historicalRecord.count({ where: { branch_id: h.branchB } }), 0, "a filial de B não recebe nada");

    const ok = await runner.run({ ...input, sourceOrganizationMap: { "2": branchA } });
    assert.equal(ok.state, "done");
    const saved = await h.admin.historicalRecord.findFirst({ where: { tenant_id: tenantA, source_table: "status_veiculos" } });
    assert.equal(saved?.branch_id, branchA);
  });

  test("B-LEG-M14-05 A1 (banco): a FK composta recusa filial de B num registro de A mesmo sem passar pelo runner", async () => {
    const h = await harness();
    const tenantA = await freshTenant(h, "fk");
    const branchA = (await h.admin.branch.create({ data: { tenant_id: tenantA, name: "Filial sintética FK", code: "SFK" } })).id;
    const insert = (branchId: string, key: string) =>
      withTenantRls(h.role.client as PrismaClient, tenantA, (tx) =>
        tx.historicalRecord.create({
          data: {
            tenant_id: tenantA,
            source_system: "legacy-synthetic",
            source_table: "bloqueios",
            source_key: key,
            record_class: "historical",
            period_state: "historical",
            branch_id: branchId,
            payload: { bl_id: key },
            payload_schema_version: "bloqueios@1",
          },
        }),
      );
    const isFkViolation = (error: unknown) =>
      typeof error === "object" && error !== null && "code" in error && (error as { code: string }).code === "P2003";
    await assert.rejects(insert(h.branchB, "fk-b"), isFkViolation, "filial de B num registro de A");
    await assert.rejects(insert(randomUUID(), "fk-x"), isFkViolation, "filial inexistente");
    const saved = await insert(branchA, "fk-a");
    assert.equal(saved.branch_id, branchA);
    const [fk] = await h.admin.$queryRawUnsafe<Array<{ def: string }>>(
      `SELECT pg_get_constraintdef(oid) AS def FROM pg_constraint WHERE conname = 'historical_records_tenant_id_branch_id_fkey'`,
    );
    assert.match(fk?.def ?? "", /FOREIGN KEY \(tenant_id, branch_id\) REFERENCES branches\(tenant_id, id\)/);
  });

  test("B-LEG-M14-05 A2 (D-M14-03): data impossível grava data nula, original no payload, período indeterminado e pendência no lote", async () => {
    const h = await harness();
    const runner = new LegacyImportBatchRunner(new PrismaLegacyImportRepository(h.role.client as PrismaClient));
    const columns = compileLegacyColumnPlan(readInventory());
    const tenantA = await freshTenant(h, "a2");
    const tables = syntheticTables(columns).map((table) =>
      table.name === "log"
        ? { ...table, businessDateColumn: "lg_data", rows: table.rows.map((row) => ({ ...row, lg_data: "1434-99-99" })) }
        : table.name === "webhook"
          ? { ...table, businessDateColumn: "wh_data", rows: table.rows.map((row) => ({ ...row, wh_data: "2026-01-31" })) }
          : table,
    );
    const batch = await runner.run(baseInput(tenantA, columns, tables));
    assert.equal(batch.state, "done");
    assert.equal(batch.rows_read, 21n);
    assert.equal(batch.rows_held, 1n);
    assert.equal(batch.rows_written, 20n);
    const held = await h.admin.historicalRecord.findFirst({ where: { tenant_id: tenantA, source_table: "log" } });
    assert.equal(held?.business_date, null);
    assert.equal(held?.period_state, "undetermined");
    assert.equal((held?.payload as Record<string, unknown>).lg_data, "1434-99-99");
    const valid = await h.admin.historicalRecord.findFirst({ where: { tenant_id: tenantA, source_table: "webhook" } });
    assert.equal(valid?.business_date?.toISOString().slice(0, 10), "2026-01-31");
    assert.equal(valid?.period_state, "historical");
  });

  function baseInput(tenantId: string, columns: ReturnType<typeof compileLegacyColumnPlan>, tables: ReturnType<typeof syntheticTables>) {
    return {
      tenantId,
      sourceSystem: "legacy-synthetic",
      sourceSnapshot: "synthetic-db-snapshot",
      extractorVersion: "extractor-v1",
      transformerVersion: "transformer-v1",
      dictionaryVersion: "dictionary-v1",
      scope: "archive" as const,
      columns,
      tables,
      manifest: syntheticManifest(tables),
      sourceOrganizationMapVersion: "synthetic-approved-map-v1",
      sourceOrganizationMap: {} as Record<string, string>,
    };
  }

  async function freshTenant(h: Harness, label: string): Promise<string> {
    const suffix = randomUUID().replaceAll("-", "").slice(0, 10);
    const tenant = await h.admin.tenant.create({ data: { name: `Legado sintético ${label} ${suffix}`, slug: `legacy-run-${label}-${suffix}` } });
    h.extraTenants.push(tenant.id);
    return tenant.id;
  }

  function syntheticTables(columns: ReturnType<typeof compileLegacyColumnPlan>) {
    const byTable = new Map<string, ReturnType<typeof compileLegacyColumnPlan>[number][]>();
    for (const column of columns) {
      byTable.set(column.table, [...(byTable.get(column.table) ?? []), column]);
    }
    return [...byTable.keys()].sort().map((name) => {
      const selected = byTable.get(name)!;
      const key = selected.find((column) => column.destination !== "structure_only" && column.destination !== "money_transport")?.column ?? selected[0]!.column;
      const usable = selected.some((column) => column.destination !== "structure_only" && column.destination !== "money_transport");
      const rows = usable
        ? [Object.fromEntries(selected.map((column) => [
            column.column,
            column.column === key ? "1" : column.destination === "structure_only" || column.destination === "money_transport" || /(?:^|_)empresa$|(?:^|_)matriz$/.test(column.column) ? "" : `synthetic-${column.column}`,
          ]))]
        : [];
      return { name, keyColumns: [key], rows };
    });
  }

  function syntheticManifest(tables: readonly { name: string; rows: readonly unknown[] }[]): Record<string, number> {
    return Object.fromEntries(tables.map((table) => [table.name, table.rows.length]));
  }

  async function bootstrap() {
    const admin = createPrismaClient(connectionString!);
    const role: EphemeralRole = await createEphemeralRole(admin, connectionString!);
    const suffix = randomUUID().replaceAll("-", "").slice(0, 10);
    const [a, b] = await Promise.all([
      admin.tenant.create({ data: { name: `Legado sintético A ${suffix}`, slug: `legacy-run-a-${suffix}` } }),
      admin.tenant.create({ data: { name: `Legado sintético B ${suffix}`, slug: `legacy-run-b-${suffix}` } }),
    ]);
    const branchB = (await admin.branch.create({ data: { tenant_id: b.id, name: "Filial sintética B", code: "SB" } })).id;
    return { admin, role, tenantA: a.id, tenantB: b.id, branchB, extraTenants: [] as string[] };
  }
}

function readInventory(): readonly LegacyColumnInventoryRow[] {
  return readFileSync(new URL("../docs/migracao-legado/inventario-esquema-m14.csv", import.meta.url), "utf8")
    .replaceAll("\r\n", "\n").trimEnd().split("\n").slice(1).map((line) => {
      const fields = line.split(";");
      return { itemId: fields[0]!, description: fields[3]!, usage: fields[5]! };
    });
}
