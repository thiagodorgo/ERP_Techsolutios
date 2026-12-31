import type { Prisma, PrismaClient } from "@prisma/client";
import { withTenantRls } from "../../database/rls.js";
import { freezeBlocker, type CutoverPreparation } from "./cutover-admission.js";
import { readPrismaCutoverDrain } from "./cutover-admission-prisma.js";
import { isCutoverIdentity, matchesCutoverIdentity } from "./cutover-gates.js";
import { readCutoverPolicy } from "./cutover-write-gate.js";

import { financialReady, runCutoverDryRun, type FinancialReadinessPort } from "./cutover.service.js";
import type { CutoverIdentity } from "./cutover-origins.js";
import type {
  CutoverDryRunInput,
  CutoverDryRunOriginsPort,
  CutoverPhase,
  CutoverRehearsalMeasurement,
  CutoverStateObservation,
  CutoverStatePort,
} from "./cutover-state.port.js";

type CutoverStateRow = CutoverIdentity & {
  readonly import_batch_id: string;
  readonly phase: CutoverPhase;
  readonly t0: string | null;
  readonly rehearsal_measurement: CutoverRehearsalMeasurement | null;
};

type CutoverExecutor = Pick<Prisma.TransactionClient, "$queryRaw"> & Partial<Pick<Prisma.TransactionClient, "legacyImportBatch">>;

export const prismaCutoverStateRepository: CutoverStatePort<CutoverExecutor> = {
  async readCombinedReconciliation(tx, tenantId, identity, batchId) {
    if (!tx.legacyImportBatch) return;
    const [{ readReconciliationBatchTx }, { readCombinedCutoverReconciliation }] = await Promise.all([
      import("./reconciliation-prisma.repository.js"), import("./reconciliation.service.js"),
    ]);
    const batch = await readReconciliationBatchTx({ legacyImportBatch: tx.legacyImportBatch }, tenantId, batchId);
    return readCombinedCutoverReconciliation(batch, identity, batchId);
  },

  async readUnderLock(tx, tenantId): Promise<CutoverStateObservation | undefined> {
    const [row] = await tx.$queryRaw<CutoverStateRow[]>`
      SELECT import_batch_id, batch_ref, snapshot_sha256, manifest_sha256, approved_head, contract_version,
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
    // FOR UPDATE protege só esta linha. Quem atesta a trava dos escritores é runPrismaCutoverDryRun.
    return {
      phase: { identity, content: row.phase, ...(row.import_batch_id && { importBatchId: row.import_batch_id }) },
      t0: row.t0 === null ? undefined : { identity, content: row.t0 },
      rehearsal: row.rehearsal_measurement === null ? undefined : { identity, content: row.rehearsal_measurement },
    };
  },
};

/** Fontes que o comando recebe prontas. A que faltar conta como bloqueio no relatório. */
export type PrismaCutoverDryRunPorts = {
  readonly origins?: CutoverDryRunOriginsPort<Prisma.TransactionClient>;
  readonly readFinancial?: FinancialReadinessPort<Prisma.TransactionClient>;
  /** Confirma, na fonte do servidor, que todos os escritores do pacote respeitam a trava. */
  readWriterCoverage?(tx: Prisma.TransactionClient, tenantId: string, identity: CutoverIdentity): Promise<boolean>;
  /** Tempos do ensaio de aceite, pelo recibo selado. Só valem quando o estado ainda não guarda a medição. */
  readonly rehearsal?: CutoverStateObservation["rehearsal"];
};

/** A trava só é atestada com cobertura aprovada, organização congelada para a carga e dreno em zero. */
async function writeLockHeld(
  tx: Prisma.TransactionClient, tenantId: string, identity: CutoverIdentity, ports: PrismaCutoverDryRunPorts,
): Promise<boolean> {
  if (!ports.readWriterCoverage) return false;
  const policy = await readCutoverPolicy(tx, tenantId, "exclusive");
  return policy !== null && matchesCutoverIdentity(policy, identity) &&
    (await readPrismaCutoverDrain(tx, tenantId)).ready &&
    await ports.readWriterCoverage(tx, tenantId, identity) === true;
}

/** Ensaio operacional. O comando fornece a transação já vinculada à organização. */
export function runPrismaCutoverDryRun(
  input: CutoverDryRunInput<Prisma.TransactionClient>, ports: PrismaCutoverDryRunPorts = {},
) {
  const source: CutoverStatePort<Prisma.TransactionClient> = {
    ...prismaCutoverStateRepository,
    async readUnderLock(tx, tenantId) {
      const held = await writeLockHeld(tx, tenantId, input.identity, ports);
      const observed = await prismaCutoverStateRepository.readUnderLock(tx, tenantId);
      return observed && {
        ...observed,
        rehearsal: observed.rehearsal ?? ports.rehearsal,
        ...(held && { writeLock: { identity: input.identity, content: { held } } }),
      };
    },
  };
  return runCutoverDryRun(source, input, ports.origins, ports.readFinancial);
}

type Transition = "prepare" | "freeze" | "open";
type Scope = { readonly tenantId: string; readonly batchId: string; readonly identity: CutoverIdentity };
type Approval = Scope & {
  readonly actorId: string;
  readonly coverageApproved: boolean;
  readonly openingApproved: boolean;
  readonly t0?: string;
};

export type CutoverTransitionEvidence = {
  /** Revalida as alçadas, cobertura e portões da ação na fonte do servidor. */
  readApproval(tx: Prisma.TransactionClient, scope: Scope, action: Transition): Promise<Approval | undefined>;
  readPreviousWork(tx: Prisma.TransactionClient, tenantId: string, preparedAt: Date):
    Promise<Pick<CutoverPreparation, "maximumLifetimeMs" | "previousJobs" | "previousDispatches">>;
  /** Parecer do portão financeiro, lido no ato da abertura. Sem ele a abertura não acontece. */
  readonly readFinancial?: FinancialReadinessPort<Prisma.TransactionClient>;
  /** Medição do ensaio de aceite, gravada no congelamento. A volta antes da abertura só fica pronta com ela. */
  readonly rehearsal?: CutoverRehearsalMeasurement;
};

const modes = {
  prepare: "PREPARING", freeze: "FROZEN_FOR_LOAD", open: "OPEN",
} as const;

/** Unidade interna de transição. A autorização e a posse anterior são fontes obrigatórias. */
export function createPrismaCutoverTransitions(client: PrismaClient, evidence: CutoverTransitionEvidence) {
  async function transition(scope: Scope, action: Transition) {
    const { tenantId, batchId, identity } = scope;
    return withTenantRls(client, tenantId, async (tx) => {
      const current = await readCutoverPolicy(tx, tenantId, "exclusive");
      if (!isCutoverIdentity(identity) || current && (
        current.import_batch_id !== batchId || !matchesCutoverIdentity(current, identity)
      )) throw new Error("cutover_identity_mismatch");

      const batch = await tx.legacyImportBatch.findFirst({
        where: { id: batchId, tenant_id: tenantId },
        select: { id: true, dry_run: true, transformer_version: true },
      });
      if (!batch || batch.dry_run || batch.transformer_version !== identity.transformer_version) {
        throw new Error("cutover_batch_mismatch");
      }
      const approval = await evidence.readApproval(tx, scope, action);
      if (!approval?.actorId || approval.tenantId !== tenantId || approval.batchId !== batchId ||
          !matchesCutoverIdentity(approval.identity, identity) || approval.coverageApproved !== true) {
        throw new Error("cutover_approval_missing");
      }
      const mode = modes[action];
      const version = (current?.policy_version ?? 0) + 1;
      if (!current) {
        if (action !== "prepare") throw new Error("cutover_not_preparing");
        await tx.legacyCutoverState.create({
          data: {
            tenant_id: tenantId, import_batch_id: batchId, is_current: true, phase: "BEFORE_OPEN",
            batch_ref: identity.batch_ref, snapshot_sha256: identity.snapshot_sha256,
            manifest_sha256: identity.manifest_sha256, approved_head: identity.approved_head,
            contract_version: identity.contract_version, transformer_version: identity.transformer_version,
            operational_mode: mode, policy_version: version, t0: null,
          },
        });
      } else {
        if (current.phase !== "BEFORE_OPEN" || !Number.isSafeInteger(current.policy_version) ||
            current.policy_version < 0) throw new Error("cutover_invalid_state");
        if (action === "prepare" && (current.operational_mode !== "PRE_FREEZE" || current.t0 !== null)) {
          throw new Error("cutover_already_started");
        }
        const t0 = action === "prepare" ? null : approval.t0;
        if (action !== "prepare" && (!t0 || !Number.isFinite(Date.parse(t0)) || new Date(t0).toISOString() !== t0)) {
          throw new Error("cutover_t0_invalid");
        }
        if (action === "freeze") {
          if (current.operational_mode !== "PREPARING" || !current.prepared_at || current.t0 !== null) {
            throw new Error("cutover_not_preparing");
          }
          const previous = await evidence.readPreviousWork(tx, tenantId, current.prepared_at);
          const blocker = freezeBlocker({
            ...previous, mode: current.operational_mode, preparedAtMs: current.prepared_at.getTime(),
            nowMs: current.observed_at.getTime(),
          });
          if (blocker) throw new Error(blocker);
        } else if (action === "open") {
          if (approval.openingApproved !== true || current.t0 !== t0 ||
              current.operational_mode !== "FROZEN_FOR_LOAD") throw new Error("cutover_opening_blocked");
          if (!(await readPrismaCutoverDrain(tx, tenantId)).ready) throw new Error("cutover_drain_pending");
          if (!(await financialReady(evidence.readFinancial, { tenantId, identity, unitOfWork: tx }))) {
            throw new Error("cutover_financial_blocked");
          }
        }
        const result = await tx.legacyCutoverState.updateMany({
          where: { tenant_id: tenantId, import_batch_id: batchId, is_current: true,
            policy_version: current.policy_version, operational_mode: current.operational_mode },
          data: { operational_mode: mode, policy_version: version, t0,
            ...(action === "prepare" ? { prepared_at: current.observed_at } : {}),
            ...(action === "freeze" && evidence.rehearsal ? { rehearsal_measurement: { ...evidence.rehearsal, phase_durations_ms: [...evidence.rehearsal.phase_durations_ms] } } : {}),
            phase: action === "open" ? "AFTER_OPEN" : "BEFORE_OPEN" },
        });
        if (result.count !== 1) throw new Error("cutover_version_mismatch");
      }
      await tx.auditLog.create({
        data: {
          tenant_id: tenantId, actor_user_id: approval.actorId, entity: "legacy_cutover_state",
          entity_id: batchId, action: "legacy_cutover." + action,
          metadata: { from: current?.operational_mode ?? null, to: mode, version },
        },
      });
      return { mode, version };
    }, { isolationLevel: "ReadCommitted" });
  }
  return {
    prepare: (scope: Scope) => transition(scope, "prepare"),
    freeze: (scope: Scope) => transition(scope, "freeze"),
    open: (scope: Scope) => transition(scope, "open"),
  };
}
