import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import test, { type TestContext } from "node:test";
import type { PrismaClient } from "@prisma/client";

import { createPrismaClient } from "../src/database/pg-connection.js";
import { LegacyImportBatchRunner, type RunLegacyImportInput } from "../src/modules/legacy-import/import-batch.runner.js";
import { m04CheckpointOf, prepareM04Archive, type M04ProveSource, type M04SourceRow } from "../src/modules/legacy-import/importers/m04.import.js";
import { PrismaLegacyImportRepository } from "../src/modules/legacy-import/legacy-import-prisma.repository.js";
import { createEphemeralRole } from "./helpers/auth-identity-fixture.js";

const url = process.env.DATABASE_URL ?? "";
assert.ok(url, "M04 atomic exige DATABASE_URL do backend-postgres.");

test("M-08B-FIN-2 · erro na escrita do cursor reverte financeira, mapas, original e espera da mesma unidade", async (t) => {
  await exerciseAtomicUnit(t, "financeiras");
});

test("T-12/T-18 · mapa antes do checkpoint e rollback da unidade de classificação", async (t) => {
  await exerciseAtomicUnit(t, "historico");
});

test("T-12/T-18 · falhas após Customer e após mapa revertem a unidade de pessoas", async (t) => {
  await exerciseAtomicUnit(t, "pessoas");
});

async function exerciseAtomicUnit(t: TestContext, table: "financeiras" | "historico" | "pessoas") {
  const admin = createPrismaClient(url);
  const role = await createEphemeralRole(admin, url);
  const tenantId = randomUUID();
  const where = { tenant_id: tenantId };
  t.after(async () => {
    try {
      await admin.legacyRecordMap.deleteMany({ where });
      await admin.legacyImportIssue.deleteMany({ where });
      await admin.historicalRecord.deleteMany({ where });
      await admin.legacyImportBatch.deleteMany({ where });
      await admin.financialInstitution.deleteMany({ where });
      await admin.financialCategory.deleteMany({ where });
      await admin.customer.deleteMany({ where });
      await admin.tenant.deleteMany({ where: { id: tenantId } });
    } finally {
      try { await role.drop(); } finally { await admin.$disconnect(); }
    }
  });
  await admin.tenant.create({ data: { id: tenantId, name: "Atomicidade sintética M04", slug: `m04-fin-atomic-${tenantId}` } });
  const inventory = readFileSync(new URL("../docs/migracao-legado/inventario-esquema-m04.csv", import.meta.url), "utf8")
    .trimEnd().split(/\r?\n/).slice(1).map((line) => {
      const [itemId, , origin, description, , usage] = line.split(";");
      return { itemId: itemId!, origin: origin!, description: description!, usage: usage! };
    });
  const sources = [...new Set(inventory.map(({ itemId }) => itemId.split(".")[0]!))];
  const rows: Record<string, M04SourceRow[]> = Object.fromEntries(sources.map((table) => [table, []]));
  const cases = {
    historico: {
      flag: { financialClassifications: true },
      model: "FinancialCategory", name: "Histórico atômico",
      read: () => admin.financialCategory.findMany({ where, orderBy: { id: "asc" } }),
      rows: [
        { sourceKey: "001", row: { ht_id: "001", ht_empresa: "2", ht_cod: "8", ht_descricao: "Histórico atômico", ht_apagado: "N" } },
        { sourceKey: "002", row: { ht_id: "002", ht_empresa: "2", ht_descricao: "Sem código", ht_apagado: "N" } },
      ],
    },
    financeiras: {
      flag: { financialInstitutions: true },
      model: "FinancialInstitution", name: "Instituição atômica M04",
      read: () => admin.financialInstitution.findMany({ where, orderBy: { id: "asc" } }),
      rows: [
        { sourceKey: "001", row: { fn_id: "001", fn_nome: "Instituição atômica M04" } },
        { sourceKey: "002", row: { fn_id: "002", fn_nome: null } },
      ],
    },
    pessoas: {
      flag: { financialAccountsAndParties: true },
      model: "Customer", name: "Cliente atômico",
      read: () => admin.customer.findMany({ where, orderBy: { id: "asc" } }),
      rows: [
        { sourceKey: "001", row: { pe_id: "001", pe_empresa: "2", pe_razao: "Cliente atômico", pe_ativo: "S",
          pe_apagado: "N", pe_cpfcnpj: "12345678909", pe_email: "fixture@example.invalid" } },
        { sourceKey: "002", row: { pe_id: "002", pe_empresa: "2", pe_razao: "Cliente em espera", pe_ativo: "S",
          pe_apagado: "N", pe_cpfcnpj: "11111111111", pe_email: "fixture@example.invalid" } },
      ],
    },
  } as const;
  const fixture = cases[table];
  rows[table] = [...fixture.rows];
  const input = {
    tenantId, sourceSystem: "synthetic-m04-atomic", sourceSnapshot: "first", extractorVersion: "fixture",
    transformerVersion: "fixture", dictionaryVersion: "fixture", scope: "finance",
    columns: [], tables: [], manifest: {},
    m04Projection: {
      inventory, rows,
      ...fixture.flag,
      manifest: Object.fromEntries(sources.map((table) => [table, rows[table]!.length])),
    },
  } satisfies RunLegacyImportInput;
  // Par sintético para que uma única unidade exercite tanto o cadastro como a espera.
  const prove: M04ProveSource = ({ origin }) => ({
    pair: { table, sourceKey: origin.sourceKey === "001" ? "002" : "001" },
    ...(table === "pessoas" && { financialPartyRole: "Customer" }),
  });
  const repository = new PrismaLegacyImportRepository(role.client, undefined, undefined, undefined, undefined, undefined, prove);
  const prepared = prepareM04Archive(tenantId, input.sourceSystem, input, input.m04Projection, prove);
  assert.equal(prepared.units.length, 1);
  const batch = await repository.createBatch(tenantId, { ...input, m04Checkpoint: prepared.initial });
  const snapshot = () => Promise.all([
    admin.legacyImportBatch.findFirstOrThrow({
      where: { ...where, id: batch.id },
      select: { checkpoint: true, rows_read: true, rows_written: true, rows_held: true, rows_skipped_structure_only: true },
    }),
    fixture.read(),
    admin.legacyRecordMap.findMany({ where, orderBy: { id: "asc" } }),
    admin.legacyImportIssue.findMany({ where, orderBy: { id: "asc" } }),
    admin.historicalRecord.findMany({ where, orderBy: { id: "asc" } }),
  ]);
  const before = await snapshot();
  const targetModel = fixture.model;
  const writes: string[] = [];
  let failedCursor = false;
  let failTargetMap = table === "pessoas";
  const faultClient = role.client.$extends({
    query: {
      customer: { async create({ args, query }) {
        const customer = await query(args);
        writes.push("destino");
        return customer;
      } },
      legacyRecordMap: { async create({ args, query }) {
        if (args.data.target_model === targetModel) {
          writes.push("mapa");
          if (failTargetMap) throw new Error("synthetic_m04_target_map_failure");
        }
        return query(args);
      } },
      legacyImportBatch: { async update({ args, query }) {
        if (m04CheckpointOf(args.data.checkpoint)?.nextUnitIndex === 1 && args.data.state === "running") {
          writes.push("checkpoint");
          failedCursor = true;
          return query({ ...args, data: { ...args.data, rows_read: -1n } });
        }
        return query(args);
      } },
    },
  });
  const faultRepository = new PrismaLegacyImportRepository(faultClient as unknown as PrismaClient,
    undefined, undefined, undefined, undefined, undefined, prove);
  const resume = { ...input, existingBatchId: batch.id };
  if (failTargetMap) {
    await assert.rejects(new LegacyImportBatchRunner(faultRepository).run(resume), /synthetic_m04_target_map_failure/);
    assert.deepEqual(writes, ["destino", "mapa"]);
    assert.deepEqual(await snapshot(), before);
    failTargetMap = false;
    writes.length = 0;
  }
  await assert.rejects(new LegacyImportBatchRunner(faultRepository).run(resume), /legacy_import_batches_counters_chk|violates check constraint/i);
  assert.equal(failedCursor, true);
  assert.deepEqual(writes, table === "pessoas" ? ["destino", "mapa", "checkpoint"] : ["mapa", "checkpoint"]);
  assert.deepEqual(await snapshot(), before);

  const runner = new LegacyImportBatchRunner(repository);
  await assert.rejects(runner.run(resume), /legacy_import_blocking_issues_open/);
  const done = await admin.legacyImportBatch.findFirstOrThrow({ where: { tenant_id: tenantId, id: resume.existingBatchId } });
  assert.equal(done.state, "failed");
  assert.equal(done.rows_read, 2n);
  assert.equal(m04CheckpointOf(done.checkpoint)?.nextUnitIndex, 1);
  const confirmed = await snapshot();
  assert.deepEqual(confirmed[1].map(({ name }) => name), [fixture.name]);
  const target = confirmed[2].filter(({ target_model }) => target_model === targetModel);
  assert.deepEqual(target.map(({ source_key, target_id }) => [source_key, target_id]), [["001", confirmed[1][0]?.id]]);
  assert.deepEqual(confirmed[3].map(({ reason }) => reason), ["m04_par_incompleto"]);
  assert.equal(confirmed[4].length, 2);
  await assert.rejects(runner.run(resume), /legacy_import_blocking_issues_open/);
  assert.deepEqual(await snapshot(), confirmed);
}
