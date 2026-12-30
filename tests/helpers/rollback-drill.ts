import assert from "node:assert/strict";
import { setTimeout as wait } from "node:timers/promises";

import type { Prisma, PrismaClient } from "@prisma/client";

import { withTenantRls } from "../../src/database/rls.js";
import { createPrismaCutoverTransitions } from "../../src/modules/legacy-import/cutover-state-prisma.repository.js";
import { saveLegacyReconciliationTx } from "../../src/modules/legacy-import/reconciliation-prisma.repository.js";
import { reconcileLegacySnapshot } from "../../src/modules/legacy-import/reconciliation.engine.js";
import {
  readAfterOpenFacts, resolvePrismaAfterOpenFacts, withPrismaReconciliation,
} from "../../src/modules/legacy-import/rollback-fact-sources.js";
import { createPrismaLegacyRollbackService } from "../../src/modules/legacy-import/rollback-prisma.repository.js";
import { planAfterOpenCapture, readStoredAfterOpenCapture } from "../../src/modules/legacy-import/rollback.service.js";
import { ROLLBACK_T0 } from "./rollback-after-open-seed.js";

export type DrillPeople = { readonly platform: string; readonly group: string; readonly finance: string };
export type DrillTarget = { readonly tenantId: string; readonly batchId: string; readonly people: DrillPeople };

const cutoverIdentity = {
  batch_ref: "fixture-batch-ref",
  snapshot_sha256: "a".repeat(64),
  manifest_sha256: "b".repeat(64),
  approved_head: "c".repeat(40),
  contract_version: "v1",
  transformer_version: "v2",
};
const REHEARSAL_REF = "ensaio_sintetico_1";
const TECHNICAL_CONFIRMATION = "confirmacao_tecnica_1";
const destinationFor = (factRef: string) => `destino_${factRef.slice(0, 16)}`;

type LedgerRow = { readonly event_type: string; readonly actor_user_id: string };

/** O percurso da virada e da volta pelos serviços do produto. O ensaio só fornece as alçadas, o parecer
 * financeiro e as confirmações externas; a conciliação é medida no banco, pela fonte do produto. */
function drillServices(db: PrismaClient, { tenantId, batchId, people }: DrillTarget) {
  const cutover = createPrismaCutoverTransitions(db, {
    async readApproval() {
      return {
        tenantId, batchId, identity: cutoverIdentity, actorId: people.platform,
        coverageApproved: true, openingApproved: true, t0: ROLLBACK_T0,
      };
    },
    async readPreviousWork() { return { maximumLifetimeMs: 1, previousJobs: 0, previousDispatches: 0 }; },
    async readFinancial() { return { overall: "ready", blockers: [] }; },
  });
  const signer = { PLATFORM_APPROVED: people.platform, GROUP_APPROVED: people.group, FINANCE_APPROVED: people.finance } as const;
  const signedBy = (rows: readonly LedgerRow[], stamps: readonly (keyof typeof signer)[]) =>
    stamps.every((stamp) => rows.some((row) => row.event_type === stamp && row.actor_user_id === signer[stamp]));
  const service = createPrismaLegacyRollbackService(
    db,
    async (_tx, _scope, rows) => signedBy(rows, ["PLATFORM_APPROVED", "GROUP_APPROVED"]),
    {
      async revalidateGroupManager(_tx, _scope, actorUserId) { return actorUserId === people.group; },
      async verifyTechnicalConfirmation(_tx, _scope, ref) { return ref === TECHNICAL_CONFIRMATION; },
    },
    withPrismaReconciliation((tx, scope, actor) => ({
      // Fatos, dreno, conciliação e releitura são os do produto.
      ...resolvePrismaAfterOpenFacts(tx, scope, actor),
      async revalidateApprovals(financeRequired) {
        const rows = await tx.legacyCutoverEvent.findMany({
          where: { tenant_id: scope.tenantId, import_batch_id: scope.importBatchId, rollback_id: scope.rollbackId },
        });
        return signedBy(rows, ["PLATFORM_APPROVED", "GROUP_APPROVED", ...(financeRequired ? ["FINANCE_APPROVED" as const] : [])]);
      },
      async verifyReentry({ factRef }, destinationRef) { return destinationRef === destinationFor(factRef); },
    })),
    {
      async revalidateStamp(_tx, _scope, { eventType, actorUserId }) { return signer[eventType] === actorUserId; },
      async readPreOpenRehearsal() { return REHEARSAL_REF; },
    },
  );
  return { cutover, service };
}

const cutoverScope = ({ tenantId, batchId }: DrillTarget) => ({ tenantId, batchId, identity: cutoverIdentity });
const act = (actorUserId: string, clientActionId: string) =>
  ({ actorUserId, clientActionId, reasonCode: "drill", reasonNote: "" });

async function freezeForLoad(db: PrismaClient, target: DrillTarget) {
  const services = drillServices(db, target);
  await services.cutover.prepare(cutoverScope(target));
  await wait(10); // o prazo do trabalho anterior (1 ms no ensaio) tem de vencer
  await services.cutover.freeze(cutoverScope(target));
  return services;
}

async function readOperationalState(db: PrismaClient, { tenantId, batchId }: DrillTarget) {
  return withTenantRls(db, tenantId, async (tx) => {
    const policy = await tx.legacyCutoverState.findFirstOrThrow({ where: { tenant_id: tenantId, import_batch_id: batchId } });
    const batch = await tx.legacyImportBatch.findFirstOrThrow({ where: { tenant_id: tenantId, id: batchId } });
    return { mode: policy.operational_mode, phase: policy.phase, batch: batch.state };
  });
}

/** Volta antes da abertura: carga congelada, carimbos, execução, reabertura do sistema antigo e
 * conclusão. `readPreserved` relê a organização antes de qualquer abertura do ERP. */
export async function runBeforeOpenDrill<T>(db: PrismaClient, target: DrillTarget, readPreserved: () => Promise<T>) {
  const { tenantId, batchId, people } = target;
  const { cutover, service } = await freezeForLoad(db, target);
  const before = await readPreserved();

  const startedAt = performance.now();
  const { rollbackId } = await service.requestRollback(tenantId, batchId, "BEFORE_OPEN", act(people.platform, "pre_request"));
  const args = [tenantId, batchId, rollbackId] as const;
  await assert.rejects(service.executeBeforeOpen(...args, act(people.platform, "pre_early")),
    { reason: "legacy_rollback_not_approved" }, "sem os carimbos a volta não executa");
  await service.approveRollback(...args, "PLATFORM_APPROVED", act(people.platform, "pre_platform"));
  await service.approveRollback(...args, "GROUP_APPROVED", act(people.group, "pre_group"));
  assert.equal((await service.readState(...args)).state.status, "PREOPEN_READY");
  await service.executeBeforeOpen(...args, act(people.platform, "pre_execute"));
  assert.deepEqual(await readOperationalState(db, target), { mode: "FROZEN_FOR_ROLLBACK", phase: "BEFORE_OPEN", batch: "rolled_back" });

  await service.advanceBeforeOpen(...args, { eventType: "LEGACY_REOPEN_AUTHORIZED" }, act(people.group, "pre_authorize"));
  await service.advanceBeforeOpen(
    ...args, { eventType: "LEGACY_REOPEN_CONFIRMED", confirmationRef: TECHNICAL_CONFIRMATION }, act(people.platform, "pre_confirm"),
  );
  await service.advanceBeforeOpen(...args, { eventType: "FINALIZED" }, act(people.platform, "pre_finalize"));
  assert.equal((await service.readState(...args)).state.status, "FINALIZED");

  const after = await readPreserved();
  const recoveryMs = performance.now() - startedAt;
  // A releitura aconteceu com o ERP fechado, e uma volta concluída não reabre sozinha.
  await assert.rejects(cutover.open(cutoverScope(target)), /cutover_opening_blocked/);
  return { before, after, recoveryMs };
}

const LOADED_TABLE = "veiculos_apresentar";
const loadedKeys = ["1", "2"];

/** O acervo que a carga deixa no banco, e que a medição da volta relê. */
async function saveArchive(db: PrismaClient, { tenantId, batchId }: DrillTarget) {
  await withTenantRls(db, tenantId, (tx: Prisma.TransactionClient) => tx.historicalRecord.createMany({
    data: loadedKeys.map((source_key) => ({
      tenant_id: tenantId, import_batch_id: batchId, source_system: "drill", source_table: LOADED_TABLE, source_key,
      record_class: "historical", period_state: "historical", payload: {}, payload_schema_version: `${LOADED_TABLE}@1`,
    })),
  }));
}

async function saveReconciliation(db: PrismaClient, { tenantId, batchId }: DrillTarget, keys: readonly string[]) {
  const report = reconcileLegacySnapshot({
    batchId, money: [], fiscal: [], media: [], parity: [],
    tables: [{ sourceTable: LOADED_TABLE, sourceKeys: [...keys], preservedKeys: [...keys], heldKeys: [], structureOnlyKeys: [] }],
  });
  assert.equal(report.status, "ready");
  await withTenantRls(db, tenantId, (tx: Prisma.TransactionClient) => saveLegacyReconciliationTx(tx, tenantId, null, report));
}

/** Volta depois da abertura: abertura real, congelamento, captura, destino de cada fato, conciliação
 * medida depois do último destino, conclusão e releitura dos fatos com o ERP ainda fechado. */
export async function runAfterOpenDrill<T>(db: PrismaClient, target: DrillTarget, readPreserved: () => Promise<T>) {
  const { tenantId, batchId, people } = target;
  const { cutover, service } = await freezeForLoad(db, target);
  // A carga grava a conciliação dela antes da abertura, como no produto.
  await saveArchive(db, target);
  await saveReconciliation(db, target, loadedKeys);
  await cutover.open(cutoverScope(target));
  assert.deepEqual(await readOperationalState(db, target), { mode: "OPEN", phase: "AFTER_OPEN", batch: "planned" });
  const before = await readPreserved();

  const startedAt = performance.now();
  const { rollbackId } = await service.requestRollback(tenantId, batchId, "AFTER_OPEN", act(people.platform, "post_request"));
  const args = [tenantId, batchId, rollbackId] as const;
  await service.approveRollback(...args, "PLATFORM_APPROVED", act(people.platform, "post_platform"));
  await service.approveRollback(...args, "GROUP_APPROVED", act(people.group, "post_group"));
  await service.approveRollback(...args, "FINANCE_APPROVED", act(people.finance, "post_finance"));
  await service.executeAfterOpen(...args, { eventType: "WRITES_FROZEN" }, act(people.platform, "post_freeze"));
  await service.executeAfterOpen(...args, { eventType: "EVENTS_CAPTURED" }, act(people.platform, "post_capture"));

  const scope = { tenantId, importBatchId: batchId, rollbackId };
  const ledger = () => withTenantRls(db, tenantId, (tx) => tx.legacyCutoverEvent.findMany({
    where: { tenant_id: tenantId, import_batch_id: batchId, rollback_id: rollbackId }, orderBy: { sequence_no: "asc" },
  }));
  const stored = readStoredAfterOpenCapture(scope, (await ledger()).map((row) => ({ eventType: row.event_type, metadata: row.metadata })));
  assert.ok(stored, "a captura ficou gravada no ledger");
  const { capture } = stored;
  const finalize = () => service.executeAfterOpen(...args, { eventType: "FINALIZED" }, act(people.platform, "post_finalize"));
  await assert.rejects(finalize(), { reason: "legacy_rollback_invalid_transition" }, "fato sem destino não conclui");
  const remeasure = () => service.remeasureReconciliation(...args, people.platform);
  await assert.rejects(remeasure(), { reason: "legacy_rollback_invalid_transition" }, "fato sem destino não remede");
  const storedReconciliation = () => withTenantRls(db, tenantId, (tx) => tx.legacyReconciliationResult.findMany({
    where: { tenant_id: tenantId, import_batch_id: batchId }, orderBy: [{ report_version: "asc" }, { dimension: "asc" }],
  }));
  const fromLoad = await storedReconciliation();
  for (const [index, factRef] of capture.factRefs.entries()) {
    await service.executeAfterOpen(
      ...args, { eventType: "REENTRY_CONFIRMED", factRef, destinationRef: destinationFor(factRef) }, act(people.platform, `post_confirm_${index}`),
    );
  }
  await assert.rejects(finalize(), { reason: "legacy_rollback_reconciliation_pending" }, "sem conciliação posterior não conclui");
  // Regravar a versão da carga não resolve: igual não muda a hora, diferente é recusada.
  await saveReconciliation(db, target, loadedKeys);
  await assert.rejects(finalize(), { reason: "legacy_rollback_reconciliation_pending" });
  await assert.rejects(saveReconciliation(db, target, capture.factRefs), /reconciliation_integrity_mismatch/);

  // A medição tem de ser posterior ao último destino; a espera tira o empate de milissegundo.
  const lastConfirmation = (await ledger()).at(-1)!.source_occurred_at.getTime();
  while (Date.now() <= lastConfirmation) await wait(1);
  assert.equal((await remeasure()).measurement, 1);
  const again = await remeasure();
  assert.deepEqual([again.measurement, again.status], [2, "ready"], "remedir de novo cria outra versão");
  const stored2 = await storedReconciliation();
  assert.deepEqual(stored2.filter((row) => !row.report_version.includes("#")), fromLoad, "a conciliação da carga fica intacta");
  assert.equal(stored2.length, fromLoad.length * 3);
  await finalize();
  await assert.rejects(remeasure(), { reason: "legacy_rollback_invalid_transition" }, "volta concluída não remede");
  assert.equal((await service.readState(...args)).state.status, "FINALIZED");

  const reread = await withTenantRls(db, tenantId, async (tx) =>
    planAfterOpenCapture(scope, ROLLBACK_T0, await readAfterOpenFacts(tx, tenantId, ROLLBACK_T0)));
  const after = await readPreserved();
  const recoveryMs = performance.now() - startedAt;
  assert.deepEqual(await readOperationalState(db, target), { mode: "FROZEN_FOR_ROLLBACK", phase: "AFTER_OPEN", batch: "planned" },
    "a releitura termina com o ERP ainda fechado");
  return { before, after, recoveryMs, capture, reread, ledger: await ledger() };
}
