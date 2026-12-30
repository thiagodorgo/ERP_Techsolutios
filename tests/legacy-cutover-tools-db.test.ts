import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { createRequire } from "node:module";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { createPrismaClient } from "../src/database/pg-connection.js";
import { withTenantRls } from "../src/database/rls.js";
import { runCutoverTransition } from "../scripts/legacy-import/cutover-transition.js";
import { compareLoadFingerprints, readLoadFingerprint } from "../scripts/legacy-import/load-fingerprint.js";
import { readOnlyTenant } from "../scripts/legacy-import/operational-evidence.js";
import { readFollowupCounts } from "../scripts/legacy-import/post-cutover-followup.js";
import { buildReturnProof, keepingOthersUnchanged, readOtherOrganizations, runReturn, type ReturnPhase } from "../scripts/legacy-import/rehearsal-returns.js";
import { readExternalEffects, readVolume } from "../scripts/legacy-import/rehearsal-step.js";
import { openWithoutGates, prepareReturnCopy } from "./helpers/rehearsal-return-copy.js";

test("ferramentas da virada no PostgreSQL: leitura por organização, carga repetida e transição", { timeout: 600_000 }, async (t) => {
  const connection = process.env.DATABASE_URL;
  assert.ok(connection, "Exige o PostgreSQL migrado do backend-postgres");
  // Base pr�pria: a volta compara TODAS as outras organiza��es antes e depois. No banco comum da CI, as su�tes que rodam
  // ao mesmo tempo mudam as delas nesse intervalo, e a volta seria reprovada pelo dado de outro teste.
  const url = new URL(connection);
  const databaseName = `${decodeURIComponent(url.pathname).slice(1)}_virada_${randomUUID().slice(0, 8)}`;
  assert.match(databaseName, /^[a-z0-9_]{1,63}$/);
  url.pathname = `/${databaseName}`;
  const admin = createPrismaClient(connection);
  const db = createPrismaClient(url.href);
  t.after(async () => {
    await db.$disconnect();
    await admin.$executeRawUnsafe(`DROP DATABASE IF EXISTS "${databaseName}" WITH (FORCE)`);
    await admin.$disconnect();
  });
  await admin.$executeRawUnsafe(`CREATE DATABASE "${databaseName}" TEMPLATE template0`);
  execFileSync(process.execPath, [createRequire(import.meta.url).resolve("prisma/build/index.js"), "migrate", "deploy"], {
    cwd: fileURLToPath(new URL("..", import.meta.url)), env: { ...process.env, DATABASE_URL: url.href }, stdio: "pipe",
  });
  const [tenantId, otherTenantId, batchId] = [randomUUID(), randomUUID(), randomUUID()];
  for (const id of [tenantId, otherTenantId]) await db.tenant.create({ data: { id, name: "Organização de ensaio", slug: id } });
  const fingerprint = (tenant = tenantId) => readOnlyTenant(url, tenant, (tx) => readLoadFingerprint(tx, tenant));
  const account = await withTenantRls(db, tenantId, (tx) => tx.financialAccount.create({ data: { tenant_id: tenantId, name: "Conta de ensaio" } }));
  const entry = () => withTenantRls(db, tenantId, (tx) => tx.financialEntry.create({ data: {
    tenant_id: tenantId, account_id: account.id, direction: "in", amount: "12.34", payment_method: "cash", competencia: "2026-12",
  } }));

  await t.test("o retrato conta só a organização pedida e a repetição sem mudança é igual", async () => {
    const otherBefore = await fingerprint(otherTenantId);
    await entry();
    const before = await fingerprint();
    assert.deepEqual([before.financial_entries.rows, before.financial_entries.cents], ["1", "1234"]);
    assert.deepEqual(compareLoadFingerprints(before, await fingerprint()), []);
    assert.deepEqual(await fingerprint(otherTenantId), otherBefore);
    assert.equal(otherBefore.financial_entries.rows, "0");
  });

  await t.test("linha nova e alteração de conteúdo aparecem; a marca de atualização sozinha não", async () => {
    const before = await fingerprint();
    const created = await entry();
    assert.deepEqual(compareLoadFingerprints(before, await fingerprint()).map((line) => line.field), ["rows", "cents"]);
    const second = await fingerprint();
    const change = (data: { updated_at?: Date; description?: string }) => withTenantRls(db, tenantId, (tx) =>
      tx.financialEntry.updateMany({ where: { tenant_id: tenantId, id: created.id }, data }));
    await change({ updated_at: new Date(0) });
    assert.deepEqual(compareLoadFingerprints(second, await fingerprint()), []);
    await change({ description: "texto alterado" });
    assert.deepEqual(compareLoadFingerprints(second, await fingerprint()).map((line) => line.field), ["content"]);
  });

  await t.test("as medidas da semana e do ensaio rodam no esquema real e a leitura não grava", async () => {
    await withTenantRls(db, tenantId, (tx) => tx.historicalAttachment.create({ data: {
      tenant_id: tenantId, source_system: "ensaio", source_table: "fotos", source_key: "1", source_column: "arquivo",
      piece_role: "photo", kind: "photo", status: "missing",
    } }));
    const until = new Date(Date.now() + 60_000);
    const counts = await readOnlyTenant(url, tenantId, (tx) => readFollowupCounts(tx, tenantId, until));
    assert.equal(counts.legacy_photo_missing, 1);
    assert.equal(Object.values(counts).reduce((sum, count) => sum + count, 0), 1);
    const other = await readOnlyTenant(url, otherTenantId, (tx) => readFollowupCounts(tx, otherTenantId, until));
    assert.ok(Object.values(other).every((count) => count === 0));
    const effects = await readOnlyTenant(url, tenantId, (tx) => readExternalEffects(tx, tenantId));
    assert.ok(Object.values(effects).every((count) => count === 0));
    const event = await withTenantRls(db, tenantId, (tx) => tx.payoutOutboxEvent.create({ data: {
      tenant_id: tenantId, aggregate_type: "refund", aggregate_id: randomUUID(), event_type: "fixture", target: "stripe",
      idempotency_key: `fixture-${tenantId}`, payload: {}, occurred_at: new Date(), attempts: 1,
      next_attempt_at: new Date("2030-01-01T00:00:00Z"),
    } }));
    const tried = await readOnlyTenant(url, tenantId, (tx) => readExternalEffects(tx, tenantId));
    await withTenantRls(db, tenantId, (tx) => tx.payoutOutboxEvent.updateMany({ where: { tenant_id: tenantId, id: event.id }, data: { attempts: 2 } }));
    const retried = await readOnlyTenant(url, tenantId, (tx) => readExternalEffects(tx, tenantId));
    assert.deepEqual([tried.payout, retried.payout], [1, 2]);
    const volume = await readOnlyTenant(url, tenantId, (tx) => readVolume(tx, tenantId, [batchId]));
    assert.equal(volume.media_bytes, "0");
    assert.ok(BigInt(volume.database_bytes) > 0n);
    await assert.rejects(readOnlyTenant(url, tenantId, (tx) => tx.financialAccount.create({ data: { tenant_id: tenantId, name: "Proibida" } })));
  });

  for (const [phase, captured] of [["return_pre_open", 0], ["return_post_open", 2]] as [ReturnPhase, number][]) {
    await t.test(`${phase}: a volta do ensaio chega ao fim no esquema real, com o ERP fechado e a outra organização intacta`, async () => {
      const [returned, batch] = [randomUUID(), randomUUID()];
      await db.tenant.create({ data: { id: returned, name: "Organização de ensaio", slug: returned } });
      const person = async () => (await db.user.create({ data: {
        tenant_id: returned, name: "Pessoa de ensaio", email: `${randomUUID()}@example.invalid`, status: "active",
      } })).id;
      const people = { platform: await person(), group: await person(), finance: await person() };
      await withTenantRls(db, returned, (tx) => tx.$executeRaw`
        INSERT INTO public.legacy_import_batches
          (id, tenant_id, source_snapshot, extractor_version, transformer_version, dictionary_version, scope)
        VALUES (${batch}::uuid, ${returned}::uuid, 'synthetic', 'v1', 'v2', 'v1', 'archive')`);
      const request = {
        tenantId: returned, executionRef: "ensaio_1", people, confirmationRef: "confirmacao_1", maxWorkSeconds: 1,
        identity: {
          batch_ref: batch, snapshot_sha256: "a".repeat(64), manifest_sha256: "b".repeat(64),
          approved_head: "c".repeat(40), contract_version: "v1", transformer_version: "v2",
        },
      };
      await prepareReturnCopy(db, request, batch, new Date().toISOString());
      const other = await fingerprint();
      // A alçada lida do banco tem prova própria em `legacy-rollback-sources-db`.
      const readActor = async (_tx: unknown, _tenant: string, userId: string) => ({
        platformOperator: userId === people.platform, groupManager: userId === people.group, finance: userId === people.finance, identityId: userId,
      });
      const record = await keepingOthersUnchanged(() => readOtherOrganizations(url, returned), () =>
        runReturn(phase, db, request, { readActor, readFingerprint: () => fingerprint(returned), open: openWithoutGates(db, request) }));
      assert.ok(record.otherOrganizations >= 1);
      assert.deepEqual(record, { status: "passed", reason: null, captured, replayed: captured, differences: [], otherOrganizations: record.otherOrganizations });
      const now = new Date().toISOString();
      assert.equal(buildReturnProof(phase, request.identity, record, now, now).status, "passed");
      assert.deepEqual(await fingerprint(), other);
    });
  }

  await t.test("transição seca não deixa linha; aplicada deixa uma, e quem não opera a plataforma é recusado", async () => {
    const user = await db.user.create({ data: { tenant_id: tenantId, name: "Pessoa de ensaio", email: `${randomUUID()}@example.invalid`, status: "active" } });
    await withTenantRls(db, tenantId, (tx) => tx.$executeRaw`
      INSERT INTO public.legacy_import_batches
        (id, tenant_id, source_snapshot, extractor_version, transformer_version, dictionary_version, scope)
      VALUES (${batchId}::uuid, ${tenantId}::uuid, 'synthetic', 'v1', 'v2', 'v1', 'archive')`);
    const identity = {
      batch_ref: batchId, snapshot_sha256: "a".repeat(64), manifest_sha256: "b".repeat(64),
      approved_head: "c".repeat(40), contract_version: "v1", transformer_version: "v2",
    };
    const request = { tenantId, batchId, identity, actorUserId: user.id };
    const states = () => withTenantRls(db, tenantId, (tx) => tx.legacyCutoverState.count({ where: { tenant_id: tenantId } }));
    await assert.rejects(runCutoverTransition(db, "prepare", request, { apply: true, covered: true }), /cutover_approval_missing/);
    const readActor = async () => ({ platformOperator: true, finance: false, groupManager: false, identityId: null });
    assert.equal((await runCutoverTransition(db, "prepare", request, { apply: false, covered: true, readActor })).mode, "PREPARING");
    assert.equal(await states(), 0);
    await runCutoverTransition(db, "prepare", request, { apply: true, covered: true, readActor });
    assert.equal(await states(), 1);
    await assert.rejects(
      runCutoverTransition(db, "freeze", { ...request, t0: new Date().toISOString() }, { apply: true, covered: true, readActor, maximumWorkSeconds: 60 }),
      /cutover_preparation_pending/);
  });
});
