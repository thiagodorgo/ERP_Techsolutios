import { setTimeout as wait } from "node:timers/promises";
import type { PrismaClient } from "@prisma/client";

import { withTenantRls } from "../../src/database/rls.js";
import { createPrismaCutoverTransitions } from "../../src/modules/legacy-import/cutover-state-prisma.repository.js";
import { saveLegacyReconciliationTx } from "../../src/modules/legacy-import/reconciliation-prisma.repository.js";
import { reconcileLegacySnapshot } from "../../src/modules/legacy-import/reconciliation.engine.js";
import type { LegacyReconciliationSnapshot } from "../../src/modules/legacy-import/reconciliation.types.js";
import type { ReturnOptions, ReturnRequest } from "../../scripts/legacy-import/rehearsal-returns.js";

/** Abre a cópia sem os portões: o percurso da volta é provado à parte da abertura. */
export const openWithoutGates = (db: PrismaClient, { people }: Pick<ReturnRequest, "people">): ReturnOptions["open"] => (scope) =>
  createPrismaCutoverTransitions(db, {
    readApproval: async () => ({ ...scope, actorId: people.platform, coverageApproved: true, openingApproved: true }),
    readPreviousWork: async () => ({}),
    readFinancial: async () => ({ overall: "ready", blockers: [] }),
  }).open(scope);

/** Deixa a organização como a carga a entrega ao ensaio: lote conciliado e ERP congelado. */
export async function prepareReturnCopy(
  db: PrismaClient, { tenantId, identity, people }: Pick<ReturnRequest, "tenantId" | "identity" | "people">, batchId: string, t0: string, snapshot?: LegacyReconciliationSnapshot,
  archive: readonly Record<string, unknown>[] = [],
) {
  const keys = ["1", "2"];
  await withTenantRls(db, tenantId, async (tx) => {
    await tx.historicalRecord.createMany({ data: [...keys.map((source_key) => ({
      tenant_id: tenantId, import_batch_id: batchId, source_system: "ensaio", source_table: "veiculos_apresentar", source_key,
      record_class: "historical", period_state: "historical", payload: {}, payload_schema_version: "veiculos_apresentar@1",
    })), ...archive as never[]] });
    await saveLegacyReconciliationTx(tx, tenantId, null, reconcileLegacySnapshot(snapshot ?? {
      batchId, money: [], fiscal: [], media: [], parity: [],
      tables: [{ sourceTable: "veiculos_apresentar", sourceKeys: keys, preservedKeys: keys, heldKeys: [], structureOnlyKeys: [] }],
    }));
  });
  const scope = { tenantId, batchId, identity };
  const transitions = createPrismaCutoverTransitions(db, {
    readApproval: async () => ({ ...scope, actorId: people.platform, coverageApproved: true, openingApproved: false, t0 }),
    readPreviousWork: async () => ({ maximumLifetimeMs: 1, previousJobs: 0, previousDispatches: 0 }),
  });
  await transitions.prepare(scope);
  await wait(10);
  await transitions.freeze(scope);
}
