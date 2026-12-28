import type { Prisma } from "@prisma/client";

import type { CutoverIdentity } from "./cutover-origins.js";
import type {
  CutoverPhase,
  CutoverRehearsalMeasurement,
  CutoverStateObservation,
  CutoverStatePort,
} from "./cutover-state.port.js";

type CutoverStateRow = CutoverIdentity & {
  readonly phase: CutoverPhase;
  readonly t0: string | null;
  readonly rehearsal_measurement: CutoverRehearsalMeasurement | null;
};

export const prismaCutoverStateRepository: CutoverStatePort<Pick<Prisma.TransactionClient, "$queryRaw">> = {
  async readUnderLock(tx, tenantId): Promise<CutoverStateObservation | undefined> {
    const [row] = await tx.$queryRaw<CutoverStateRow[]>`
      SELECT batch_ref, snapshot_sha256, manifest_sha256, approved_head, contract_version,
             transformer_version, phase, t0, rehearsal_measurement
      FROM public.legacy_cutover_states
      WHERE tenant_id = ${tenantId}::uuid AND is_current
      FOR UPDATE
    `;
    if (!row) return undefined;

    const identity: CutoverIdentity = {
      batch_ref: row.batch_ref,
      snapshot_sha256: row.snapshot_sha256,
      manifest_sha256: row.manifest_sha256,
      approved_head: row.approved_head,
      contract_version: row.contract_version,
      transformer_version: row.transformer_version,
    };
    // FOR UPDATE protege a leitura da evidência. A trava dos escritores depende da próxima fatia.
    return {
      phase: { identity, content: row.phase },
      t0: row.t0 === null ? undefined : { identity, content: row.t0 },
      rehearsal: row.rehearsal_measurement === null ? undefined : { identity, content: row.rehearsal_measurement },
    };
  },
};
