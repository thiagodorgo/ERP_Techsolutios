import "dotenv/config";

import assert from "node:assert/strict";
import test, { after } from "node:test";

import { createPrismaClient } from "../src/database/pg-connection.js";
import { withTenantRls } from "../src/database/rls.js";
import { LegacyImportBatchRunner } from "../src/modules/legacy-import/import-batch.runner.js";
import { syntheticM03RehearsalRows } from "../scripts/legacy-import/m03-rehearsal.mjs";
import { createEphemeralRole, type EphemeralRole } from "./helpers/auth-identity-fixture.js";
import {
  clearM03Import, countOrganizationRows, openM03RehearsalOrganization, readM03Records, type M03RehearsalRows,
} from "./helpers/m03-rehearsal-db.js";

// Fontes de pagamento do antigo (contas, conta corrente, meios e valores) na carga M03 real.
// O extrato do provedor não entra aqui: a gravação dele espera um arquivo real do dono.
const url = process.env.DATABASE_URL;
const client = url ? createPrismaClient(url) : undefined;
const tenants: string[] = [];
let role: Promise<EphemeralRole> | undefined;

after(async () => {
  if (!client) return;
  try {
    for (const tenantId of tenants) {
      await clearM03Import(client, tenantId);
      await client.tenant.delete({ where: { id: tenantId } });
    }
  } finally {
    try { if (role) await (await role).drop(); } finally { await client.$disconnect(); }
  }
});

async function setup(rows: M03RehearsalRows = syntheticM03RehearsalRows()) {
  const appClient = (await (role ??= createEphemeralRole(client!, url!))).client;
  const organization = await openM03RehearsalOrganization(client!, appClient, rows);
  tenants.push(organization.tenantId);
  return { ...organization, appClient, runner: new LegacyImportBatchRunner(organization.repository) };
}

function assertOnlyArchiveChanged(before: Record<string, number>, loaded: Record<string, number>) {
  const changed = Object.keys({ ...before, ...loaded }).filter((table) => before[table] !== loaded[table]);
  assert.ok(changed.includes("historical_records"));
  assert.deepEqual(changed.filter((table) => !/^(historical|legacy)_/.test(table)), [],
    "a carga de pagamento antigo não cria título, baixa, cobrança, estorno nem envio");
}

test("T-11C-04 acervo -db: replay keeps payment sources, cents and ids without financial effects", { skip: !url }, async () => {
  const h = await setup();
  const before = await countOrganizationRows(client!, h.tenantId);
  const first = await h.runner.run(h.input);
  const records = await readM03Records(client!, h.tenantId);
  const loaded = await countOrganizationRows(client!, h.tenantId);

  assert.equal(first.state, "done");
  assert.equal(records.length, 156);
  const cents = records.filter(({ table }) => table === "conta_corrente")
    .reduce((total, { payload }) => total + BigInt(payload.cc_saldo as string), 0n);
  assert.equal(cents, 9_007_199_254_756_743n);
  assertOnlyArchiveChanged(before, loaded);

  const replay = await h.runner.run({ ...h.input, existingBatchId: first.id });
  assert.deepEqual([replay.id, replay.rows_read, replay.rows_written], [first.id, 156n, 156n]);
  assert.deepEqual(replay.checkpoint, first.checkpoint);
  assert.deepEqual(await readM03Records(client!, h.tenantId), records);
  assert.deepEqual(await countOrganizationRows(client!, h.tenantId), loaded);
});

test("T-11C-05 acervo -db: a payment page error rolls back rows maps and checkpoint, and resumes exactly", { skip: !url }, async () => {
  const h = await setup();
  const write = h.repository.projectM03Archive.bind(h.repository);
  let pages = 0;
  h.repository.projectM03Archive = (tenantId, input, lease) => write(tenantId, ++pages === 2 ? {
    ...input, page: input.page.map((entry, index) => index === 10 ? {
      ...entry, record: { ...entry.record, recordMaps: [{ sourceTable: "conta_corrente", sourceKey: "", relationType: "1:1" as const }] },
    } : entry),
  } : input, lease);
  await assert.rejects(h.runner.run(h.input), { reason: "source_key_required" });

  const failed = await client!.legacyImportBatch.findFirstOrThrow({ where: { tenant_id: h.tenantId } });
  const partial = await readM03Records(client!, h.tenantId);
  assert.equal(partial.length, 100, "só a página confirmada fica gravada");
  assert.equal(partial.at(-1)?.key, "100");
  assert.equal(failed.rows_read, 100n);
  assert.equal((failed.checkpoint as { m03: { lastKey: string } }).m03.lastKey, "100");
  assert.equal(await client!.legacyRecordMap.count({
    where: { tenant_id: h.tenantId, source_table: "conta_corrente", source_key: { gt: "100" } },
  }), 0);

  const resumed = await h.runner.run({ ...h.input, existingBatchId: failed.id });
  assert.deepEqual([resumed.state, resumed.rows_read, resumed.rows_written], ["done", 156n, 156n]);
  const finished = await readM03Records(client!, h.tenantId);
  assert.equal(finished.length, 156);
  assert.deepEqual(finished.slice(0, 100), partial, "a retomada não reescreve o que já estava confirmado");
});

test("T-11C-06 acervo -db: organizations keep equal payment keys apart under a role without bypass", { skip: !url }, async () => {
  const rowsB = syntheticM03RehearsalRows();
  for (const row of rowsB.conta_corrente) row.cc_saldo = "2.00";
  const a = await setup();
  const b = await setup(rowsB);
  const [flags] = await a.appClient.$queryRaw<Array<{ rolsuper: boolean; rolbypassrls: boolean }>>`
    SELECT rolsuper, rolbypassrls FROM pg_roles WHERE rolname = current_user`;
  assert.deepEqual(flags, { rolsuper: false, rolbypassrls: false });

  const batchA = await a.runner.run(a.input);
  const savedA = await readM03Records(client!, a.tenantId);
  await b.runner.run(b.input);
  assert.deepEqual(await readM03Records(client!, a.tenantId), savedA, "a carga de B não muda A");
  const savedB = await readM03Records(client!, b.tenantId);
  assert.deepEqual(savedB.map(({ table, key }) => [table, key]), savedA.map(({ table, key }) => [table, key]));
  assert.equal(savedB.find(({ table }) => table === "conta_corrente")?.payload.cc_saldo, "200");

  for (const [own, other] of [[a, b], [b, a]] as const) {
    const seen = await withTenantRls(own.appClient, own.tenantId, async (tx) => ({
      records: await tx.historicalRecord.count({ where: { tenant_id: other.tenantId } }),
      maps: await tx.legacyRecordMap.count({ where: { tenant_id: other.tenantId } }),
      batches: await tx.legacyImportBatch.count({ where: { tenant_id: other.tenantId } }),
      own: await tx.historicalRecord.count(),
    }));
    assert.deepEqual(seen, { records: 0, maps: 0, batches: 0, own: 156 });
  }
  const beforeB = await countOrganizationRows(client!, b.tenantId);
  await assert.rejects(b.runner.run({ ...b.input, existingBatchId: batchA.id }), /legacy_import_batch_not_found/);
  assert.deepEqual(await countOrganizationRows(client!, b.tenantId), beforeB);
  assert.deepEqual(await readM03Records(client!, a.tenantId), savedA);
});

test("T-11C-01 acervo -db: paid cancelled and open obligations keep their state and an unknown one holds the batch", { skip: !url }, async () => {
  const rows = syntheticM03RehearsalRows();
  rows.conta_corrente = rows.conta_corrente.slice(0, 4);
  rows.conta_corrente[3].cc_status_nome = "Situação sintética desconhecida";
  const h = await setup(rows);
  const before = await countOrganizationRows(client!, h.tenantId);
  await assert.rejects(h.runner.run(h.input), /legacy_import_blocking_issues_open/);

  const states = (await readM03Records(client!, h.tenantId)).filter(({ table }) => table === "conta_corrente")
    .map(({ key, periodState }) => [key, periodState]);
  assert.deepEqual(states, [["001", "closed"], ["002", "open"], ["003", "closed"], ["004", "undetermined"]]);
  const issues = await client!.legacyImportIssue.findMany({
    where: { tenant_id: h.tenantId, severity: "blocking" }, select: { issue_code: true, state: true, source_table: true },
  });
  assert.deepEqual(issues, [{ issue_code: "AMBIGUOUS_OPEN_STATE", state: "open", source_table: "conta_corrente" }]);
  assertOnlyArchiveChanged(before, await countOrganizationRows(client!, h.tenantId));
});
