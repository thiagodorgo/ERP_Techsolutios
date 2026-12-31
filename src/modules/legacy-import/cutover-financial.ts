import { randomUUID } from "node:crypto";
import type { Prisma, PrismaClient } from "@prisma/client";

import { createPrismaCutoverTransitions, type CutoverTransitionEvidence } from "./cutover-state-prisma.repository.js";
import type { CutoverIdentity } from "./cutover-origins.js";
import type { FinancialReadinessPort } from "./cutover.service.js";
import { evaluateFinancialCutover } from "./financial-cutover-gate.js";
import { financialCutoverEvidenceSchema } from "./financial-cutover.types.js";

/** Devolve a evidência privada do corte, nunca um parecer pronto. */
export type ReadFinancialEvidence = (
  tx: Prisma.TransactionClient, tenantId: string, identity: CutoverIdentity,
) => Promise<unknown>;

const blocked = { overall: "blocked", blockers: ["EVIDENCE_NOT_BOUND"] } as const;

/**
 * Liga o portão financeiro à abertura. O parecer é calculado aqui, na hora do ato, e só vale para o pacote e o
 * lote correntes, com a conciliação citada gravada no banco. Evidência ausente, de ensaio ou de outro pacote bloqueia.
 */
export function createFinancialReadiness(
  readEvidence: ReadFinancialEvidence, now: () => Date = () => new Date(),
): FinancialReadinessPort<Prisma.TransactionClient> {
  return async ({ tenantId, identity, unitOfWork: tx }) => {
    const evidence = financialCutoverEvidenceSchema.safeParse(await readEvidence(tx, tenantId, identity)).data;
    if (!evidence || evidence.mode !== "final" ||
        evidence.approvedHead !== identity.approved_head ||
        evidence.sourceSnapshotSha256 !== identity.snapshot_sha256 ||
        evidence.manifestSha256 !== identity.manifest_sha256 ||
        !evidence.transformerVersions.includes(identity.transformer_version)) return blocked;

    const { batchId, integritySha256 } = evidence.reconciliationWitness;
    const state = await tx.legacyCutoverState.findFirst({
      where: { tenant_id: tenantId, is_current: true }, select: { import_batch_id: true },
    });
    if (state?.import_batch_id !== batchId) return blocked;
    const stored = await tx.legacyReconciliationResult.findFirst({
      where: { tenant_id: tenantId, import_batch_id: batchId, integrity_sha256: integritySha256 }, select: { id: true },
    });
    if (!stored) return blocked;
    return evaluateFinancialCutover(evidence, { publicRunId: randomUUID(), utcAt: now().toISOString() });
  };
}

/** Única composição da virada: a abertura sempre passa pelo portão financeiro real. */
export function composePrismaCutoverTransitions(
  client: PrismaClient,
  { readFinancialEvidence, ...evidence }: Omit<CutoverTransitionEvidence, "readFinancial"> & {
    readonly readFinancialEvidence: ReadFinancialEvidence;
  },
) {
  return createPrismaCutoverTransitions(client, { ...evidence, readFinancial: createFinancialReadiness(readFinancialEvidence) });
}
