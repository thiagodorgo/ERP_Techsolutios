import "dotenv/config";

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import test, { after } from "node:test";

import type { PrismaClient } from "@prisma/client";

import { createPrismaClient } from "../src/database/pg-connection.js";
import { LegacyImportBatchRunner } from "../src/modules/legacy-import/import-batch.runner.js";
import { compileLegacyColumnPlan, type LegacyColumnInventoryRow } from "../src/modules/legacy-import/legacy-column-plan.js";
import { PrismaLegacyImportRepository } from "../src/modules/legacy-import/legacy-import-prisma.repository.js";
import type { CommitLegacyImportTableInput } from "../src/modules/legacy-import/legacy-import.types.js";
import { createEphemeralRole, type EphemeralRole } from "./helpers/auth-identity-fixture.js";

const connectionString = process.env.DATABASE_URL;

class FailingRepository extends PrismaLegacyImportRepository {
  failOnTable?: string;

  async commitTable(tenantId: string, input: CommitLegacyImportTableInput) {
    if (this.failOnTable === input.table) throw new Error("synthetic_interruption");
    return super.commitTable(tenantId, input);
  }
}

if (!connectionString) {
  test("B-LEG-M14-05 C3 · retomada exige DATABASE_URL e banco migrado", { skip: "Executado no backend-postgres do CI." });
} else {
  type Harness = Awaited<ReturnType<typeof bootstrap>>;
  let harnessPromise: Promise<Harness> | undefined;
  const harness = (): Promise<Harness> => (harnessPromise ??= bootstrap());

  after(async () => {
    if (!harnessPromise) return;
    const h = await harnessPromise;
    await h.admin.historicalRecord.deleteMany({ where: { tenant_id: h.tenantA } });
    await h.admin.legacyRecordMap.deleteMany({ where: { tenant_id: h.tenantA } });
    await h.admin.legacyImportIssue.deleteMany({ where: { tenant_id: h.tenantA } });
    await h.admin.legacyImportBatch.deleteMany({ where: { tenant_id: h.tenantA } });
    await h.admin.tenant.deleteMany({ where: { id: h.tenantA } });
    await h.role.drop();
    await h.admin.$disconnect();
  });

  test("B-LEG-M14-05 C3: interrupção no meio e retomada pelo checkpoint termina com o mesmo resultado", async () => {
    const h = await harness();
    const repository = new FailingRepository(h.role.client as PrismaClient);
    const runner = new LegacyImportBatchRunner(repository);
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

    repository.failOnTable = "config";
    await assert.rejects(runner.run(input), /synthetic_interruption/);
    const batch = await h.admin.legacyImportBatch.findFirst({ where: { tenant_id: h.tenantA } });
    assert.ok(batch, "lote interrompido deve existir");
    assert.deepEqual(batch.checkpoint, { nextTableIndex: 1, lastTable: "bloqueios" });
    assert.equal(await h.admin.historicalRecord.count({ where: { tenant_id: h.tenantA } }), 1);

    repository.failOnTable = undefined;
    const resumed = await runner.run({ ...input, existingBatchId: batch.id });
    assert.equal(resumed.state, "done");
    assert.equal(resumed.rows_written, 21n);
    assert.equal(await h.admin.historicalRecord.count({ where: { tenant_id: h.tenantA } }), 21);

    const replay = await runner.run({ ...input, existingBatchId: batch.id });
    assert.equal(replay.rows_written, 21n);
    assert.equal(await h.admin.historicalRecord.count({ where: { tenant_id: h.tenantA } }), 21);
  });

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
    const tenantA = await admin.tenant.create({ data: { name: `Legado retomada ${suffix}`, slug: `legacy-resume-${suffix}` } });
    return { admin, role, tenantA: tenantA.id };
  }
}

function readInventory(): readonly LegacyColumnInventoryRow[] {
  return readFileSync(new URL("../docs/migracao-legado/inventario-esquema-m14.csv", import.meta.url), "utf8")
    .replaceAll("\r\n", "\n").trimEnd().split("\n").slice(1).map((line) => {
      const fields = line.split(";");
      return { itemId: fields[0]!, description: fields[3]!, usage: fields[5]! };
    });
}
