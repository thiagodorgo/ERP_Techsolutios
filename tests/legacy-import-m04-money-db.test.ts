import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import test from "node:test";
import type { PrismaClient } from "@prisma/client";

import { createPrismaClient } from "../src/database/pg-connection.js";
import type { AuthenticatedActor } from "../src/modules/core-saas/types/core-saas.types.js";
import { LegacyImportBatchRunner, type RunLegacyImportInput } from "../src/modules/legacy-import/import-batch.runner.js";
import { m04CheckpointOf, type M04ProveSource, type M04SourceRow } from "../src/modules/legacy-import/importers/m04.import.js";
import { PrismaLegacyImportRepository } from "../src/modules/legacy-import/legacy-import-prisma.repository.js";
import { LegacyImportService } from "../src/modules/legacy-import/legacy-import.service.js";
import { createEphemeralRole } from "./helpers/auth-identity-fixture.js";

test("T-23/T-30/T-49/T-50/T-58/T-64: contas e baixas atravessam a unidade real e preservam IDs entre operadores", async (t) => {
  const url = process.env.DATABASE_URL;
  assert.ok(url, "backend-postgres deve fornecer DATABASE_URL");
  const admin = createPrismaClient(url);
  const role = await createEphemeralRole(admin, url);
  t.after(async () => {
    try { await role.drop(); } finally { await admin.$disconnect(); }
  });
  const id = randomUUID();
  const tenant = await admin.tenant.create({ data: { id, name: "Dinheiro M04 sintético", slug: "m04-c-" + id } });
  const tenantId = tenant.id;
  const where = { tenant_id: tenantId };
  const makeUser = (label: string) => admin.user.create({
    data: { ...where, name: label, email: randomUUID() + "@example.invalid" },
  });
  const [operator, replayOperator, historicalAuthor, account, customer, supplier] = await Promise.all([
    makeUser("Importação"), makeUser("Replay"), makeUser("Autoria histórica"),
    admin.financialAccount.create({ data: { ...where, name: "Conta M04 sintética", kind: "bank", opening_balance: 500 } }),
    admin.customer.create({ data: { ...where, name: "Cliente sintético" } }),
    admin.supplier.create({ data: { ...where, name: "Fornecedor sintético" } }),
  ]);
  const inputBase = {
    tenantId, sourceSystem: "m04-money-synthetic", sourceSnapshot: "mapas",
    extractorVersion: "fixture", transformerVersion: "fixture", dictionaryVersion: "fixture",
    scope: "finance", columns: [], tables: [], manifest: {},
  } satisfies RunLegacyImportInput;
  const prove: M04ProveSource = ({ origin }) => ({
    accountState: { state: "open", isTest: false },
    accountProducer: { table: "bancos", sourceKey: "001" },
    ...(origin.sourceKey !== "open" && {
      settlementProof: { author: { table: "usuarios", sourceKey: "autor-7" }, paymentMethod: "pix" },
    }),
  });
  const repository = new PrismaLegacyImportRepository(role.client, undefined, undefined, undefined, undefined, undefined, prove);
  const seedBatch = await repository.createBatch(tenantId, inputBase);
  for (const [table, key, model, targetId] of [
    ["bancos", "001", "FinancialAccount", account.id],
    ["pessoas", "cliente", "Customer", customer.id],
    ["pessoas", "fornecedor", "Supplier", supplier.id],
    ["usuarios", "autor-7", "User", historicalAuthor.id],
  ]) {
    await admin.legacyRecordMap.create({ data: {
      ...where, source_system: inputBase.sourceSystem, source_table: table!, source_key: key!,
      source_key_normalized: key!, target_model: model!, target_id: targetId!,
      relation_type: "1:1", import_batch_id: seedBatch.id,
    } });
  }
  const inventory = readFileSync(new URL("../docs/migracao-legado/inventario-esquema-m04.csv", import.meta.url), "utf8")
    .trimEnd().split(/\r?\n/).slice(1).map((line) => {
      const [itemId, , origin, description, , usage] = line.split(";");
      return { itemId: itemId!, origin: origin!, description: description!, usage: usage! };
    });
  const tables = [...new Set(inventory.map(({ itemId }) => itemId.split(".")[0]!))];
  const rows: Record<string, M04SourceRow[]> = Object.fromEntries(tables.map((table) => [table, []]));
  const row = (sourceKey: string, direction: "R" | "P", settle: boolean) => ({
    sourceKey,
    row: {
      ct_id: sourceKey, ct_banco: "001", ct_cliente_forn: direction === "R" ? "cliente" : "fornecedor",
      ct_receber_pagar: direction, ct_valor: "125,12", ct_emissao: "2020-01-01", ct_vencto: "2020-02-01",
      ...(settle && { ct_pagto: "2020-02-01", ct_valorpago: "125,12", ct_baixado_por: "autor-7" }),
    },
  });
  rows.contas = [row("open", "R", false), row("receive", "R", true), row("pay", "P", true)];
  const input = {
    ...inputBase, sourceSnapshot: "primeiro",
    m04Projection: {
      financialMoney: true, inventory, rows,
      manifest: Object.fromEntries(tables.map((table) => [table, rows[table]!.length])),
    },
  } satisfies RunLegacyImportInput;
  const actor = (userId: string): AuthenticatedActor => ({
    tenantId, userId, roles: ["platform_admin"], permissions: ["platform:legacy-import:run"], explicitPermissions: true,
  });
  const service = new LegacyImportService(new LegacyImportBatchRunner(repository));
  const countsBefore = async () => Promise.all([
    admin.financialTitleLaunch.count({ where }), admin.financialTitle.count({ where }),
    admin.financialTitleChange.count({ where }), admin.financialEntry.count({ where }),
    admin.historicalRecord.count({ where }), admin.legacyRecordMap.count({ where }),
  ]);
  const initial = await countsBefore();
  const faultClient = role.client.$extends({ query: { financialEntry: { async create({ args, query }) {
    await query(args);
    throw new Error("synthetic_m04_after_entry");
  } } } });
  const faultRepository = new PrismaLegacyImportRepository(faultClient as unknown as PrismaClient,
    undefined, undefined, undefined, undefined, undefined, prove);
  const onlyPayment = { ...rows, contas: [row("receive", "R", true)] };
  await assert.rejects(new LegacyImportService(new LegacyImportBatchRunner(faultRepository)).run(actor(operator.id), {
    ...input, sourceSnapshot: "rollback",
    m04Projection: { ...input.m04Projection, rows: onlyPayment, manifest: { ...input.m04Projection.manifest, contas: 1 } },
  }), /synthetic_m04_after_entry/);
  assert.deepEqual(await countsBefore(), initial, "T-29/T-33: falha após entrada reverte todos os fatos da unidade");
  const failedBatch = await admin.legacyImportBatch.findFirstOrThrow({ where: { ...where, source_snapshot: "rollback" } });
  assert.equal(failedBatch.rows_read, 0n);
  assert.equal(m04CheckpointOf(failedBatch.checkpoint)?.nextUnitIndex, 0);
  await service.run(actor(operator.id), input);
  const snapshot = () => Promise.all([
    admin.financialTitleLaunch.findMany({ where, orderBy: { id: "asc" } }),
    admin.financialTitle.findMany({ where, orderBy: { id: "asc" } }),
    admin.financialEntry.findMany({ where, orderBy: { id: "asc" } }),
    admin.legacyRecordMap.findMany({
      where: { ...where, target_model: { in: ["FinancialEntry", "FinancialTitle"] } }, orderBy: { id: "asc" },
    }),
  ]);
  const before = await snapshot();
  const [launches, titles, entries, maps] = before;
  assert.equal(launches.length, 3);
  assert.equal(titles.length, 3);
  assert.equal(entries.length, 2);
  assert.equal(maps.length, 5);
  assert.deepEqual(entries.map(({ direction }) => direction).sort(), ["in", "out"]);
  assert.ok(entries.every((entry) => entry.created_by === historicalAuthor.id && entry.account_id === account.id
    && entry.amount.toFixed(2) === "125.12" && titles.some((title) => title.id === entry.title_id)));
  await service.run(actor(replayOperator.id), { ...input, sourceSnapshot: "segundo", transformerVersion: "dois" });
  assert.deepEqual(await snapshot(), before);
});
