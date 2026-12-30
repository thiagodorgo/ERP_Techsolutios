// Ω-VID PR-04 (§Parte D) — vínculo dossiê↔checklist do guincho. Tabela NOVA "impound_process_checklist_links"
// (migration 20260855000000), FK dura tenant-first RESTRICT nos 2 lados (NÃO polimórfico — achado do
// crítico-adversarial, docs/juntas/J-OMEGA-VID.md §3). link_source distingue AUTO (sweep, PR-05, ainda não
// implementado) de MANUAL (este PR — POST /impound-processes/:id/link-checklist-run).
export const CHECKLIST_LINK_SOURCES = ["AUTO", "MANUAL"] as const;
export type ChecklistLinkSource = (typeof CHECKLIST_LINK_SOURCES)[number];

export type ImpoundProcessChecklistLink = {
  readonly id: string;
  readonly tenantId: string;
  readonly processId: string;
  readonly checklistRunId: string;
  readonly linkSource: ChecklistLinkSource;
  readonly createdBy?: string;
  readonly createdAt: Date;
};

export type CreateChecklistLinkInput = {
  readonly tenantId: string;
  readonly processId: string;
  readonly checklistRunId: string;
  readonly linkSource: ChecklistLinkSource;
  readonly createdBy?: string;
};

// Resumo ESTREITO do ChecklistRun (não depende do módulo checklists — evita acoplamento cruzado; só os campos
// necessários para a aba "Checklist do Guincho" do dossiê, PR-08/09 futuros).
export type ChecklistRunSummary = {
  readonly id: string;
  readonly tenantId: string;
  readonly templateId: string;
  // Ω-VID PR-08 (junta cognição-visual) — NOME do template (rótulo do formulário) para a linha da aba "Checklist
  // do Guincho" do dossiê ter identidade real, em vez de repetir "Checklist do guincho" em toda run. §allowlist: o
  // nome é rótulo público que o guincheiro já vê no app (não é PII/hash/tenant). Opcional (undefined se ausente).
  readonly templateName?: string;
  readonly templateVersion: number;
  readonly role?: string;
  // d15colsrv (F3) — evidência de classificação da vistoria LEGADA (role = NULL) e justificativa da exceção de
  // coleta/entrega pela web. Mesmo trato do `role`: opcionais na forma porque existem só nas leituras que
  // selecionam as colunas; ausentes ⇒ `undefined` (nunca "sem exceção" inventada). O dossiê materializa
  // `collection_justified_at` — sem carimbo, sem justificativa.
  readonly executionTemplateType?: string;
  readonly collectionInstruments?: { readonly odometerKm: number | null; readonly fuelLevel: import("../checklists/collection-instruments.js").CollectionFuelLevel | null };
  readonly collectionJustification?: string;
  readonly collectionJustifiedBy?: string;
  readonly collectionJustifiedByName?: string;
  readonly collectionJustifiedAt?: Date;
  readonly status: string;
  readonly relatedEntityType?: string;
  readonly relatedEntityId?: string;
  readonly startedAt: Date;
  readonly completedAt?: Date;
  // CHECKLIST P1 PR-03 (junta, MÉDIA) — o vínculo do dossiê aponta para a vistoria ORIGINAL. Quando ela é
  // reaberta, a versão que vale passa a ser OUTRA run, e o dossiê mostrava a substituída como se fosse a
  // atual — numa aba que é prova do estado do veículo.
  //
  // Junta PR-03, 2ª rodada (BAIXA do critico-adversarial): o comentário anterior prometia aqui "a verdade
  // sobre a versão vigente" com UM SALTO SÓ — e isso é falso a partir da segunda correção da mesma vistoria
  // (v1→v2→v3): o dossiê apontaria a v2, que já não vale. São TRÊS fatos distintos e cada nome entrega
  // exatamente o que diz:
  //   · `reopenedFromRunId` — de onde ESTA versão nasceu (um salto para trás);
  //   · `supersededByRunId` — quem substituiu ESTA versão (o sucessor IMEDIATO, um salto para frente);
  //   · `currentRunId` — o FIM da cadeia: a versão que vale hoje. Em v1→v2→v3, a v1 tem
  //     `supersededByRunId = v2` e `currentRunId = v3`. Ambos ficam `undefined` na própria vigente
  //     (ninguém a substituiu — não há para onde mandar quem abre o dossiê).
  // §allowlist: são ids de vistoria do próprio tenant.
  readonly reopenedFromRunId?: string;
  readonly supersededByRunId?: string;
  readonly currentRunId?: string;
  // B-LEG-M02-15 15cb — `historical`: true para vistoria VINDA DO SISTEMA ANTIGO, pela mesma regra que
  // já faz a reabertura responder 409 `legacy_historical_run_read_only` (o mapa do importador em
  // `legacy_inspection_maps` aponta para a run — checklist-prisma.repository.ts, `isLegacyHistoricalRun`).
  // A tela usa para esconder o botão de reabrir sem depender da leitura do acervo. Ausente (undefined)
  // nos caminhos que não consultam o mapa; o DTO da lista materializa `historical: boolean`.
  readonly historical?: boolean;
};

export class ImpoundChecklistLinkError extends Error {
  constructor(
    readonly statusCode: number,
    readonly code: string,
    readonly reason: string,
    message: string,
  ) {
    super(message);
    this.name = "ImpoundChecklistLinkError";
  }
}
