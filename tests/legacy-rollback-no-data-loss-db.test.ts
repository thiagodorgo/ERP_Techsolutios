import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test, { type TestContext } from "node:test";

import { createPrismaClient } from "../src/database/pg-connection.js";
import { withTenantRls } from "../src/database/rls.js";
import { ROLLBACK_PRE_T0, seedRollbackAfterOpenFacts } from "./helpers/rollback-after-open-seed.js";
import { runAfterOpenDrill, runBeforeOpenDrill } from "./helpers/rollback-drill.js";

// B-LEG-M14-11 (A-11): o ensaio da volta no PostgreSQL migrado, pelos serviços do produto do começo ao
// fim. A mesma sequência roda sem banco em `legacy-rollback-drill.test.ts`.
type Db = ReturnType<typeof createPrismaClient>;

/** Conteúdo dos fatos de uma organização, linha a linha (não só contagem ou identificador). */
async function snapshotOrg(db: Db, tenantId: string) {
  return withTenantRls(db, tenantId, async (tx) => {
    const query = { where: { tenant_id: tenantId }, orderBy: { id: "asc" } } as const;
    const custody = await tx.custodyEvent.findMany(query);
    const payments = await tx.impoundPaymentReceipt.findMany(query);
    const fiscal = await tx.fiscalDocument.findMany(query);
    const cutover = await tx.legacyCutoverEvent.count({ where: { tenant_id: tenantId } });
    return {
      custody: custody.map((row) => [row.id, row.seq, row.type, row.payload, row.occurred_at.toISOString(), row.prev_hash, row.hash]),
      payments: payments.map((row) => [row.id, row.external_charge_id, row.gross_cents.toString(), row.provider_paid_at.toISOString()]),
      fiscal: fiscal.map((row) => [row.id, row.status, row.total_amount.toString(), row.confirmed_at?.toISOString(), row.payload_digest]),
      cutover,
    };
  });
}

async function seedDrill(t: TestContext) {
  assert.ok(process.env.DATABASE_URL, "Exige o PostgreSQL migrado do backend-postgres");
  const db = createPrismaClient(process.env.DATABASE_URL);
  t.after(() => db.$disconnect());
  const orgA = randomUUID();
  const orgB = randomUUID();
  await db.tenant.createMany({
    data: [{ id: orgA, name: "Organização A", slug: orgA }, { id: orgB, name: "Organização B", slug: orgB }],
  });
  const facts = await seedRollbackAfterOpenFacts(db, orgA, "A", "t0");
  assert.equal(facts.length, 3);
  assert.equal((await seedRollbackAfterOpenFacts(db, orgB, "B", "t0")).length, 3);

  // Um fato anterior a T0 na organização da volta: preservado, mas fora da captura.
  await withTenantRls(db, orgA, async (tx) => {
    const entry = await tx.custodyEvent.findFirstOrThrow({ where: { tenant_id: orgA } });
    await tx.custodyEvent.create({ data: {
      tenant_id: orgA, process_id: entry.process_id, seq: entry.seq + 1, type: entry.type, payload: { tag: "antes" },
      occurred_at: new Date(ROLLBACK_PRE_T0), prev_hash: entry.hash, hash: "c".repeat(64),
    } });
  });

  const people = { platform: randomUUID(), group: randomUUID(), finance: randomUUID() };
  await db.user.createMany({ data: Object.entries(people).map(([role, id]) => (
    { id, tenant_id: orgA, name: `Pessoa ${role}`, email: `${role}-${id}@example.invalid` }
  )) });
  const batchId = randomUUID();
  await withTenantRls(db, orgA, (tx) => tx.legacyImportBatch.create({ data: {
    id: batchId, tenant_id: orgA, source_snapshot: "synthetic", extractor_version: "v1",
    transformer_version: "v2", dictionary_version: "v1", scope: "archive",
  } }));
  return { db, orgA, orgB, facts, target: { tenantId: orgA, batchId, people } };
}

test("T-21/T-22/T-23 antes da abertura: volta concluída, estado relido com o ERP fechado e isolamento", {
  timeout: 900_000,
}, async (t) => {
  const { db, orgA, orgB, target } = await seedDrill(t);
  const beforeB = await snapshotOrg(db, orgB);
  const result = await runBeforeOpenDrill(db, target, async () => {
    const { cutover: _ledger, ...facts } = await snapshotOrg(db, orgA);
    return facts;
  });
  assert.equal(result.before.custody.length, 2);
  assert.deepEqual(result.after, result.before, "a releitura reproduz os fatos da organização da volta");
  assert.deepEqual(await snapshotOrg(db, orgB), beforeB, "a organização B não mudou");
  t.diagnostic(`tempo de volta antes da abertura: ${Math.round(result.recoveryMs)} ms`);
});

test("T-21/T-22/T-23 depois da abertura: captura, destinos, conciliação, conclusão, releitura e isolamento", {
  timeout: 900_000,
}, async (t) => {
  const { db, orgA, orgB, facts, target } = await seedDrill(t);
  const beforeB = await snapshotOrg(db, orgB);
  const result = await runAfterOpenDrill(db, target, async () => {
    const { cutover: _ledger, ...preserved } = await snapshotOrg(db, orgA);
    return preserved;
  });
  assert.equal(result.capture.factRefs.length, facts.length, "o fato anterior a T0 fica fora da captura");
  assert.equal(result.reread.captureDigest, result.capture.captureDigest, "a releitura reproduz a captura");
  assert.deepEqual([...result.reread.factRefs].sort(), [...result.capture.factRefs].sort());
  assert.equal(result.before.custody.length, 2);
  assert.deepEqual(result.after, result.before, "a releitura reproduz os fatos da organização da volta");
  assert.deepEqual(await snapshotOrg(db, orgB), beforeB, "a organização B não mudou");
  t.diagnostic(`tempo de volta depois da abertura: ${Math.round(result.recoveryMs)} ms`);
});
