import type { Prisma } from "@prisma/client";
import { setIdentityRlsContext } from "../../database/rls.js";
import { createPersistentAuthorizationResolver } from "../core-saas/middleware/persistent-rbac-context.middleware.js";
import { isPlatformRole } from "../core-saas/permissions/catalog.js";
import { PrismaGroupManagerMarksReader } from "../group-panel/group-panel.prisma.js";
import { GroupPanelAccessError, resolveActiveGroup } from "../group-panel/group-scope.js";
import { todayBusinessDate } from "../subscription-billing/economic-groups/membership.rules.js";
import { rollbackApprovalsStand, rollbackStampAllowed, type ReadRollbackActor, type RollbackActor } from "./rollback-authority.js";
import { readConfirmedImpoundDispatches } from "./rollback-dispatch-prisma.js";
import { hasLiveDispatchLease, readAfterOpenFacts } from "./rollback-facts-prisma.js";
import type {
  AfterOpenRollbackSources, BeforeOpenReopeningAuthority, ResolveAfterOpenRollbackSources, RevalidateRollbackApprovals,
  RollbackIntakeAuthority,
} from "./rollback-prisma.repository.js";
import { readRollbackEvents } from "./rollback-prisma.repository.js";
import { planAfterOpenCapture, type RollbackCapture, type RollbackScope } from "./rollback.service.js";

/**
 * Provas que nascem fora do ERP. Cada porta ausente recusa o passo que depende
 * dela: a volta fica parada e congelada, nunca segue sem prova.
 */
export type LegacyRollbackEvidence = {
  /** O responsável técnico confirmou a reabertura do sistema antigo. */
  readonly verifyTechnicalConfirmation?: BeforeOpenReopeningAuthority["verifyTechnicalConfirmation"];
  /** O fato foi relançado no sistema antigo, com esta referência de destino. */
  readonly verifyLegacyReentry?: (
    tx: Prisma.TransactionClient, scope: RollbackScope, factRef: string, destinationRef: string,
  ) => Promise<boolean>;
  /** Conferência dos dois lados, feita depois do último destino confirmado. */
  readonly readReconciliation?: (
    tx: Prisma.TransactionClient, scope: RollbackScope, capture: RollbackCapture,
  ) => ReturnType<AfterOpenRollbackSources["readReconciliation"]>;
};

export type LegacyRollbackSourcesOptions = {
  readonly evidence?: LegacyRollbackEvidence;
  /** Duração máxima de um trabalho admitido com o ERP aberto. Sem esse limite, o dreno não se prova. */
  readonly maxWorkSeconds?: number;
  readonly now?: () => Date;
  readonly readActor?: (tx: Prisma.TransactionClient, tenantId: string, userId: string, now: Date) => Promise<RollbackActor>;
};

/** Lê papel, permissão, pessoa e marca de gestor como estão agora, na transação do ato. */
export async function readRollbackActor(
  tx: Prisma.TransactionClient, tenantId: string, userId: string, now: Date,
): Promise<RollbackActor> {
  const { roles, permissions } = await createPersistentAuthorizationResolver({ transaction: tx })({ tenantId, userId });
  // Usuário inativo, sem papel ou com senha provisória não assina nem sustenta carimbo.
  if (roles.length === 0) return { platformOperator: false, finance: false, groupManager: false, identityId: null };
  // Com a transação informada, o leitor de marcas não usa o cliente do construtor.
  const managerMarks = await new PrismaGroupManagerMarksReader(tx as never).listMarksForActor({ tenantId, userId }, tx);
  const identityId = await setIdentityRlsContext(tx, { tenantId, userId });
  const members = await tx.economicGroupMember.findMany({
    where: { tenant_id: tenantId }, select: { group_id: true, valid_from: true, valid_to: true },
  });
  const day = (value: Date) => value.toISOString().slice(0, 10);
  let groupManager = false;
  try {
    const groupId = resolveActiveGroup({
      activeTenantId: tenantId, managerMarks, today: todayBusinessDate(now),
      activeGroupRows: members.map((row) => ({
        tenantId, groupId: row.group_id, validFrom: day(row.valid_from), validTo: row.valid_to && day(row.valid_to),
      })),
    });
    groupManager = await tx.economicGroup.count({ where: { id: groupId, deleted_at: null } }) === 1;
  } catch (error) {
    if (!(error instanceof GroupPanelAccessError)) throw error;
  }
  return {
    platformOperator: roles.some(isPlatformRole) && permissions.includes("platform:legacy-import:run"),
    finance: roles.includes("finance"),
    groupManager,
    identityId,
  };
}

const OPAQUE_REF = /^[a-zA-Z0-9_-]{1,80}$/;

/** Fontes reais da volta: tudo o que o próprio ERP consegue provar, mais as provas externas injetadas. */
export function createPrismaLegacyRollbackSources({
  evidence = {}, maxWorkSeconds, now = () => new Date(), readActor = readRollbackActor,
}: LegacyRollbackSourcesOptions = {}) {
  /** `currentUserId` é sempre o último contexto de pessoa deixado na transação. */
  async function withActors<T>(
    tx: Prisma.TransactionClient, tenantId: string, currentUserId: string | undefined, work: (read: ReadRollbackActor) => Promise<T>,
  ): Promise<T> {
    const at = now();
    const result = await work((userId) => readActor(tx, tenantId, userId, at));
    if (currentUserId) await setIdentityRlsContext(tx, { tenantId, userId: currentUserId });
    return result;
  }

  const revalidate: RevalidateRollbackApprovals = (tx, scope, rows) =>
    withActors(tx, scope.tenantId, undefined, (read) => rollbackApprovalsStand(rows, false, read));

  const reopening: BeforeOpenReopeningAuthority = {
    revalidateGroupManager: (tx, scope, actorUserId) => withActors(tx, scope.tenantId, actorUserId, async (read) => {
      // Quem autoriza reabrir o sistema antigo é gestor agora e não é quem assinou pela Plataforma.
      const rows = await readRollbackEvents(tx, scope);
      return rollbackStampAllowed("GROUP_APPROVED", actorUserId, rows, read);
    }),
    verifyTechnicalConfirmation: async (tx, scope, ref) =>
      await evidence.verifyTechnicalConfirmation?.(tx, scope, ref) === true,
  };

  const intake: RollbackIntakeAuthority = {
    readActor: (tx, tenantId, userId) => withActors(tx, tenantId, userId, (read) => read(userId)),
    revalidateStamp: (tx, scope, { eventType, actorUserId, events }) =>
      withActors(tx, scope.tenantId, actorUserId, (read) => rollbackStampAllowed(eventType, actorUserId, events, read)),
    async readPreOpenRehearsal(tx, scope) {
      const state = await tx.legacyCutoverState.findFirst({
        where: { tenant_id: scope.tenantId, import_batch_id: scope.importBatchId, is_current: true },
        select: { rehearsal_measurement: true },
      });
      const measured = state?.rehearsal_measurement;
      const ref = measured && typeof measured === "object" && !Array.isArray(measured) ? measured.execution_ref : undefined;
      return typeof ref === "string" && OPAQUE_REF.test(ref) ? ref : undefined;
    },
  };

  const afterOpen: ResolveAfterOpenRollbackSources = (tx, scope, actorUserId) => ({
    revalidateApprovals: (financeRequired) => withActors(tx, scope.tenantId, actorUserId, async (read) =>
      rollbackApprovalsStand(await readRollbackEvents(tx, scope), financeRequired, read)),
    async verifyDrain(frozenAt) {
      const at = now();
      return maxWorkSeconds !== undefined && maxWorkSeconds > 0 &&
        at.getTime() - frozenAt.getTime() >= maxWorkSeconds * 1000 &&
        !await hasLiveDispatchLease(tx, scope.tenantId, at);
    },
    readFacts: (t0) => readAfterOpenFacts(tx, scope.tenantId, t0),
    async verifyReentry({ factRef, decision }, destinationRef) {
      if (decision === "REENTER_OLD") {
        return await evidence.verifyLegacyReentry?.(tx, scope, factRef, destinationRef) === true;
      }
      // O destino é o próprio ERP: a referência é a do fato, que precisa continuar gravado com a mesma decisão.
      if (destinationRef !== factRef) return false;
      const state = await tx.legacyCutoverState.findFirst({
        where: { tenant_id: scope.tenantId, import_batch_id: scope.importBatchId, is_current: true }, select: { t0: true },
      });
      if (!state?.t0) return false;
      const { facts } = planAfterOpenCapture(scope, state.t0, [
        ...await readAfterOpenFacts(tx, scope.tenantId, state.t0),
        ...await readConfirmedImpoundDispatches(tx, scope.tenantId, state.t0),
      ]);
      return facts.some((fact) => fact.factRef === factRef && fact.decision === decision);
    },
    readReconciliation: async (capture) => evidence.readReconciliation?.(tx, scope, capture),
  });

  return { revalidate, reopening, afterOpen, intake };
}
