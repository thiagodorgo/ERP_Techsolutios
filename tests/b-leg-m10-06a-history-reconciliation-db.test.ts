// B-LEG-M10-06a (C3/C4/C5) — acervo de pagamentos + fiscais M10 no banco: a reconciliação roda na
// memória ANTES do `commitTable` (rollback do conflito de liquidação) e o que é gravado fica sob
// RLS — o arquivo/trava do acervo M10 jamais vaza entre organizações. Suíte -db: só roda no job
// backend-postgres (nada de dinheiro real; o composto monetário manda criar em money second-order).
import "dotenv/config";

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import test, { after } from "node:test";

import type { PrismaClient } from "@prisma/client";

import { createPrismaClient } from "../src/database/pg-connection.js";
import { withTenantRls } from "../src/database/rls.js";
import { compileLegacyColumnPlan, type LegacyColumnInventoryRow } from "../src/modules/legacy-import/legacy-column-plan.js";
import { LegacyImportBatchRunner } from "../src/modules/legacy-import/import-batch.runner.js";
import { PrismaLegacyImportRepository } from "../src/modules/legacy-import/legacy-import-prisma.repository.js";
import type {
  LegacyImportBatch,
} from "../src/modules/legacy-import/legacy-import.types.js";
import type { LegacyM10Source, LegacyM10SourceRow } from "../src/modules/legacy-import/importers/m10.import.js";
import { createEphemeralRole, type EphemeralRole } from "./helpers/auth-identity-fixture.js";

const connectionString = process.env.DATABASE_URL;

// Mesmo manifesto fechado do M14 (27 tabelas) usado na fatia 04a; as linhas do M10 ficam fora do
// manifesto, dentro de `m10Projection`, como o projetor M02.
const COLUMNS = compileLegacyColumnPlan(
  readFileSync(new URL("../docs/migracao-legado/inventario-esquema-m14.csv", import.meta.url), "utf8")
    .replaceAll("\r\n", "\n")
    .trimEnd()
    .split("\n")
    .slice(1)
    .map((line): LegacyColumnInventoryRow => {
      const fields = line.split(";");
      return { itemId: fields[0]!, description: fields[3]!, usage: fields[5]! };
    }),
);
const BY_TABLE = new Map<string, typeof COLUMNS>();
for (const column of COLUMNS) BY_TABLE.set(column.table, [...(BY_TABLE.get(column.table) ?? []), column]);
const EMPTY_TABLES = [...BY_TABLE.keys()].sort().map((name) => ({
  name,
  keyColumns: [BY_TABLE.get(name)!.find((column) => column.destination !== "structure_only" && column.destination !== "money_transport")?.column ?? BY_TABLE.get(name)![0]!.column],
  rows: [] as readonly Record<string, unknown>[],
}));
const MANIFEST = Object.fromEntries(EMPTY_TABLES.map((table) => [table.name, 0]));

function paymentRow(overrides: Readonly<Record<string, unknown>> = {}): LegacyM10SourceRow {
  return {
    pag_id: "1",
    pag_processo: "PRC-2026-0001",
    pag_conta: "conta-001",
    pag_mes: "2026-05",
    pag_beneficiario: "42392377800",
    pag_calculado: "150.00",
    pag_cobrado: "150.00",
    pag_pago: "150.00",
    pag_liquido: "150.00",
    pag_estornado: "0.00",
    pag_saldo: "0.00",
    pag_data: "2026-05-10",
    pag_gateway_token: "gw-token-secreto",
    ...overrides,
  };
}

function runInput(tenantId: string, source: LegacyM10Source) {
  return {
    tenantId,
    sourceSystem: "patio_legacy",
    sourceSnapshot: "synthetic-sha256",
    extractorVersion: "v1",
    transformerVersion: "v1",
    dictionaryVersion: "v1",
    scope: "archive" as const,
    columns: COLUMNS,
    tables: EMPTY_TABLES,
    manifest: MANIFEST,
    sourceOrganizationMapVersion: "synthetic-approved-map-v1",
    sourceOrganizationMap: {},
    m10Projection: source,
  };
}

if (!connectionString) {
  test("B-LEG-M10-06a · RLS/rollback exige DATABASE_URL e banco migrado", { skip: "Executado no backend-postgres do CI." });
} else {
  type Harness = Awaited<ReturnType<typeof bootstrap>>;
  let harnessPromise: Promise<Harness> | undefined;
  const harness = (): Promise<Harness> => (harnessPromise ??= bootstrap());

  after(async () => {
    if (!harnessPromise) return;
    const h = await harnessPromise;
    await h.admin.legacyImportIssue.deleteMany({ where: { tenant_id: { in: h.tenantIds } } });
    await h.admin.legacyRecordMap.deleteMany({ where: { tenant_id: { in: h.tenantIds } } });
    await h.admin.historicalRecord.deleteMany({ where: { tenant_id: { in: h.tenantIds } } });
    await h.admin.legacyImportBatch.deleteMany({ where: { tenant_id: { in: h.tenantIds } } });
    await h.admin.tenant.deleteMany({ where: { id: { in: h.tenantIds } } });
    await h.role.drop();
    await h.admin.$disconnect();
  });

  test("T-06A-05: conflito M10 rola para trás e o acervo de A não vaza para C sob RLS", async () => {
    const h = await harness();
    const posture = await h.role.client.$queryRawUnsafe<Array<{ rolsuper: boolean; rolbypassrls: boolean }>>(
      "SELECT rolsuper, rolbypassrls FROM pg_roles WHERE rolname=current_user",
    );
    assert.deepEqual(posture, [{ rolsuper: false, rolbypassrls: false }]);

    const repository = new PrismaLegacyImportRepository(h.role.client as PrismaClient);
    const runner = new LegacyImportBatchRunner(repository);

    // R1 — rollback: a reconciliação roda na memória ANTES do `commitTable`; o conflito de liquidação
    // derruba a carga sem gravar nenhuma linha do acervo M10 (os commits de tabela vazia do M14 não escrevem).
    const error = await runner
      .run(runInput(h.tenantIds[0]!, {
        payments: [paymentRow({ pag_id: "1" }), paymentRow({ pag_id: "2", pag_pago: "140.00" })],
      }))
      .then(() => null, (reason: Error) => reason);
    assert.ok(error instanceof Error, "o conflito de liquidação derruba a carga");
    assert.match(error!.message, /conflicting_duplicate_settlement: sha256:[0-9a-f]{24}/);
    assert.equal(await h.admin.historicalRecord.count({ where: { tenant_id: h.tenantIds[0]!, source_table: "m10_pagamentos" } }), 0);
    assert.equal(await h.admin.legacyRecordMap.count({ where: { tenant_id: h.tenantIds[0]!, source_table: "m10_pagamentos" } }), 0);

    // R2 — isolamento: B grava um arquivo M10; B enxerga a própria linha, C não enxerga e não grava em B.
    const batchB: LegacyImportBatch = await runner.run(runInput(h.tenantIds[1]!, { payments: [paymentRow()] }));
    assert.equal(batchB.state, "done");

    const visibleFromB = await withTenantRls(h.role.client as PrismaClient, h.tenantIds[1]!, (tx) =>
      tx.historicalRecord.findMany({ where: { source_table: "m10_pagamentos" }, orderBy: { source_key: "asc" } }),
    );
    assert.equal(visibleFromB.length, 1);
    assert.equal(visibleFromB[0]!.tenant_id, h.tenantIds[1]!);
    assert.equal(visibleFromB[0]!.payload_schema_version, "m10_pagamentos@1");

    const visibleFromC = await withTenantRls(h.role.client as PrismaClient, h.tenantIds[2]!, (tx) =>
      tx.historicalRecord.findMany({ where: { source_table: "m10_pagamentos" } }),
    );
    assert.equal(visibleFromC.length, 0);

    await assert.rejects(
      withTenantRls(h.role.client as PrismaClient, h.tenantIds[2]!, (tx) =>
        tx.legacyRecordMap.create({
          data: {
            tenant_id: h.tenantIds[1]!,
            source_system: "patio_legacy",
            source_table: "m10_pagamentos",
            source_key: "cross-tenant",
            source_key_normalized: "CROSS-TENANT",
            target_model: "HistoricalRecord",
            target_id: randomUUID(),
            relation_type: "1:1",
            import_batch_id: batchB.id,
          },
        }),
      ),
    );
    assert.equal(await h.admin.historicalRecord.count({ where: { tenant_id: h.tenantIds[1]!, source_table: "m10_pagamentos" } }), 1);

    // R3 — rollback DEPOIS da escrita (o molde do T-29/T-33 do M04): numa carga VÁLIDA de M10, a gravação
    // da pendência roda e então falha; a transação única do `commitTable` (acervo + mapa + pendência +
    // contadores) volta inteira — nada parcial fica no acervo, no mapa nem nas pendências.
    const faultClient = (h.role.client as PrismaClient).$extends({
      query: {
        legacyImportIssue: {
          async upsert({ args, query }) {
            await query(args);
            throw new Error("synthetic_m10_after_issue");
          },
        },
      },
    });
    const faultRunner = new LegacyImportBatchRunner(
      new PrismaLegacyImportRepository(faultClient as unknown as PrismaClient),
    );
    await assert.rejects(
      () => faultRunner.run(runInput(h.tenantIds[2]!, { payments: [paymentRow()] })),
      /synthetic_m10_after_issue/,
    );
    assert.equal(await h.admin.historicalRecord.count({ where: { tenant_id: h.tenantIds[2]!, source_table: "m10_pagamentos" } }), 0, "acervo rolou para trás");
    assert.equal(await h.admin.legacyRecordMap.count({ where: { tenant_id: h.tenantIds[2]!, source_table: "m10_pagamentos" } }), 0, "mapa rolou para trás");
    assert.equal(await h.admin.legacyImportIssue.count({ where: { tenant_id: h.tenantIds[2]!, source_table: "m10_pagamentos" } }), 0, "pendência não ficou");
  });

  test("T-06A-05: o runner reverte a linha anterior quando o acervo recusa a próxima", async () => {
    const h = await harness();
    const tenantId = h.tenantIds[0]!;
    const runner = new LegacyImportBatchRunner(
      new PrismaLegacyImportRepository(h.role.client as PrismaClient),
    );
    const existingPayment = paymentRow({ pag_id: "2" });
    const baseline = await runner.run({
      ...runInput(tenantId, { payments: [existingPayment] }),
      sourceSnapshot: "synthetic-m10-before-rollback",
    });
    assert.equal(baseline.state, "done");

    const where = { tenant_id: tenantId, source_table: "m10_pagamentos" };
    const snapshot = async () => ({
      records: await h.admin.historicalRecord.findMany({ where, orderBy: { id: "asc" } }),
      maps: await h.admin.legacyRecordMap.findMany({ where, orderBy: { id: "asc" } }),
      issues: await h.admin.legacyImportIssue.findMany({ where, orderBy: { id: "asc" } }),
    });
    const before = await snapshot();
    assert.deepEqual(before.records.map((record) => record.source_key), ["2"]);
    assert.deepEqual(before.maps.map((map) => map.source_key), ["2"]);

    // Identidades de liquidação distintas passam pela reconciliação. O conflito
    // da linha 2 vem do acervo persistido, depois de a linha 1 entrar no commit.
    await assert.rejects(
      runner.run({
        ...runInput(tenantId, {
          payments: [
            paymentRow({ pag_id: "1", pag_processo: "PRC-2026-0002" }),
            { ...existingPayment, pag_data: "2026-05-11" },
          ],
        }),
        sourceSnapshot: "synthetic-m10-rollback",
      }),
      /source_record_changed:m10_pagamentos:2/,
    );
    assert.deepEqual(await snapshot(), before);
  });

  test("T-06A-06: historical_records e legacy_import_issues têm ENABLE + FORCE e política de locatário", async () => {
    const h = await harness();
    const rows = await h.admin.$queryRaw<
      Array<{ table: string; enabled: boolean; forced: boolean; policy: string | null; using_expr: string | null; check_expr: string | null }>
    >`
       SELECT c.relname::text AS table, c.relrowsecurity AS enabled, c.relforcerowsecurity AS forced,
              p.policyname::text AS policy, p.qual AS using_expr, p.with_check AS check_expr
         FROM pg_class c
         JOIN pg_namespace n ON n.oid = c.relnamespace
         LEFT JOIN pg_policies p ON p.schemaname = n.nspname AND p.tablename = c.relname
        WHERE n.nspname = 'public' AND c.relname IN ('historical_records', 'legacy_import_issues')
        ORDER BY c.relname, p.policyname
    `;
    const predicates = [
      ["historical_records", "(tenant_id = (NULLIF(current_setting('app.current_tenant_id'::text, true), ''::text))::uuid)"],
      ["legacy_import_issues", "(tenant_id = (current_setting('app.current_tenant_id'::text, true))::uuid)"],
    ];
    const normalize = (value: string | null) => value?.replace(/\s+/g, " ").trim() ?? null;
    assert.deepEqual(rows.map((row) => ({
      ...row, using_expr: normalize(row.using_expr), check_expr: normalize(row.check_expr),
    })), predicates.map(([table, predicate]) => ({
      table, enabled: true, forced: true, policy: `${table}_tenant_isolation`, using_expr: predicate, check_expr: predicate,
    })));
  });

  async function bootstrap() {
    const admin = createPrismaClient(connectionString!);
    const role: EphemeralRole = await createEphemeralRole(admin, connectionString!);
    const tenantIds: string[] = [];
    for (const tag of ["a", "b", "c"]) {
      const suffix = randomUUID().replaceAll("-", "").slice(0, 10);
      const tenant = await admin.tenant.create({
        data: { name: `RLS M10 ${tag}-${suffix}`, slug: `legacy-m10-rls-${tag}-${suffix}` },
      });
      tenantIds.push(tenant.id);
    }
    return { admin, role, tenantIds };
  }
}