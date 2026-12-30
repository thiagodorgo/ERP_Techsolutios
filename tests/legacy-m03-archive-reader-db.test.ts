// clcorte-2812 — a consulta crua do retrato do M03 no PostgreSQL de verdade: lista de colunas em text[], recorte do
// jsonb, uuid, mais de uma página, e a organização. Tudo aqui é sintético.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";

import { createPrismaClient } from "../src/database/pg-connection.js";
import { withTenantRls } from "../src/database/rls.js";
import { M03_BILL_COLUMNS } from "../src/modules/legacy-import/importers/m03.reconciliation.js";
import { readM03Archive } from "../src/modules/legacy-import/m03-archive-reader.js";
import { createEphemeralRole } from "./helpers/auth-identity-fixture.js";

const TOTAL = 10_001;

test("a leitura do acervo do M03 no PostgreSQL: colunas pedidas, páginas inteiras e só o lote da organização", async (t) => {
  const url = process.env.DATABASE_URL;
  assert.ok(url, "backend-postgres deve fornecer DATABASE_URL");
  const admin = createPrismaClient(url);
  const [ours, other] = [randomUUID(), randomUUID()];
  const role = await createEphemeralRole(admin, url);
  t.after(async () => {
    try {
      await role.drop();
      await admin.$transaction(async (tx) => {
        await tx.$executeRaw`SET LOCAL session_replication_role = replica`;
        for (const table of ["historical_records", "legacy_import_batches"] as const) {
          await tx.$executeRawUnsafe(`DELETE FROM "${table}" WHERE "tenant_id" IN ($1::uuid, $2::uuid)`, ours, other);
        }
        await tx.$executeRaw`DELETE FROM "tenants" WHERE "id" IN (${ours}::uuid, ${other}::uuid)`;
      });
    } finally {
      await admin.$disconnect();
    }
  });

  await admin.tenant.createMany({ data: [ours, other].map((id) => ({ id, name: "Leitura M03 sintética", slug: "m03-l-" + id })) });
  const batch = () => admin.legacyImportBatch.create({ data: {
    tenant_id: ours, source_snapshot: randomUUID(), extractor_version: "1", transformer_version: "1", dictionary_version: "1", scope: "finance",
  } });
  const [wanted, anotherBatch] = [await batch(), await batch()];
  // O banco não deixa outra organização citar este lote. A sonda desliga essa defesa para medir só o filtro da consulta.
  const plant = (tenant: string, batchId: string, table: string, prefix: string, idColumn: string, total: number) => admin.$transaction(async (tx) => {
    await tx.$executeRaw`SET LOCAL session_replication_role = replica`;
    await tx.$executeRaw`
      INSERT INTO "historical_records" ("tenant_id", "source_system", "source_table", "source_key", "record_class", "period_state",
        "payload", "payload_schema_version", "import_batch_id")
      SELECT ${tenant}::uuid, 'patio_legacy', ${table}, ${prefix} || n, 'historical', 'historical',
        jsonb_build_object(${idColumn}::text, ${prefix} || n, 'ct_valor', '10.00', 'ct_quitado', NULL, 'ct_historico', 'não pode sair'),
        'leitura_m03@1', ${batchId}::uuid
      FROM generate_series(1, ${total}::int) AS n`;
  });
  await plant(ours, wanted.id, "m04fin__contas", "c", "ct_id", TOTAL);
  await plant(ours, wanted.id, "m10_pagamentos", "p", "pag_id", 2);
  await plant(ours, wanted.id, "m04fin__conta_corrente", "outra-tabela-", "ct_id", 2);
  await plant(ours, anotherBatch.id, "m04fin__contas", "outro-lote-", "ct_id", 2);
  await plant(other, wanted.id, "m04fin__contas", "alheia-", "ct_id", 2);
  await plant(other, wanted.id, "m10_pagamentos", "alheio-", "pag_id", 2);

  const expected = Array.from({ length: TOTAL }, (_, index) => `c${index + 1}`).sort();
  const check = ({ money, bills }: Awaited<ReturnType<typeof readM03Archive>>) => {
    assert.equal(bills.length, TOTAL);
    assert.deepEqual(bills.map(({ archiveKey }) => archiveKey).sort(), expected);
    const { archiveKey, row } = bills.find((bill) => bill.archiveKey === "c1")!;
    assert.deepEqual(Object.keys(row).sort(), [...M03_BILL_COLUMNS].sort(), "só as colunas pedidas saem do banco");
    assert.deepEqual([archiveKey, row.ct_id, row.ct_valor, row.ct_quitado, row.ct_pagto], ["c1", "c1", "10.00", null, null]);
    assert.deepEqual(money.map(({ table, payload }) => [table, payload.pag_id]).sort(), [["m10_pagamentos", "p1"], ["m10_pagamentos", "p2"]]);
    assert.equal(JSON.stringify({ money, bills }).includes("não pode sair"), false);
  };
  await t.test("com o papel que ignora as políticas, o filtro da própria consulta basta", async () => {
    let pages = 0;
    const counted = admin.$extends({ query: { $queryRaw: ({ args, query }) => (pages += 1, query(args)) } });
    check(await counted.$transaction((tx) => readM03Archive(tx as never, { tenantId: ours, batchId: wanted.id })));
    assert.equal(pages, 5, "uma página de cada tabela do M10 e três de contas");
    const alien = await admin.$transaction((tx) => readM03Archive(tx, { tenantId: other, batchId: wanted.id }));
    assert.deepEqual(alien.bills.map(({ archiveKey }) => archiveKey).sort(), ["alheia-1", "alheia-2"]);
  });
  await t.test("com o papel de operação, a política confirma o mesmo recorte", async () => {
    check(await withTenantRls(role.client, ours, (tx) => readM03Archive(tx, { tenantId: ours, batchId: wanted.id })));
    const crossed = await withTenantRls(role.client, other, (tx) => readM03Archive(tx, { tenantId: ours, batchId: wanted.id }));
    assert.deepEqual(crossed, { money: [], bills: [] });
  });
  await t.test("linha guardada sem a chave interrompe a leitura", async () => {
    await plant(ours, anotherBatch.id, "m10_estornos", "e", "outra_coluna", 1);
    await assert.rejects(withTenantRls(role.client, ours, (tx) => readM03Archive(tx, { tenantId: ours, batchId: anotherBatch.id })),
      /legacy_archived_payload_invalid/);
  });
});
