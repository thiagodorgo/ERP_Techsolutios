import { randomUUID } from "node:crypto";

import type { Prisma, PrismaClient } from "@prisma/client";
import { withTenantRls } from "../../database/rls.js";
import { admitCutoverWork, readCutoverDrain, type CutoverAdmissionEdge, type CutoverAdmissionStore } from "./cutover-admission.js";
import { isCutoverIdentity, matchesCutoverIdentity } from "./cutover-gates.js";
import type { CutoverIdentity } from "./cutover-origins.js";
import { CutoverInProgress } from "./cutover-work.js";
import { readCutoverPolicy } from "./cutover-write-gate.js";

export type ApprovedCutoverLoad = {
  readonly tenantId: string;
  readonly batchId: string;
  readonly identity: CutoverIdentity;
};

export type ReadApprovedCutoverLoad = (
  tx: Prisma.TransactionClient, tenantId: string, batchId: string,
) => Promise<ApprovedCutoverLoad | undefined>;

function admissionStore(tx: Prisma.TransactionClient): CutoverAdmissionStore {
  return {
    async readMode(tenantId, lock) {
      const state = await readCutoverPolicy(tx, tenantId, lock);
      if (!state) return undefined;
      const { operational_mode: mode, phase } = state;
      switch (mode) {
        case "PRE_FREEZE":
        case "PREPARING":
        case "FROZEN_FOR_LOAD":
          return phase === "BEFORE_OPEN" ? mode : "inconsistent";
        case "OPEN":
          return phase === "AFTER_OPEN" ? mode : "inconsistent";
        default:
          return mode;
      }
    },
    async insert(tenantId, id, edge) {
      await tx.$executeRaw`
        INSERT INTO public.legacy_cutover_admissions (tenant_id, id, edge)
        VALUES (${tenantId}::uuid, ${id}::uuid, ${edge})
      `;
    },
    async count(tenantId) {
      const [row] = await tx.$queryRaw<{ active: bigint }[]>`
        SELECT count(*) AS active FROM public.legacy_cutover_admissions
        WHERE tenant_id = ${tenantId}::uuid
      `;
      if (!row) throw new Error("cutover_admission_count_unavailable");
      return row.active;
    },
  };
}

export function readPrismaCutoverDrain(
  tx: Prisma.TransactionClient, tenantId: string, frozenMode?: Parameters<typeof readCutoverDrain>[2],
) {
  return readCutoverDrain(admissionStore(tx), tenantId, frozenMode);
}

export async function assertCutoverLoad(
  tx: Prisma.TransactionClient, tenantId: string, batchId: string | undefined, readApproval?: ReadApprovedCutoverLoad,
) {
  const state = await readCutoverPolicy(tx, tenantId, "shared");
  if (!readApproval || !batchId || !state || state.import_batch_id !== batchId ||
      state.phase !== "BEFORE_OPEN" || state.operational_mode !== "FROZEN_FOR_LOAD" || !state.t0) {
    throw new CutoverInProgress();
  }
  const load = await readApproval(tx, tenantId, batchId);
  if (!load || load.tenantId !== tenantId || load.batchId !== batchId ||
      !isCutoverIdentity(load.identity) || !matchesCutoverIdentity(state, load.identity) ||
      await admissionStore(tx).count(tenantId) !== 0n) {
    throw new CutoverInProgress();
  }
}

/** Lê o lote aprovado corrente da organização na mesma unidade da trava compartilhada da
 * virada. É a fonte que `assertCutoverLoad` exige para admitir a carga na janela congelada:
 * relê a linha corrente de `legacy_cutover_states` já observada, sem abrir transação própria. */
export function readApprovedCutoverLoad(
  tx: Prisma.TransactionClient, tenantId: string, batchId: string,
): Promise<ApprovedCutoverLoad | undefined> {
  return readCutoverPolicy(tx, tenantId, "shared").then((state) => {
    if (!state || state.import_batch_id !== batchId) return undefined;
    return {
      tenantId,
      batchId: state.import_batch_id,
      identity: {
        batch_ref: state.batch_ref,
        snapshot_sha256: state.snapshot_sha256,
        manifest_sha256: state.manifest_sha256,
        approved_head: state.approved_head,
        contract_version: state.contract_version,
        transformer_version: state.transformer_version,
      },
    };
  });
}

async function complete(tx: Prisma.TransactionClient, tenantId: string, id: string) {
  await tx.$executeRaw`
    DELETE FROM public.legacy_cutover_admissions
    WHERE tenant_id = ${tenantId}::uuid AND id = ${id}::uuid
  `;
}

export function createPrismaCutoverAdmission(client: PrismaClient) {
  return {
    async begin(tenantId: string, edge: CutoverAdmissionEdge) {
      const id = randomUUID();
      return withTenantRls(client, tenantId, (tx) =>
        admitCutoverWork(admissionStore(tx), tenantId, id, edge),
      { isolationLevel: "ReadCommitted" });
    },
    /** Chamar só após o trabalho terminar com resultado conhecido. */
    async complete(tenantId: string, id: string) {
      await withTenantRls(client, tenantId, (tx) => complete(tx, tenantId, id));
    },
  };
}
