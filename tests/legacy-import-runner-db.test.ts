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
    await h.admin.historicalAttachment.deleteMany({ where: { tenant_id: { in: [h.tenantA, h.tenantB] } } });
    await h.admin.historicalRecord.deleteMany({ where: { tenant_id: { in: [h.tenantA, h.tenantB] } } });
    await h.admin.legacyRecordMap.deleteMany({ where: { tenant_id: { in: [h.tenantA, h.tenantB] } } });
    await h.admin.legacyImportBatch.deleteMany({ where: { tenant_id: { in: [h.tenantA, h.tenantB] } } });
    await h.admin.tenant.deleteMany({ where: { id: { in: [h.tenantA, h.tenantB] } } });
    await h.role.drop();
    await h.admin.$disconnect();
  });

  test("B-LEG-M14-05 C1/C2/C3/C5: carga e replay fecham contagem sob RLS sem escrever em B", async () => {
    const h = await harness();
    const runner = new LegacyImportBatchRunner(new PrismaLegacyImportRepository(h.role.client as PrismaClient));
    const columns = compileLegacyColumnPlan(readInventory());
    const input = {
      tenantId: h.tenantA,
      sourceSystem: "legacy-synthetic",
      sourceSnapshot: "synthetic-db-snapshot",
      extractorVersion: "extractor-v1",
      transformerVersion: "transformer-v1",
      scope: "archive" as const,
      columns,
      tables: [
        table(columns, "situacoes", "st_id"),
        table(columns, "bloqueios", "bl_id"),
      ],
    };
    const first = await runner.run(input);
    assert.equal(first.state, "done");
    assert.equal(first.rows_read, 2n);
    assert.equal(first.rows_written, 2n);
    assert.deepEqual(first.checkpoint, { nextTableIndex: 2, complete: true });

    const replay = await runner.run({ ...input, existingBatchId: first.id });
    assert.equal(replay.rows_written, 2n);
    assert.equal(await h.admin.historicalRecord.count({ where: { tenant_id: h.tenantA } }), 2);
    assert.equal(await h.admin.historicalRecord.count({ where: { tenant_id: h.tenantB } }), 0);
  });

  function table(columns: ReturnType<typeof compileLegacyColumnPlan>, name: string, key: string) {
    const selected = columns.filter((column) => column.table === name);
    const row = Object.fromEntries(
      selected.map((column) => [
        column.column,
        column.column === key ? "1" : column.destination === "structure_only" ? "" : `synthetic-${column.column}`,
      ]),
    );
    return { name, expectedRows: 1, keyColumns: [key], rows: [row] };
  }

  async function bootstrap() {
    const admin = createPrismaClient(connectionString!);
    const role: EphemeralRole = await createEphemeralRole(admin, connectionString!);
    const suffix = randomUUID().replaceAll("-", "").slice(0, 10);
    const [a, b] = await Promise.all([
      admin.tenant.create({ data: { name: `Legado sintético A ${suffix}`, slug: `legacy-run-a-${suffix}` } }),
      admin.tenant.create({ data: { name: `Legado sintético B ${suffix}`, slug: `legacy-run-b-${suffix}` } }),
    ]);
    return { admin, role, tenantA: a.id, tenantB: b.id };
  }
}

function readInventory(): readonly LegacyColumnInventoryRow[] {
  return readFileSync(new URL("../docs/migracao-legado/inventario-esquema-m14.csv", import.meta.url), "utf8")
    .replaceAll("\r\n", "\n").trimEnd().split("\n").slice(1).map((line) => {
      const fields = line.split(";");
      return { itemId: fields[0]!, description: fields[3]!, usage: fields[5]! };
    });
}
