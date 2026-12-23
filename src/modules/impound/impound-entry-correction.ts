import type { ImpoundRepository } from "./impound.repository.js";
import { ImpoundError, OPEN_PROCESS_STATUSES, type CustodyEventDraft, type ImpoundProcess, type UpdateImpoundProcessInput } from "./impound.types.js";

// B-LEG-M01-03 (VOLTA conf-pr676-seg-7-559 · AT-01) — a correção da data de entrada é UMA unidade de trabalho:
// processo, evento de correção, estornos e diárias retroativas, eventos financeiros, head/hash da cadeia e âncoras
// têm um único commit. Em qualquer exceção, nada muda; um retry bem-sucedido aplica tudo uma vez.
//
// Esta é a PORTA. Cada adaptador a cumpre com o seu meio de atomicidade:
// - Prisma (`RlsPrismaImpoundRepository`): UMA transação com o contexto da organização; o repositório de custódia,
//   o ledger e a resolução de tarifa são instanciados sobre ESSA tx. Nenhum wrapper `RlsPrisma*` roda dentro dela
//   (cada um abriria outra transação, que escaparia do rollback ou esperaria pelo próprio lock).
// - Memória (`InMemoryImpoundRepository`): estado do PROCESSO (registro, eventos, âncoras, ledger) capturado antes e
//   reposto na exceção. A prova de transação real é a do PostgreSQL, não a do dublê.

export type EntryCorrectionReconcileInput = {
  readonly tenantId: string;
  readonly processId: string;
  readonly actorId?: string;
  readonly previousEnteredAt?: Date;
};

export type EntryCorrectionScope = {
  readonly impound: Pick<ImpoundRepository, "updateProcess" | "findProcessById"> & {
    // Lê o processo SOB a trava da unidade (FOR UPDATE no Prisma): a data anterior e o "nada mudou" saem dela.
    findProcessByIdForUpdate(tenantId: string, processId: string): Promise<ImpoundProcess | undefined>;
  };
  readonly reconcileDailyAccrual: (input: EntryCorrectionReconcileInput) => Promise<number>;
};

export interface EntryCorrectionUnitOfWork {
  runEntryCorrection<T>(tenantId: string, processId: string, work: (scope: EntryCorrectionScope) => Promise<T>): Promise<T>;
}

export type EntryCorrectionPatch = Omit<UpdateImpoundProcessInput, "tenantId" | "processId" | "updatedBy" | "event" | "billingEntryLock">;

// Situação e data anterior LIDAS SOB A TRAVA: o evento da trilha só diz "sem efeito na cobrança" quando é verdade.
export type EntryCorrectionFacts = { readonly recordOnly: boolean; readonly previousEnteredAt?: Date };

export type EntryCorrectionRequest = {
  readonly tenantId: string;
  readonly processId: string;
  readonly actorId: string;
  readonly patch: EntryCorrectionPatch;
  readonly changedFields: (process: ImpoundProcess) => readonly string[];
  readonly buildEvent: (fields: readonly string[], facts: EntryCorrectionFacts) => CustodyEventDraft;
};

// O coordenador. A decisão de "nada mudou" e a entrada ANTERIOR vêm da leitura sob a trava, nunca do retrato lido
// antes dela. O processo devolvido é relido DEPOIS dos eventos financeiros (head/hash vigentes).
export async function runEntryCorrection(repository: Partial<EntryCorrectionUnitOfWork>, request: EntryCorrectionRequest): Promise<ImpoundProcess> {
  if (typeof repository.runEntryCorrection !== "function") {
    // Fail-closed: sem a unidade de trabalho, a correção da entrada NÃO roda em passos soltos.
    throw new ImpoundError(501, "IMPOUND_NOT_ENABLED", "entry_correction_not_wired", "Entry date correction is not wired in this runtime.");
  }
  const { tenantId, processId, actorId } = request;
  return repository.runEntryCorrection(tenantId, processId, async (scope) => {
    const locked = await scope.impound.findProcessByIdForUpdate(tenantId, processId);
    if (!locked) {
      throw new ImpoundError(404, "IMPOUND_NOT_FOUND", "not_found", "Custody process was not found.");
    }
    if (locked.status === "IN_REMOVAL") {
      throw new ImpoundError(409, "IMPOUND_CONFLICT", "process_not_confirmed", "Only a confirmed custody process can be corrected.");
    }
    const fields = request.changedFields(locked);
    if (fields.length === 0) return locked;
    // B-CORRECAO-DEPOIS-DA-SAIDA — passagem encerrada: só o registro muda. Nada é cobrado nem devolvido, nem agora nem depois.
    const recordOnly = fields.includes("enteredAt") && !OPEN_PROCESS_STATUSES.has(locked.status); // RECORD_ONLY_AFTER_EXIT
    const locksBillingEntry = recordOnly && !locked.billingEntryLockedAt; // BILLING_ENTRY_LOCKS_ONCE
    const billingEntryLock = locksBillingEntry ? { lockedAt: new Date(), enteredAt: locked.enteredAt ?? null } : undefined;
    // Defesa: quem reabre a passagem solta a data presa. Se não soltou, a correção com a passagem ABERTA solta e acerta a
    // cobrança a partir da data presa, em vez de ser ignorada.
    const releasesBillingEntry = fields.includes("enteredAt") && !recordOnly && locked.billingEntryLockedAt !== undefined; // BILLING_ENTRY_RELEASED
    const updated = await scope.impound.updateProcess({
      tenantId,
      processId,
      ...request.patch,
      billingEntryLock: releasesBillingEntry ? null : billingEntryLock,
      updatedBy: actorId,
      event: request.buildEvent(fields, { recordOnly, previousEnteredAt: locked.enteredAt }),
    });
    if (!updated) {
      throw new ImpoundError(404, "IMPOUND_NOT_FOUND", "not_found", "Custody process was not found.");
    }
    if (!fields.includes("enteredAt")) return updated;
    if (recordOnly) return updated; // NO_LEDGER_AFTER_EXIT
    const previousEnteredAt = releasesBillingEntry ? locked.billingEnteredAt : locked.enteredAt;
    await scope.reconcileDailyAccrual({ tenantId, processId, actorId, previousEnteredAt });
    return (await scope.impound.findProcessById(tenantId, processId)) ?? updated;
  });
}
