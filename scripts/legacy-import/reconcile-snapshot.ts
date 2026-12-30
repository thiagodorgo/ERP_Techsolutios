import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { createPrismaClient } from "../../src/database/pg-connection.js";
import { OperationalEvidenceError } from "../../src/modules/legacy-import/operational-evidence.js";
import { createLegacyReconciliationService } from "../../src/modules/legacy-import/reconciliation.controller.js";
import type { LegacyReconciliationService } from "../../src/modules/legacy-import/reconciliation.service.js";
import type { LegacyReconciliationSnapshot } from "../../src/modules/legacy-import/reconciliation.types.js";
import { readRollbackActor } from "../../src/modules/legacy-import/rollback-authority-prisma.js";
import { readStrict } from "./cutover-transition.js";
import { isTenantId } from "./load-fingerprint.js";
import { readLocalDatabase, readOnlyTenant, resolveReceiptDestination, writeReceipt } from "./operational-evidence.js";

export type ReconcileRequest = {
  readonly tenantId: string;
  /** Quem pede. O papel é lido do banco no ato, nunca do pedido. */
  readonly actorUserId: string;
  /** O retrato que `financial-evidence.ts compose` devolveu. */
  readonly snapshot: LegacyReconciliationSnapshot;
};

const refuse = (reason: string): never => { throw new OperationalEvidenceError(reason); };

/** Concilia pela mesma gravação da carga: linha nova, nunca por cima; o mesmo selo repetido não duplica. */
export async function reconcileComposedSnapshot(
  service: Pick<LegacyReconciliationService, "measure" | "record">, { tenantId, actorUserId, snapshot }: ReconcileRequest, { record }: { readonly record: boolean },
) {
  try {
    const measured = record ? await service.record(tenantId, actorUserId, snapshot) : await service.measure(tenantId, snapshot);
    return { recorded: record, ...measured };
  } catch (error) {
    if (error instanceof Error && error.message === "reconciliation_integrity_mismatch") return refuse("evidence_other_report_recorded");
    throw error;
  }
}

function readRequest(value: unknown): ReconcileRequest {
  const fields = value as Partial<ReconcileRequest> | null;
  if (!fields || typeof fields !== "object" || Object.keys(fields).length !== 3 || !isTenantId(fields.tenantId) || !isTenantId(fields.actorUserId) ||
      !fields.snapshot || typeof fields.snapshot !== "object" || !isTenantId(fields.snapshot.batchId)) return refuse("evidence_request_invalid");
  return fields as ReconcileRequest;
}

/** Sem `--record`, só lê. Em qualquer modo, só banco desta máquina e nunca produção. */
export async function main(args: readonly string[], env: NodeJS.ProcessEnv = process.env) {
  const record = args[0] === "--record";
  const [path, output, ...rest] = record ? args.slice(1) : args;
  if (!path || path.startsWith("-") || rest.length || record !== !!output || output?.startsWith("-")) refuse("reconcile_usage");
  if (env.NODE_ENV === "production") refuse("evidence_production_forbidden");
  const url = readLocalDatabase(env.DATABASE_URL, "source");
  const request = readRequest(await readStrict(path!));
  const destination = record ? await resolveReceiptDestination(output!) : undefined;
  const actor = await readOnlyTenant(url, request.tenantId, (tx) => readRollbackActor(tx, request.tenantId, request.actorUserId, new Date()));
  if (!actor.platformOperator) refuse("evidence_actor_refused");
  const client = createPrismaClient(url.href);
  try {
    const { recorded, report, snapshot } = await reconcileComposedSnapshot(createLegacyReconciliationService(client), request, { record });
    if (destination) await writeReceipt(destination, { snapshot, report });
    // A tela mostra só quantidades; chave e valor ficam no arquivo privado.
    const blockers: Record<string, number> = {};
    for (const { code } of report.blockers) blockers[code] = (blockers[code] ?? 0) + 1;
    return { recorded, status: report.status, version: report.version, addresses: snapshot.geography?.length ?? 0, blockers };
  } finally {
    await client.$disconnect();
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const result = await main(process.argv.slice(2));
    console.log(JSON.stringify(result, null, 2));
    process.exitCode = result.status === "ready" ? 0 : 1;
  } catch (error) {
    const reason = error instanceof Error && /^(evidence|json|legacy|reconcile)_[a-z0-9_]+$/.test(error.message) ? error.message : "reconcile_failed";
    console.error(reason === "reconcile_usage" ? "Uso: reconcile-snapshot.ts <pedido.json> | --record <pedido.json> <saida-nova.json>" : reason);
    process.exitCode = 2;
  }
}
