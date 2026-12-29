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

function admissionStore(tx: Prisma.TransactionClient, load?: ApprovedCutoverLoad): CutoverAdmissionStore {
  return {
    async readMode(tenantId, lock) {
      const state = await readCutoverPolicy(tx, tenantId, lock);
      if (!state) return undefined;
      if (load && (!state.t0 || load.tenantId !== tenantId || load.batchId !== state.import_batch_id ||
          !isCutoverIdentity(load.identity) || !matchesCutoverIdentity(state, load.identity))) {
        return "inconsistent";
      }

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

export function readPrismaCutoverDrain(tx: Prisma.TransactionClient, tenantId: string) {
  return readCutoverDrain(admissionStore(tx), tenantId);
}

export async function assertCutoverLoad(
  tx: Prisma.TransactionClient, tenantId: string, batchId: string | undefined, load?: ApprovedCutoverLoad,
) {
  const store = admissionStore(tx, load);
  if (!load || !batchId || batchId !== load.batchId) {
    await store.readMode(tenantId, "exclusive");
    throw new CutoverInProgress();
  }
  if (!(await readCutoverDrain(store, tenantId)).ready) throw new CutoverInProgress();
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
