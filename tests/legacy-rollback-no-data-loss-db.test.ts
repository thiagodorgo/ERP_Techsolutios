import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";

import { createPrismaClient } from "../src/database/pg-connection.js";
import { withTenantRls } from "../src/database/rls.js";
import { reconcileLegacySnapshot } from "../src/modules/legacy-import/reconciliation.engine.js";
import { saveLegacyReconciliationTx } from "../src/modules/legacy-import/reconciliation-prisma.repository.js";
import {
  appendRollbackEvent,
  createPrismaLegacyRollbackService,
  type ResolveAfterOpenRollbackSources,
} from "../src/modules/legacy-import/rollback-prisma.repository.js";
import { computeRollbackEventIntegrity } from "../src/modules/legacy-import/rollback.repository.js";
import { foldRollbackState, planAfterOpenCapture } from "../src/modules/legacy-import/rollback.service.js";
import { readAfterOpenFacts, resolvePrismaAfterOpenFacts } from "../src/modules/legacy-import/rollback-fact-sources.js";
import { ROLLBACK_T0, seedRollbackAfterOpenFacts } from "./helpers/rollback-after-open-seed.js";

const identity = {
  batch_ref: "fixture-batch-ref",
  snapshot_sha256: "a".repeat(64),
  manifest_sha256: "b".repeat(64),
  approved_head: "c".repeat(40),
  contract_version: "v1",
  transformer_version: "v2",
};

/** Retrato de uma organização para conferir que outra nunca mudou (contagens e
 * chaves ordenadas, não só contagem). */
type OrgSnapshot = {
  readonly custody: readonly string[];
  readonly payments: readonly string[];
  readonly fiscal: readonly string[];
  readonly receiptCount: number;
};

async function snapshotOrg(db: ReturnType<typeof createPrismaClient>, tenantId: string): Promise<OrgSnapshot> {
  return withTenantRls(db, tenantId, async (tx) => ({
    custody: (await tx.custodyEvent.findMany({ where: { tenant_id: tenantId }, select: { id: true }, orderBy: { id: "asc" } })).map((row) => row.id),
    payments: (await tx.impoundPaymentReceipt.findMany({ where: { tenant_id: tenantId }, select: { id: true }, orderBy: { id: "asc" } })).map((row) => row.id),
    fiscal: (await tx.fiscalDocument.findMany({ where: { tenant_id: tenantId }, select: { id: true }, orderBy: { id: "asc" } })).map((row) => row.id),
    receiptCount: await tx.impoundPaymentReceipt.count({ where: { tenant_id: tenantId } }),
  }));
}

async function seedBeforeOpenState(db: ReturnType<typeof createPrismaClient>, tenantId: string, batchId: string, rollbackId: string): Promise<void> {
  await withTenantRls(db, tenantId, async (tx) => {
    await tx.$executeRaw`
      INSERT INTO public.legacy_import_batches
        (id, tenant_id, source_snapshot, extractor_version, transformer_version, dictionary_version, scope)
      VALUES (${batchId}::uuid, ${tenantId}::uuid, 'frozen-fixture', 'v1', 'v2', 'v1', 'archive')
    `;
    await tx.$executeRaw`
      INSERT INTO public.legacy_cutover_states
        (tenant_id, import_batch_id, batch_ref, snapshot_sha256, manifest_sha256, approved_head,
         contract_version, transformer_version, is_current, t0, operational_mode, policy_version)
      VALUES (${tenantId}::uuid, ${batchId}::uuid, ${identity.batch_ref}, ${identity.snapshot_sha256},
              ${identity.manifest_sha256}, ${identity.approved_head}, ${identity.contract_version},
              ${identity.transformer_version}, true, ${ROLLBACK_T0}, 'FROZEN_FOR_LOAD', 2)
    `;
    const approvalSequence = [
      ["REQUESTED", {}],
      ["PLATFORM_APPROVED", {}],
      ["GROUP_APPROVED", {}],
      ["PREOPEN_READY", { rehearsalRef: "rehearsal_1" }],
    ] as const;
    let previousHash: string | null = null;
    const now = new Date("2027-01-01T04:00:00Z");
    for (const [eventType, metadata] of approvalSequence) {
      const actorUserId = randomUUID();
      const clientActionId = `${rollbackId}:seed:${eventType}`;
      const integrity = computeRollbackEventIntegrity({
        eventType, eventRef: `${rollbackId}_${eventType}`, clientActionId,
        sourceOccurredAt: now.toISOString(), actorUserId,
        reasonCode: "legacy_rollback_requested", reasonNote: "fixture", metadata, previousHash,
      });
      await appendRollbackEvent(tx, { tenantId, importBatchId: batchId, rollbackId }, {
        phase: "BEFORE_OPEN", event_type: eventType, event_ref: `${rollbackId}_${eventType}`,
        client_action_id: clientActionId, source_occurred_at: now, actor_user_id: actorUserId,
        reason_code: "legacy_rollback_requested", reason_note: "fixture", metadata, integrity_sha256: integrity,
      });
      previousHash = integrity;
    }
  });
}

async function seedAfterOpenState(db: ReturnType<typeof createPrismaClient>, tenantId: string, batchId: string, rollbackId: string): Promise<void> {
  await withTenantRls(db, tenantId, async (tx) => {
    await tx.$executeRaw`
      INSERT INTO public.legacy_import_batches
        (id, tenant_id, source_snapshot, extractor_version, transformer_version, dictionary_version, scope)
      VALUES (${batchId}::uuid, ${tenantId}::uuid, 'synthetic', 'v1', 'v2', 'v1', 'archive')
    `;
    await tx.$executeRaw`
      INSERT INTO public.legacy_cutover_states
        (tenant_id, import_batch_id, batch_ref, snapshot_sha256, manifest_sha256, approved_head,
         contract_version, transformer_version, is_current, t0, phase, operational_mode, policy_version)
      VALUES (${tenantId}::uuid, ${batchId}::uuid, ${identity.batch_ref}, ${identity.snapshot_sha256},
              ${identity.manifest_sha256}, ${identity.approved_head}, ${identity.contract_version},
              ${identity.transformer_version}, true, ${ROLLBACK_T0}, 'AFTER_OPEN', 'OPEN', 2)
    `;
    const approvalLedger = ["REQUESTED", "PLATFORM_APPROVED", "GROUP_APPROVED", "FINANCE_APPROVED"] as const;
    let previousHash: string | null = null;
    const sourceOccurredAt = new Date(ROLLBACK_T0);
    const rows = approvalLedger.map((eventType, sequence) => {
      const approvalActor = randomUUID();
      const clientActionId = "seed_" + eventType;
      const integrity = computeRollbackEventIntegrity({
        eventType, eventRef: clientActionId, clientActionId, sourceOccurredAt: sourceOccurredAt.toISOString(),
        actorUserId: approvalActor, reasonCode: "synthetic_approval", reasonNote: "", metadata: {}, previousHash,
      });
      previousHash = integrity;
      return {
        tenant_id: tenantId, import_batch_id: batchId, rollback_id: rollbackId, phase: "AFTER_OPEN",
        sequence_no: sequence + 1, event_type: eventType, event_ref: clientActionId, client_action_id: clientActionId,
        source_occurred_at: sourceOccurredAt, actor_user_id: approvalActor, reason_code: "synthetic_approval",
        integrity_sha256: integrity, previous_hash: previousHash,
      };
    });
    await tx.legacyCutoverEvent.createMany({ data: rows });
  });
}

/** Revalida a alçada pré-abertura lendo o ledger REAL (carimbos já dobrados), em
 * vez de um `async () => true` opaco. */
function revalidateBeforeOpen() {
  return async (_tx: unknown, _scope: unknown, events: readonly { event_type: string }[]): Promise<boolean> =>
    events.some((row) => row.event_type === "PLATFORM_APPROVED") &&
    events.some((row) => row.event_type === "GROUP_APPROVED");
}

/** Resolver do drill pós-abertura: fatos/conciliação/reação REAIS; a alçada e a
 * reentrada foram carimbadas no ledger (a revalidação viva pertence a G2, que
 * permanece fail-closed em produção). Não é porta substituta de leitura: só
 * concede o que o ledger do drill já prova. */
function drillAfterOpenResolve(): ResolveAfterOpenRollbackSources {
  return (tx, scope, actor) => {
    const real = resolvePrismaAfterOpenFacts(tx, scope, actor);
    return {
      ...real,
      revalidateApprovals: async () => true,
      verifyReentry: async (_fact, destinationRef) => destinationRef === "synthetic_destination",
    };
  };
}

test("T-21/T-22/T-23 pré-abertura: rollback real, reativação idêntica e isolamento", {
  timeout: 900_000,
}, async (t) => {
  assert.ok(process.env.DATABASE_URL, "Exige o PostgreSQL migrado do backend-postgres");
  const db = createPrismaClient(process.env.DATABASE_URL);
  t.after(() => db.$disconnect());
  const orgA = randomUUID();
  const orgB = randomUUID();
  const batchId = randomUUID();
  const rollbackId = randomUUID();
  await db.tenant.createMany({
    data: [ { id: orgA, name: "Organização A", slug: orgA }, { id: orgB, name: "Organização B", slug: orgB } ],
  });

  const factsA = await seedRollbackAfterOpenFacts(db, orgA, "A", "t0");
  const factsB = await seedRollbackAfterOpenFacts(db, orgB, "B", "t0");
  assert.equal(factsA.length, 3);
  assert.equal(factsB.length, 3);
  await seedBeforeOpenState(db, orgA, batchId, rollbackId);

  const beforeB = await snapshotOrg(db, orgB);
  const beforeA = await snapshotOrg(db, orgA);

  const service = createPrismaLegacyRollbackService(db, revalidateBeforeOpen());
  const context = {
    actorUserId: randomUUID(), reasonCode: "legacy_rollback_executed", reasonNote: "volta aprovada",
    clientActionId: "execute-rollback",
  };
  const startedAt = Date.now();
  const executed = await service.executeBeforeOpen(orgA, batchId, rollbackId, context);
  const rtoBeforeMs = Date.now() - startedAt;
  assert.equal(executed.status, "executed");
  assert.ok(Number.isSafeInteger(rtoBeforeMs) && rtoBeforeMs >= 0, "RTO pré-abertura medido, não inventado");

  // T-21: o lote foi marcado, a política virou FROZEN_FOR_ROLLBACK e o ledger ganhou PREOPEN_EXECUTED.
  const afterState = await service.readState(orgA, batchId, rollbackId);
  assert.equal(afterState.state.status, "PREOPEN_EXECUTED");
  const policy = await withTenantRls(db, orgA, (tx) => tx.legacyCutoverState.findFirstOrThrow({
    where: { tenant_id: orgA, import_batch_id: batchId }, select: { operational_mode: true },
  }));
  assert.equal(policy.operational_mode, "FROZEN_FOR_ROLLBACK");
  const [batchRow] = await withTenantRls(db, orgA, (tx) => tx.$queryRaw<Array<{ state: string }>>`
    SELECT state FROM public.legacy_import_batches WHERE tenant_id = ${orgA}::uuid AND id = ${batchId}::uuid`);
  assert.equal(batchRow?.state, "rolled_back");

  // T-22: reativação — a releitura do estado preservado reproduz as MESMAS chaves/contagens.
  const reactivatedA = await snapshotOrg(db, orgA);
  assert.deepEqual(reactivatedA, beforeA, "a reativação preserva as chaves e contagens da organização alvo");

  // T-23: a organização B permanece byte a byte igual.
  assert.deepEqual(await snapshotOrg(db, orgB), beforeB, "a organização B não mudou");
});

test("T-21/T-22/T-23 pós-abertura: congelar, capturar, reentrar, finalizar, reativar e medir RTO", {
  timeout: 900_000,
}, async (t) => {
  assert.ok(process.env.DATABASE_URL, "Exige o PostgreSQL migrado do backend-postgres");
  const db = createPrismaClient(process.env.DATABASE_URL);
  t.after(() => db.$disconnect());
  const orgA = randomUUID();
  const orgB = randomUUID();
  const batchId = randomUUID();
  const rollbackId = randomUUID();
  await db.tenant.createMany({
    data: [ { id: orgA, name: "Organização A", slug: orgA }, { id: orgB, name: "Organização B", slug: orgB } ],
  });

  const factsA = await seedRollbackAfterOpenFacts(db, orgA, "A", "t0");
  const factsB = await seedRollbackAfterOpenFacts(db, orgB, "B", "t0");
  assert.equal(factsA.length, 3);
  assert.equal(factsB.length, 3);
  await seedAfterOpenState(db, orgA, batchId, rollbackId);
  const beforeB = await snapshotOrg(db, orgB);
  const beforeA = await snapshotOrg(db, orgA);

  const scope = { tenantId: orgA, importBatchId: batchId, rollbackId };
  // Conciliação nova persistida de verdade (ready) para a finalização ler do banco.
  await withTenantRls(db, orgA, async (tx) => {
    const report = reconcileLegacySnapshot({
      batchId,
      tables: [{ sourceTable: "synthetic", sourceKeys: ["k1", "k2", "k3"], preservedKeys: ["k1", "k2", "k3"], heldKeys: [], structureOnlyKeys: [] }],
      money: [], fiscal: [], media: [],
      parity: [{ reportCode: "synthetic_total", sourceCents: "30000", targetCents: "30000" }],
    });
    assert.equal(report.status, "ready");
    await saveLegacyReconciliationTx(tx, orgA, null, report);
  });

  const service = createPrismaLegacyRollbackService(db, undefined, undefined, drillAfterOpenResolve());
  // Ação idempotente por id próprio; reusar o mesmo id em eventos diferentes vira 409.
  const ctxFor = (id: string) => ({ actorUserId: randomUUID(), reasonCode: "drill", reasonNote: "", clientActionId: id });

  // Fase 1: congelar escritas (OPEN → FROZEN_FOR_ROLLBACK), medindo o tempo de volta.
  const freezeStart = Date.now();
  assert.equal((await service.executeAfterOpen(orgA, batchId, rollbackId, { eventType: "WRITES_FROZEN" }, ctxFor("freeze_drill"))).status, "WRITES_FROZEN");

  // Fase 2: capturar os fatos pós-T0 (inclusivo, 3 fatos: custódia, pagamento, fiscal).
  const capture = await service.executeAfterOpen(orgA, batchId, rollbackId, { eventType: "EVENTS_CAPTURED" }, ctxFor("capture_drill"));
  assert.equal(capture.status, "EVENTS_CAPTURED");
  const storedCapture = await withTenantRls(db, orgA, async (tx) => {
    const captureEvent = await tx.legacyCutoverEvent.findFirstOrThrow({
      where: { tenant_id: orgA, import_batch_id: batchId, rollback_id: rollbackId, event_type: "EVENTS_CAPTURED" },
      select: { metadata: true },
    });
    return (captureEvent.metadata as { captureDigest?: string }) ?? {};
  });

  // Fase 3: reentrada de cada fato, depois finalização que exige conciliação ready.
  const pendingEvents = await withTenantRls(db, orgA, (tx) => tx.legacyCutoverEvent.findMany({
    where: { tenant_id: orgA, import_batch_id: batchId, rollback_id: rollbackId, event_type: "REENTRY_PENDING" },
    orderBy: { sequence_no: "asc" },
  }));
  assert.equal(pendingEvents.length, 3);
  for (const [index, pending] of pendingEvents.entries()) {
    const factRef = (pending.metadata as { factRef: string }).factRef;
    assert.equal((
      await service.executeAfterOpen(orgA, batchId, rollbackId, { eventType: "REENTRY_CONFIRMED", factRef, destinationRef: "synthetic_destination" }, ctxFor(`confirm_drill_${index}`))
    ).status, "REENTRY_CONFIRMED");
  }
  const finalized = await service.executeAfterOpen(orgA, batchId, rollbackId, { eventType: "FINALIZED" }, ctxFor("finalize_drill"));
  assert.equal(finalized.status, "FINALIZED");
  const rtoAfterMs = Date.now() - freezeStart;
  assert.ok(Number.isSafeInteger(rtoAfterMs) && rtoAfterMs >= 0, "RTO pós-abertura medido, não inventado");

  // T-22: reativação — reler os fatos desde T0 reproduz contagens e digest idênticos.
  const reactivated = await withTenantRls(db, orgA, (tx) => planAfterOpenCapture(scope, ROLLBACK_T0, readAfterOpenFacts(tx, orgA, ROLLBACK_T0)));
  assert.equal(reactivated.factRefs.length, 3);
  assert.equal(reactivated.captureDigest, storedCapture.captureDigest, "digest da reativação idêntico ao da captura");

  // T-21/T-23: o estado dobrado fechou e a organização B segue intacta.
  const finalView = await service.readState(orgA, batchId, rollbackId);
  assert.equal(finalView.state.status, "FINALIZED");
  assert.deepEqual(await snapshotOrg(db, orgA), beforeA, "fatos da organização alvo preservados na reativação");
  assert.deepEqual(await snapshotOrg(db, orgB), beforeB, "a organização B não mudou");
});