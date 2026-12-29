import type { BoundCutoverOrigin, CutoverIdentity, CutoverStage, CutoverOrigins } from "./cutover-origins.js";

export type CutoverPhase = "BEFORE_OPEN" | "AFTER_OPEN";

export type CutoverRehearsalMeasurement = NonNullable<CutoverOrigins["rehearsalTimings"]>["content"] & {
  readonly execution_ref: string;
};

export type CutoverStateObservation = {
  readonly phase?: BoundCutoverOrigin<CutoverPhase> & { readonly importBatchId?: string };
  readonly t0?: BoundCutoverOrigin<string>;
  readonly writeLock?: BoundCutoverOrigin<{ readonly held: boolean }>;
  readonly rehearsal?: BoundCutoverOrigin<CutoverRehearsalMeasurement>;
};

/**
 * M14-10 lê a organização sob a trava compartilhada com os escritores, no
 * executor do chamador. A trava deve permanecer válida até o fim dessa unidade.
 * A porta não abre nem finaliza transação própria. T0 vem da fonte congelada.
 * A ausência de trava compartilhada mantém writeLock ausente mesmo quando a evidência foi lida.
 */
export type CutoverStatePort<UnitOfWork> = {
  readUnderLock(unitOfWork: UnitOfWork, tenantId: string): Promise<CutoverStateObservation | undefined>;
  readCombinedReconciliation?(
    unitOfWork: UnitOfWork, tenantId: string, identity: CutoverIdentity, batchId: string,
  ): Promise<CutoverOrigins["combinedReconciliation"]>;
};

/** Escopo autorizado pelo chamador interno, resolvido no servidor. */
export type CutoverStateInput<UnitOfWork> = {
  readonly unitOfWork: UnitOfWork;
  readonly tenantId: string;
  readonly identity: CutoverIdentity;
  readonly expectedPhase: CutoverPhase;
};

export type CutoverDryRunInput<UnitOfWork> = CutoverStateInput<UnitOfWork> & {
  readonly stage: CutoverStage;
};

/** Lê as evidências privadas da etapa na unidade que já observou a trava de corte. */
export type CutoverDryRunOriginsPort<UnitOfWork> = {
  readOrigins(
    unitOfWork: UnitOfWork,
    tenantId: string,
    identity: CutoverIdentity,
    stage: CutoverStage,
  ): Promise<Omit<CutoverOrigins, "rehearsalTimings"> | undefined>;
};
