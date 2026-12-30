import type { ChecklistRunSummary, ImpoundProcessChecklistLink } from "./impound.checklist-link.types.js";

// §allowlist: tenant_id NUNCA é exposto.
export function toChecklistLinkDto(link: ImpoundProcessChecklistLink) {
  return {
    id: link.id,
    processId: link.processId,
    checklistRunId: link.checklistRunId,
    linkSource: link.linkSource,
    createdBy: link.createdBy ?? null,
    createdAt: link.createdAt.toISOString(),
  };
}

export function toChecklistRunSummaryListDto(runs: readonly ChecklistRunSummary[]) {
  return {
    items: runs.map((run) => ({
      id: run.id,
      templateId: run.templateId,
      templateName: run.templateName ?? null,
      templateVersion: run.templateVersion,
      role: run.role ?? null,
      ...(run.collectionInstruments ? { collectionInstruments: run.collectionInstruments } : {}),
      // d15colsrv (F3) — a justificativa da exceção de coleta/entrega pela web viaja no dossiê por VERSÃO.
      // Sem o carimbo do servidor, a chave é `null` (vistoria feita no local ou vistoria legada sem exceção);
      // os três viajam juntos por CHECK/trigger no banco (ou os três, ou nenhum).
      collectionJustification: run.collectionJustifiedAt
        ? {
            reason: run.collectionJustification ?? "",
            justifiedByName: run.collectionJustifiedByName ?? null,
            justifiedAt: run.collectionJustifiedAt.toISOString(),
          }
        : null,
      status: run.status,
      relatedEntityType: run.relatedEntityType ?? null,
      relatedEntityId: run.relatedEntityId ?? null,
      startedAt: run.startedAt.toISOString(),
      completedAt: run.completedAt ? run.completedAt.toISOString() : null,
      // A UI marca "versão substituída" sem precisar adivinhar pelo status, e manda quem abre o dossiê
      // direto para a versão que vale hoje. `supersededByRunId` é o sucessor IMEDIATO; `currentRunId` é o
      // fim da cadeia — em v1→v2→v3 eles são DIFERENTES (v2 e v3), por isso os dois viajam (junta PR-03,
      // 2ª rodada). Ambos `null` quando esta é a própria versão vigente.
      reopenedFromRunId: run.reopenedFromRunId ?? null,
      supersededByRunId: run.supersededByRunId ?? null,
      currentRunId: run.currentRunId ?? null,
      // B-LEG-M02-15 15cb — a tela esconde o botão de reabrir na vistoria histórica SEM depender da
      // leitura do acervo: o servidor já sabe (mesma regra do 409, o mapa do importador) e materializa
      // o booleano — nunca ausente, para a tela não tratar `undefined` como "pode reabrir".
      historical: run.historical === true,
    })),
  };
}
