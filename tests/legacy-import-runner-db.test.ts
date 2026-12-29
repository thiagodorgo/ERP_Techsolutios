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
import { planLegacyGeography } from "../src/modules/legacy-import/importers/geographic.js";
import { ensureGlobalGeographicCatalog } from "../src/modules/registry/geographic-codes/geographic-catalog-platform.writer.js";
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
    await h.admin.geographicCode.deleteMany({ where: { tenant_id: { in: all } } });
    for (const id of all) await h.admin.$executeRawUnsafe("DELETE FROM legacy_import_tenant_branch_bindings WHERE tenant_id = $1::uuid", id);
    await h.admin.branch.deleteMany({ where: { tenant_id: { in: all } } });
    await h.admin.tenant.deleteMany({ where: { id: { in: all } } });
    await h.role.drop();
    await h.admin.$disconnect();
  });

  test("F10a: criação direta e com lease persistem a identidade do pátio", async () => {
    const h = await harness();
    const tenantId = await freshTenant(h, "yard-scope");
    const repository = new PrismaLegacyImportRepository(h.role.client as PrismaClient);
    const input = {
      sourceSnapshot: "synthetic-yard-snapshot",
      extractorVersion: "extractor-v1",
      transformerVersion: "transformer-v1",
      dictionaryVersion: "dictionary-v1",
      scope: "archive" as const,
    };

    const planned = await repository.createBatch(tenantId, { ...input, targetYardLegacyId: "7" });
    const { batch: running, lease } = await repository.createBatchAndAcquireLease(tenantId, { ...input, targetYardLegacyId: "8" });
    await repository.failBatchAndReleaseLease(tenantId, running.id, lease);
    const unscoped = await repository.createBatch(tenantId, input);
    const { batch: unscopedRunning, lease: unscopedLease } = await repository.createBatchAndAcquireLease(tenantId, input);
    await repository.failBatchAndReleaseLease(tenantId, unscopedRunning.id, unscopedLease);

    for (const [id, target] of [[planned.id, "7"], [running.id, "8"], [unscoped.id, null], [unscopedRunning.id, null]] as const) {
      const persisted = await repository.findBatch(tenantId, id);
      assert.ok(persisted);
      assert.equal(persisted.tenant_id, tenantId);
      assert.equal(persisted.target_yard_legacy_id, target);
    }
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
    assert.deepEqual(first.checkpoint, {
      nextTableIndex: 27, lastTable: "webhook", complete: true,
      issueSummary: {
        openBlocking: 0,
        reasons: [{ code: "TEST_ROW", count: 1, reason: "Linha de teste preservada e excluída dos totais.", severity: "info" }],
      },
    });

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

  test("T-DB-06 M09 resolve cidade pelo mapa geográfico produzido antes", async () => {
    const h = await harness();
    const tenantId = await freshTenant(h, "geo-m09");
    const repository = new PrismaLegacyImportRepository(h.role.client as PrismaClient);
    const originalM09 = repository.projectM09Foundation.bind(repository);
    repository.projectM09Foundation = async (tenant, input, lease) => {
      const map = await h.admin.legacyRecordMap.findFirst({
        where: {
          tenant_id: tenantId,
          source_system: "legacy-synthetic",
          source_table: "cidades",
          source_key: "17",
          target_model: "GeographicCode",
        },
      });
      assert.ok(map, "o mapa de cidades precisa existir antes de o M09 iniciar");
      return originalM09(tenant, input, lease);
    };
    const runner = new LegacyImportBatchRunner(repository);
    const columns = compileLegacyColumnPlan(readInventory());
    const tables = syntheticTables(columns);
    const geographicProjection = planLegacyGeography({
      sourceSystem: "legacy-synthetic",
      version: `test-m09-${randomUUID()}`,
      cidadesIbge: [{ cid_cod: "3550308", cid_nome: "São Paulo", cid_uf: "SP" }],
      cidades: [{ cid_id: "17", cid_cod: "", cid_nome: "São Paulo", cid_uf: "SP", cid_apagado: "N" }],
      ufAtendida: [],
      unidFed: [{ uf_uf: "SP", uf_cod_ibge: "35" }],
      tabelaServicos: [],
    });
    await ensureGlobalGeographicCatalog(
      h.role.client as PrismaClient,
      geographicProjection.codes.filter((code) => !code.isAttended).map((code) => ({
        kind: code.kind, code: code.code, name: code.name, uf: code.uf ?? undefined, version: code.version,
      })),
    );
    const batch = await runner.run({
      ...baseInput(tenantId, columns, tables),
      geographicProjection,
      m09Projection: { inventory: readM09Inventory() },
    });
    assert.equal(batch.state, "done");
  });

  test("T-DB-04R runner com falha na geografia marca o lote failed e não deixa escrita geográfica parcial", async () => {
    const h = await harness();
    const tenantId = await freshTenant(h, "geo-failure");
    const version = `test-runner-failure-${randomUUID()}`;
    const geographicProjection = planLegacyGeography({
      sourceSystem: "legacy-synthetic",
      version,
      cidadesIbge: [{ cid_cod: "3550308", cid_nome: "São Paulo", cid_uf: "SP" }],
      cidades: [{ cid_id: "29", cid_cod: "", cid_nome: "São Paulo", cid_uf: "SP", cid_apagado: "N" }],
      ufAtendida: [{ uf_id: "1", uf_sigla: "SP", uf_apagado: "N" }],
      unidFed: [{ uf_uf: "SP", uf_cod_ibge: "35" }],
      tabelaServicos: [],
    });
    await ensureGlobalGeographicCatalog(
      h.role.client as PrismaClient,
      geographicProjection.codes.filter((code) => !code.isAttended).map((code) => ({
        kind: code.kind, code: code.code, name: code.name, uf: code.uf ?? undefined, version: code.version,
      })),
    );
    const before = await geographicState(h.admin, tenantId, version);
    const suffix = randomUUID().replaceAll("-", "").slice(0, 12);
    const functionName = `test_geo_map_fail_${suffix}`;
    const triggerName = `test_geo_map_fail_trigger_${suffix}`;
    await h.admin.$executeRawUnsafe(`
      CREATE FUNCTION ${functionName}() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN RAISE EXCEPTION 'test_geo_map_failure' USING ERRCODE = 'P0001'; END $$`);
    await h.admin.$executeRawUnsafe(`
      CREATE TRIGGER ${triggerName} BEFORE INSERT ON legacy_record_maps
      FOR EACH ROW WHEN (
        current_setting('app.current_tenant_id', true) = '${tenantId}' AND NEW.source_table = 'cidades'
      ) EXECUTE FUNCTION ${functionName}()`);
    const sourceSnapshot = `geo-failure-${suffix}`;
    try {
      const runner = new LegacyImportBatchRunner(new PrismaLegacyImportRepository(h.role.client as PrismaClient));
      const columns = compileLegacyColumnPlan(readInventory());
      const tables = syntheticTables(columns).map((table) => ({ ...table, rows: [] }));
      await assert.rejects(
        runner.run({
          ...baseInput(tenantId, columns, tables),
          sourceSnapshot,
          manifest: Object.fromEntries(tables.map((table) => [table.name, 0])),
          geographicProjection,
        }),
        /test_geo_map_failure/,
      );
      const batch = await h.admin.legacyImportBatch.findFirstOrThrow({ where: { tenant_id: tenantId, source_snapshot: sourceSnapshot } });
      assert.equal(batch.state, "failed");
      assert.ok(batch.finished_at);
      assert.equal(batch.rows_read, 0n);
      assert.equal(batch.rows_written, 0n);
      assert.equal(batch.rows_held, 0n);
      assert.equal(await h.admin.legacyImportTenantLease.count({ where: { tenant_id: tenantId } }), 0);
      assert.deepEqual(await geographicState(h.admin, tenantId, version), before);
    } finally {
      await h.admin.$executeRawUnsafe(`DROP TRIGGER IF EXISTS ${triggerName} ON legacy_record_maps`);
      await h.admin.$executeRawUnsafe(`DROP FUNCTION IF EXISTS ${functionName}()`);
    }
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

  function readM09Inventory(): readonly LegacyColumnInventoryRow[] {
    return readFileSync(new URL("../docs/migracao-legado/inventario-esquema-m09.csv", import.meta.url), "utf8")
      .replaceAll("\r\n", "\n").trimEnd().split("\n").slice(1).map((line) => {
        const fields = line.split(";");
        return { itemId: fields[0]!, description: fields[3]!, usage: fields[5]! };
      });
  }

  async function geographicState(admin: ReturnType<typeof createPrismaClient>, tenantId: string, version: string) {
    const [codes, records, maps, issues] = await Promise.all([
      admin.geographicCode.findMany({
        where: { version, OR: [{ tenant_id: tenantId }, { tenant_id: null }] },
        select: { id: true, tenant_id: true, kind: true, code: true, name: true, uf: true, version: true, is_attended: true },
        orderBy: { id: "asc" },
      }),
      admin.historicalRecord.findMany({ where: { tenant_id: tenantId, source_table: { in: ["cidades", "cidades_ibge", "uf_atendida"] } }, select: { id: true }, orderBy: { id: "asc" } }),
      admin.legacyRecordMap.findMany({ where: { tenant_id: tenantId, target_model: "GeographicCode" }, select: { id: true }, orderBy: { id: "asc" } }),
      admin.legacyImportIssue.findMany({ where: { tenant_id: tenantId, source_table: { in: ["cidades", "cidades_ibge", "uf_atendida"] } }, select: { id: true }, orderBy: { id: "asc" } }),
    ]);
    return { codes, records, maps, issues };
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
