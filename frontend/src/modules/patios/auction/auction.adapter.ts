import { formatMoney } from "../charges/charges.adapter";
import type { ImpoundStatus, ProcessListItem } from "../processes/processes.types";
import { YARD_TRANSFER_IN_TRANSIT_MESSAGE } from "../processes/yard-transfer.messages";
import type {
  AuctionAttemptDto,
  AuctionClassification,
  AuctionEdictDto,
  AuctionEdictStatus,
  AuctionEventChange,
  AuctionEventDetail,
  AuctionEventListItem,
  AuctionEventStatus,
  AuctionEventSummary,
  AuctionFunnelProcessRow,
  AuctionReleasedRow,
  AuctionFunnelSummary,
  AuctionLotRow,
  AuctionOutcome,
  AuctionPickup,
  AuctionPickupAuthorization,
  AuctionPickupModality,
  AuctionStage,
  AuctionView,
  EligibleVehicle,
  ScrapGatePrecondition,
} from "./auction.types";

export { formatMoney };

type ChipTone = "default" | "success" | "warning" | "danger" | "info" | "pending" | "audit";

// Piso federal do edital do leilão (Lei 14.133/2021 — >=15 dias úteis). ESPELHO de AUCTION_EDICT_MIN_BUSINESS_DAYS
// (src/modules/auction/auction.repository.ts) — usado só como HINT do gate de sucata; o backend re-verifica.
export const AUCTION_EDICT_MIN_BUSINESS_DAYS = 15;

// Rótulos PT-BR de FALLBACK (o backend já devolve *Label; a UI reusa e só cai aqui se ausente). White-label.
const OUTCOME_LABELS: Record<AuctionOutcome, string> = {
  DESERTED: "Leilão deserto",
  SOLD: "Arrematado",
  NO_PAYMENT: "Arrematante inadimplente",
};

const CLASSIFICATION_LABELS: Record<AuctionClassification, string> = {
  CONSERVED: "Conservado",
  SCRAP: "Sucata",
  UNRECOVERABLE: "Inservível",
};

const EDICT_STATUS_LABELS: Record<AuctionEdictStatus, string> = {
  DESIGNATED: "Designado",
  LOTTED: "Lotado",
  CLOSED: "Encerrado",
};

export function getOutcomeLabel(outcome: AuctionOutcome | string | null | undefined): string {
  return OUTCOME_LABELS[(outcome ?? "DESERTED") as AuctionOutcome] ?? "Rodada";
}

export function getClassificationLabel(classification: AuctionClassification | string | null | undefined): string {
  if (!classification) return "—";
  return CLASSIFICATION_LABELS[classification as AuctionClassification] ?? "—";
}

export function getEdictStatusLabel(status: AuctionEdictStatus | string | null | undefined): string {
  return EDICT_STATUS_LABELS[(status ?? "DESIGNATED") as AuctionEdictStatus] ?? "Designado";
}

// §11 — tom semântico do resultado da rodada: arrematado=verde, deserto=âmbar, inadimplente=vermelho.
export function getOutcomeTone(outcome: AuctionOutcome): ChipTone {
  if (outcome === "SOLD") return "success";
  if (outcome === "NO_PAYMENT") return "danger";
  return "warning";
}

export function getEdictStatusTone(status: AuctionEdictStatus): ChipTone {
  if (status === "LOTTED") return "info";
  if (status === "CLOSED") return "default";
  return "warning";
}

// ── reason 409/403/404 → PT-BR (white-label) ────────────────────────────────────────────────────────────────
// O `reason` vem do corpo do erro do backend ({ error:{ code, reason } }). Cobre TODOS os reasons DISTINTOS das
// guardas de leilão (impound.transitions.ts: eligibility×6 / scrap×3 / unrecoverable / prep×2 / lot×2 / sale×6 /
// close / default / reclaim) + os AuctionError do serviço (auction_not_eligible / auction_edict_missing / valores
// inválidos). NUNCA vaza corpo cru nem cai no genérico para um reason conhecido.
export function auctionActionErrorMessage(reason: string | null | undefined, status?: number): string {
  switch (reason) {
    case "yard_transfer_in_transit":
      return YARD_TRANSFER_IN_TRANSIT_MESSAGE;
    // Elegibilidade ao leilão (ACTIVE_CUSTODY→AUCTION_ELIGIBLE) — 6 reasons DISTINTOS.
    case "auction_scope_not_public":
      return "Somente pátios sob convênio público conduzem o leilão administrativo (art. 328).";
    case "auction_deadline_not_reached":
      return "O prazo de elegibilidade ao leilão (a partir de 60 dias da entrada, art. 328) ainda não foi atingido.";
    case "auction_notification_trail_incomplete":
      return "A trilha de notificações legais precisa estar completa antes do leilão.";
    case "auction_owner_initial_missing":
      return "A notificação inicial ao proprietário precisa ter sido emitida (ou dispensada) antes do leilão.";
    case "owner_notice_missing": // LEIDIA:aviso
      return "Falta o aviso ao proprietário.";
    case "auction_chain_broken":
      return "A cadeia de integridade da custódia precisa verificar antes de prosseguir no leilão.";
    case "auction_release_in_progress":
      return "Há uma liberação em andamento; o veículo não pode tornar-se elegível a leilão.";
    // Reciclagem por 2 strikes edital-backed (sucata IRREVERSÍVEL) — 3 reasons DISTINTOS.
    case "scrap_strikes_insufficient":
      return "A reciclagem a sucata exige todas as rodadas do certame desertas (art. 328).";
    case "scrap_edict_missing_for_round":
      return "Cada rodada deserta precisa de um edital registrado antes da reciclagem a sucata.";
    case "scrap_edict_incomplete_for_round":
      return "Cada edital que embasa a sucata precisa estar completo (referência, publicação e prazo de 15 dias úteis).";
    // Reciclagem por inservibilidade (§§16-18).
    case "scrap_classification_required":
      return "A reciclagem direta exige a classificação do bem como sucata ou inservível (§§16-18).";
    case "recycling_release_in_progress":
      return "Há uma liberação em andamento; o veículo não pode ir para reciclagem direta.";
    case "recycling_blocked_by_renajud":
      return "Veículo com Renajud ativo não pode ir para reciclagem. Antes, encerre a restrição em Restrições legais, na ficha do veículo, ou peça a quem tem essa permissão.";
    case "direct_recycling_disabled":
      return "A reciclagem direta está desativada. O veículo continua no pátio.";
    case "recycling_basis_required":
      return "Escolha a hipótese legal da reciclagem.";
    case "recycling_entry_required":
      return "Confira a data de entrada do veículo antes de reciclar.";
    case "recycling_owner_not_notified":
      return "Registre a notificação inicial ao proprietário ou a dispensa fundamentada.";
    case "recycling_term_not_reached":
      return "O prazo legal da hipótese escolhida ainda não foi atingido. Para irrecuperável, aguarde 60 dias desde a entrada do veículo no pátio; para a outra hipótese, mais de um ano.";
    case "recycling_authority_missing":
      return "Informe a referência do ato da autoridade responsável pelo leilão.";
    case "winner_reason_required":
      return "Informe o motivo da correção ou da confirmação do arrematante.";
    case "winner_reason_too_long":
      return "O motivo deve ter até 1.000 caracteres.";
    // Preparo do certame.
    case "prep_classification_not_conserved":
      return "A preparação do leilão exige um edital com classificação Conservado (art. 328).";
    case "prep_appraisal_missing":
      return "A preparação do leilão exige a avaliação registrada por perfil habilitado (art. 28).";
    // Lote do certame.
    case "lot_edict_incomplete":
      return "O loteamento exige um edital completo da rodada (referência, publicação e prazo de 15 dias úteis).";
    case "lot_min_bid_missing":
      return "O loteamento exige o lance mínimo registrado por perfil habilitado (art. 28).";
    // Arremate (LOTTED→AUCTIONED) — 6 reasons DISTINTOS.
    case "sale_winner_missing":
      return "Informe a referência do arrematante para registrar o arremate.";
    case "sale_round_not_lotted":
      return "Só a rodada atualmente lotada pode ser arrematada.";
    case "sale_round_not_conserved":
      return "A rodada arrematada precisa ser Conservado (lote de sucata/inservível nunca é vendido).";
    case "sale_round_edict_incomplete":
      return "O edital da rodada arrematada precisa estar completo (referência, publicação e prazo de 15 dias úteis).";
    case "sale_below_min_bid":
      return "O valor arrematado precisa ser ao menos o lance mínimo da rodada lotada (art. 328).";
    case "sale_note_missing":
      return "Informe a referência da nota do leilão (art. 34) para registrar o arremate.";
    case "effective_sale":
      return "Este veículo já foi arrematado: não dá para retirá-lo do leilão.";
    case "lot_already_withdrawn":
      return "Este veículo já foi retirado do leilão.";
    case "LOT_NOT_FOUND":
    case "LOT_NOT_IN_EVENT":
      return "Este veículo não está mais neste leilão.";
    case "AUC_PERMISSAO_INSUFICIENTE":
      return "O seu acesso não permite registrar este resultado.";
    case "RESULT_DIFFERS":
    case "auction_result_differs":
      return "Este resultado é diferente do que já está gravado nesta rodada. Nada foi alterado. Confira o valor, o arrematante, a nota e se a venda não foi marcada como não paga.";
    case "auction_date_not_accepted":
      return "O sistema ainda não registra a data do leilão. Retire a data e envie de novo. Nada foi alterado.";
    // Consumação / inadimplência / reclamado.
    case "close_payment_unconfirmed":
      return "A consumação exige a confirmação do pagamento e da nota (art. 34).";
    case "self_confirmation_forbidden":
      return "Você registrou este arremate. A confirmação do pagamento precisa ser feita por outra pessoa com acesso ao leilão, de qualquer pátio da organização.";
    case "self_pickup_forbidden":
      return "Você registrou este arremate. A retirada do veículo precisa ser registrada por outra pessoa com acesso ao leilão.";
    case "sale_author_unknown":
      return "Este arremate não tem registro de quem o fez, por isso o pagamento não pode ser confirmado. Confira a origem da venda: peça o acerto ao suporte.";
    // Retirada pelo arrematante (B-LEG-M06-05).
    case "pickup_authorization_conflict":
      return "A retirada já foi autorizada com outros dados. Para mudar, use a correção da autorização.";
    case "pickup_requires_auction_closed":
      return "A retirada só pode ser autorizada depois que a venda for consumada.";
    case "pickup_sale_missing":
      return "Não há arremate registrado para este veículo.";
    case "pickup_payment_unconfirmed":
      return "O pagamento do arremate ainda não foi confirmado.";
    case "pickup_winner_mismatch":
      return "A pessoa informada não é o arrematante registrado neste processo.";
    case "pickup_party_inactive":
      return "O cadastro desta pessoa está inativo. Reative o cadastro ou escolha outra pessoa.";
    case "pickup_authorization_missing":
      return "A retirada ainda não foi autorizada.";
    case "pickup_role_inconsistent":
      return "As pessoas da autorização não conferem com as do processo. Corrija a autorização antes de registrar a retirada.";
    case "pickup_judicial_order_active":
      return "Há uma ordem judicial ativa. A retirada só pode seguir depois do levantamento da ordem.";
    case "pickup_already_recorded":
    case "pickup_already_departed":
      return "A saída deste veículo já foi registrada. Nada foi alterado.";
    case "pickup_authorization_superseded":
      return "Esta autorização já foi corrigida por outra pessoa. Confira a versão atual.";
    case "pickup_revoke_grant_required":
      return "Você não tem permissão para corrigir a autorização da retirada.";
    case "self_revocation_forbidden":
      return "Você fez esta autorização. A correção precisa ser feita por outra pessoa autorizada.";
    case "same_person_reason_required":
      return "Você registrou este arremate. Escreva o motivo de agir sozinho.";
    case "replacement_reason_required":
      return "Informe o motivo da correção.";
    case "replacement_reason_too_long":
      return "O motivo da correção aceita no máximo 500 caracteres.";
    case "winner_party_required":
    case "winner_party_invalid":
      return "Escolha o arrematante.";
    case "collector_party_required":
    case "collector_party_invalid":
      return "Escolha quem vai retirar o veículo.";
    case "collector_relationship_required":
      return "Informe a relação de quem retira com o arrematante.";
    case "collector_relationship_too_long":
      return "A relação com o arrematante aceita no máximo 120 caracteres.";
    case "authorization_document_required":
      return "Informe o documento em que o arrematante autoriza a retirada.";
    case "authorization_document_reference_too_long":
      return "A referência do documento aceita no máximo 120 caracteres.";
    case "collector_document_required":
      return "Quem vai retirar não tem documento no cadastro. Complete o cadastro da pessoa antes de autorizar.";
    case "transport_invalid":
    case "transport_modality_invalid":
      return "Escolha como o veículo sai do pátio.";
    case "transport_plate_too_long":
      return "A placa do transporte aceita no máximo 10 caracteres.";
    case "transport_carrier_name_too_long":
      return "O nome da transportadora aceita no máximo 120 caracteres.";
    case "observation_too_long":
      return "A observação aceita no máximo 500 caracteres.";
    case "party_not_found":
      return "A pessoa escolhida não foi encontrada no cadastro. Busque novamente.";
    case "exit_blocked_by_renajud":
      return "Veículo com Renajud ativo não pode sair do pátio. Encerre a restrição em Restrições legais, na ficha do veículo.";
    case "permission_required":
      return "Você não tem permissão para esta ação.";
    case "auction_money_received":
      return "Já houve recebimento desta venda. A volta ao pátio foi recusada. Confira a prestação de contas.";
    case "default_sale_missing":
      return "A reintegração por inadimplência exige um arremate registrado para inadimplir (art. 42).";
    case "reason_required":
      return "Informe o fundamento do ato para concluir esta ação.";
    case "settle_after_auction_list":
      return "Depois de lotado, arrematado ou encerrado, a quitação segue bloqueada e o retorno ao fluxo ocorre por retirada de quitado.";
    case "auction_debts_settled":
      return "O processo já está quitado para leilão; use ‘Retirar do leilão (quitado)’ para voltar à custódia ativa.";
    case "auction_withdraw_not_settled":
      return "A retirada do leilão exige livro quitado e reconciliação consistente para este processo.";
    // AuctionError do serviço.
    case "auction_not_eligible":
      return "Só um processo elegível a leilão pode registrar uma rodada do certame.";
    case "auction_edict_missing":
      return "Registre o edital desta rodada antes de lançar uma rodada deserta.";
    case "auction_edict_not_found":
      return "Registre o edital desta rodada antes de informar a avaliação.";
    case "appraisal_locked_after_lot":
      return "A avaliação não pode ser alterada depois que a rodada foi colocada em lote.";
    case "appraisal_round_has_result":
      return "A avaliação não pode ser alterada depois que a rodada teve resultado.";
    case "deserted_round_not_lotted":
      return "Esta rodada não é a que está em leilão. Atualize a página e confira.";
    case "deserted_round_has_result":
      return "Esta rodada já tem resultado registrado. Se o arrematante não pagou, registre o novo lote.";
    case "prep_round_has_result":
    case "lot_round_has_result":
      return "Esta rodada já foi a leilão. Registre o edital de uma rodada nova.";
    case "attempt_round_not_new":
    case "default_round_not_new":
    case "auction_round_conflict":
      return "Já existe resultado numa rodada de número igual ou maior. Registre na rodada nova.";
    case "resale_not_pending":
      return "Este veículo não está aguardando revenda.";
    case "resale_round_not_new":
      return "Use uma rodada nova, com número maior que as rodadas já encerradas.";
    case "auction_already_returned":
      return "Este veículo já voltou ao pátio. Atualize a lista antes de registrar outro resultado.";
    case "auction_reading_stale":
      return "As informações do leilão mudaram. Recarregue o dossiê e tente novamente.";
    case "custody_seq_required":
    case "custody_seq_invalid":
      return "Recarregue o dossiê antes de concluir esta ação.";
    // Valores inválidos (avaliação/lance/arremate).
    case "appraisal_amount_invalid":
    case "min_bid_amount_invalid":
    case "sold_amount_invalid":
      return "Informe um valor válido (número não negativo, com até duas casas decimais).";
    case "round_number_required":
    case "round_number_invalid":
      return "Informe uma rodada válida (número inteiro a partir de 1).";
    case "edict_reference_required":
      return "Informe a referência do edital (uma designação real, não uma rodada vazia).";
    case "classification_invalid":
      return "Classificação inválida. Escolha Conservado, Sucata ou Inservível.";
    // Edital que nasce incompleto é recusado.
    case "edict_incomplete":
      return "Preencha a classificação, a data de publicação e o prazo do edital.";
    case "edict_period_too_short":
      return "O prazo do edital deve ser de pelo menos 15 dias úteis.";
    case "published_at_invalid":
      return "Informe uma data de publicação válida.";
    case "business_days_invalid":
      return "Informe o prazo em número inteiro de dias úteis, de 15 a 3650.";
    case "edict_reference_too_long":
      return "A referência do edital aceita no máximo 200 caracteres.";
    case "auction_edict_wrong_state":
      return "O edital só pode ser registrado antes do preparo para o leilão.";
    // Defensivos da FSM/gate.
    case "auction_gate_unresolved":
      return "Não foi possível validar as pré-condições do leilão. Recarregue o dossiê e tente novamente.";
    case "auction_date_not_eligible":
      return "A data do leilão não atende ao prazo legal de um ou mais veículos. Confira os avisos de recebimento e corrija a data.";
    case "auction_conduct_external":
    case "auction_external_sale_disabled":
      return "Este leilão é conduzido por leiloeiro. Registre a venda em Retorno do leilão.";
    case "term_snapshot_incomplete":
      return "Complete razão social e documento da matriz em cadastro da organização, nome em Leiloeiros e UF em Pátios. Peça ao responsável para conferir o vínculo do leiloeiro ao edital e tente novamente.";
    case "branch_id_required":
      return "Escolha a filial do leilão.";
    case "edict_on_invalid":
      return "Informe a data de publicação do edital.";
    case "invalid_transition":
      return "Ação inválida a partir do estado atual do processo.";
    case "transition_not_enabled_yet":
      return "Ação ainda não disponível nesta versão.";
    case "process_not_found":
      return "Processo de custódia não encontrado.";
    default:
      if (status === 401 || status === 403) return "Sessão expirada ou sem permissão para conduzir o leilão.";
      if (status === 404) return "Recurso do leilão não encontrado. Recarregue o dossiê.";
      if (status === 409) return "O estado do processo mudou. Recarregue o dossiê e tente novamente.";
      return "Não foi possível concluir a ação do leilão.";
  }
}

// ── Estágio do painel (PURO) — orquestra a UI por process.status (espelha resolveReleaseStage) ────────────────
export function resolveAuctionStage(status: ImpoundStatus): AuctionStage {
  switch (status) {
    case "ACTIVE_CUSTODY":
      return "custody";
    case "AUCTION_ELIGIBLE":
      return "eligible";
    case "AUCTION_PREP":
      return "prep";
    case "LOTTED":
      return "lotted";
    case "AUCTIONED":
      return "auctioned";
    case "AUCTION_CLOSED":
      return "closed";
    case "DIRECT_RECYCLING":
      return "recycling";
    default:
      return "unavailable";
  }
}

// ── Gate de sucata (ESPELHO client-side de evaluateScrapEdictGate + isEdictComplete) ─────────────────────────
// As 3 pré-condições DERIVÁVEIS: rodadas 1..maxAttempts todas com strike DESERTED + edital presente por rodada +
// edital completo (ref + published_at + business_days >= 15). É HINT: mostra ao operador O QUE FALTA. O backend
// RE-VERIFICA sob lock (anti-TOCTOU) + a cadeia I2 e é a AUTORIDADE (409 → PT-BR + recarrega).
export function isEdictComplete(edict: AuctionEdictDto): boolean {
  return (
    typeof edict.edictReference === "string" &&
    edict.edictReference.trim().length > 0 &&
    Boolean(edict.publishedAt) &&
    typeof edict.businessDays === "number" &&
    edict.businessDays >= AUCTION_EDICT_MIN_BUSINESS_DAYS
  );
}

export function deriveScrapGate(view: AuctionView): ScrapGatePrecondition[] {
  const desertedRounds = new Set(view.attempts.filter((a) => a.outcome === "DESERTED").map((a) => a.roundNumber));
  const edictByRound = new Map(view.edicts.map((edict) => [edict.roundNumber, edict] as const));
  const required = Array.from({ length: Math.max(view.maxAttempts, 0) }, (_, index) => index + 1); // 1..maxAttempts

  const strikesInsufficient = required.some((round) => !desertedRounds.has(round));
  const edictMissing = required.some((round) => desertedRounds.has(round) && !edictByRound.has(round));
  const edictIncomplete = required.some((round) => {
    const edict = edictByRound.get(round);
    return desertedRounds.has(round) && edict !== undefined && !isEdictComplete(edict);
  });

  return [
    {
      key: "strikes_insufficient",
      label: `Rodadas desertas (${desertedRounds.size}/${view.maxAttempts})`,
      detail: strikesInsufficient
        ? `Registre uma rodada deserta para cada uma das ${view.maxAttempts} rodadas do certame.`
        : "Todas as rodadas do certame foram registradas como desertas.",
      satisfied: !strikesInsufficient,
    },
    {
      key: "edict_missing",
      label: "Edital por rodada",
      detail: edictMissing
        ? "Cada rodada deserta precisa de um edital registrado (comprovação do certame real)."
        : "Cada rodada deserta tem um edital registrado.",
      satisfied: !edictMissing,
    },
    {
      key: "edict_incomplete",
      label: "Editais completos (15 dias úteis)",
      detail: edictIncomplete
        ? "Complete referência, data de publicação e prazo de 15 dias úteis em cada edital."
        : "Os editais que embasam a sucata estão completos.",
      satisfied: !edictIncomplete,
    },
  ];
}

// Predicado PURO de habilitação do "Reciclar a sucata" — só habilita com as 3 pré-condições derivadas satisfeitas
// (defense-in-depth: o backend re-checa sob lock, inclusive a cadeia I2, e devolve 409 com o reason real). É uma
// ação IRREVERSÍVEL (a sucata destrói patrimônio de 3º) → a UI exige confirmação explícita.
export function isScrapGateSatisfied(preconditions: readonly ScrapGatePrecondition[]): boolean {
  return preconditions.length > 0 && preconditions.every((precondition) => precondition.satisfied);
}

export function pendingScrapCount(preconditions: readonly ScrapGatePrecondition[]): number {
  return preconditions.filter((precondition) => !precondition.satisfied).length;
}

// ── Funil /patios/leiloes ────────────────────────────────────────────────────────────────────────────────────
// Os 6 estados de leilão do funil (ordem do rito). SEM endpoint novo: GET /impound-processes já traz o status; o
// agrupamento/filtro é CLIENT-SIDE (sem N+1 — NUNCA chama .../auction nem .../settlement por linha).
export type AuctionFunnelStage = { readonly status: ImpoundStatus; readonly label: string; readonly tone: ChipTone };

export const AUCTION_FUNNEL_STAGES: readonly AuctionFunnelStage[] = [
  { status: "AUCTION_ELIGIBLE", label: "Elegíveis", tone: "warning" },
  { status: "AUCTION_PREP", label: "Em preparação", tone: "warning" },
  { status: "LOTTED", label: "Loteados", tone: "warning" },
  { status: "AUCTIONED", label: "Arrematados", tone: "warning" },
  { status: "AUCTION_CLOSED", label: "Encerrados", tone: "default" },
  { status: "DIRECT_RECYCLING", label: "Reciclagem", tone: "danger" },
];

export const AUCTION_FUNNEL_STATUSES: readonly ImpoundStatus[] = AUCTION_FUNNEL_STAGES.map((stage) => stage.status);

// Universo do funil = os 6 estados de leilão; stage "all" mantém todos, senão restringe ao estado clicado.
export function filterAuctionProcesses(items: readonly ProcessListItem[], stage: ImpoundStatus | "all"): ProcessListItem[] {
  const universe = new Set<ImpoundStatus>(AUCTION_FUNNEL_STATUSES);
  return items.filter((item) => universe.has(item.status) && (stage === "all" || item.status === stage));
}

export function countAuctionStages(items: readonly ProcessListItem[]): Record<ImpoundStatus, number> {
  const counts = Object.fromEntries(AUCTION_FUNNEL_STATUSES.map((status) => [status, 0])) as Record<ImpoundStatus, number>;
  for (const item of items) {
    if (item.status in counts) counts[item.status] += 1;
  }
  return counts;
}

// ── Adapters de resposta (camelCase do backend; robusto a snake_case) ────────────────────────────────────────
export function adaptAuctionView(response: unknown): AuctionView | null {
  const payload = readRecord(response);
  if (!payload) return null;
  const dataRecord = readRecord(payload.data) ?? payload;
  const status = readString(dataRecord, ["status"]) as ImpoundStatus | undefined;
  if (!status) return null;
  const strikeCount = readNumber(dataRecord, ["strikeCount", "strike_count"]) ?? 0;
  const maxAttempts = readNumber(dataRecord, ["maxAttempts", "max_attempts"]) ?? 0;
  const strikesRemaining = readNumber(dataRecord, ["strikesRemaining", "strikes_remaining"]) ?? Math.max(maxAttempts - strikeCount, 0);
  const attempts = (readArray(payload.attempts) ?? [])
    .map((item) => adaptAttempt(item))
    .filter((item): item is AuctionAttemptDto => Boolean(item));
  const edicts = (readArray(payload.edicts) ?? [])
    .map((item) => adaptEdict(item))
    .filter((item): item is AuctionEdictDto => Boolean(item));
  const winner = readRecord(dataRecord.saleWinner);
  const winnerPartyId = winner && readString(winner, ["partyId"]);
  return {
    ...(winner ? { saleWinner: { ...(winnerPartyId ? { partyId: winnerPartyId } : {}), blockedForReader: winner.blockedForReader === true } } : {}),
    status,
    strikeCount,
    maxAttempts,
    strikesRemaining,
    attempts,
    edicts,
    resalePending: dataRecord.resalePending === true || dataRecord.resale_pending === true,
    nextRoundNumber: readNumber(dataRecord, ["nextRoundNumber"]),
    nextEdictRoundNumber: readNumber(dataRecord, ["nextEdictRoundNumber"]),
    custodySeq: readNumber(dataRecord, ["custodySeq", "custody_seq"]) ?? 0,
    closeBlockedReason: readString(dataRecord, ["closeBlockedReason", "close_blocked_reason"]) ?? null,
    directRecyclingEnabled: dataRecord.directRecyclingEnabled === true,
    internalConductEnabled: dataRecord.internalConductEnabled === true,
    samePersonExceptionAvailable: dataRecord.samePersonExceptionAvailable === true,
    pickupReplacementBlockedForReader: dataRecord.pickupReplacementBlockedForReader !== false,
    pickupAuthorization: adaptPickupAuthorization(payload.pickupAuthorization),
    pickup: adaptPickup(payload.pickup),
  };
}

const PICKUP_MODALITIES: readonly AuctionPickupModality[] = ["DRIVEN", "TOWED", "CARRIER"];

function adaptPickupAuthorization(input: unknown): AuctionPickupAuthorization | null {
  const item = readRecord(input);
  const id = item && readString(item, ["id"]);
  const authorizedAt = item && readString(item, ["authorizedAt"]);
  if (!item || !id || !authorizedAt) return null;
  const transport = readRecord(item.transport) ?? {};
  const modality = readString(transport, ["modality"]) as AuctionPickupModality | undefined;
  return {
    id,
    soldRound: readNumber(item, ["soldRound"]) ?? 0,
    version: readNumber(item, ["version"]) ?? 1,
    collectorIsWinner: item.collectorIsWinner === true,
    collectorRelationship: readString(item, ["collectorRelationship"]) ?? null,
    hasAuthorizationDocument: item.hasAuthorizationDocument === true,
    transport: {
      modality: modality && PICKUP_MODALITIES.includes(modality) ? modality : null,
      plate: readString(transport, ["plate"]) ?? null,
      hasCarrier: transport.hasCarrier === true,
    },
    restrictionLabels: (readArray(item.restrictionAlerts) ?? [])
      .map((alert) => readString(readRecord(alert) ?? {}, ["label"]))
      .filter((label): label is string => Boolean(label)),
    authorizedAt,
  };
}

function adaptPickup(input: unknown): AuctionPickup | null {
  const item = readRecord(input);
  const id = item && readString(item, ["id"]);
  const pickedUpAt = item && readString(item, ["pickedUpAt"]);
  if (!item || !id || !pickedUpAt) return null;
  return { id, authorizationId: readString(item, ["authorizationId"]) ?? "", pickedUpAt };
}

function adaptEdict(input: unknown): AuctionEdictDto | null {
  const item = readRecord(input);
  if (!item) return null;
  const id = readString(item, ["id"]);
  if (!id) return null;
  const classification = (readString(item, ["classification"]) ?? null) as AuctionClassification | null;
  const status = (readString(item, ["status"]) ?? "DESIGNATED") as AuctionEdictStatus;
  // SIGILO art. 28 — os valores só entram no DTO de quem tem auction:appraise. Detecta a PRESENÇA das chaves
  // (não o valor): se ausentes, o ator NÃO pode ver a avaliação → a UI nunca as renderiza.
  const canSeeAppraisal = "appraisalAmount" in item || "minBidAmount" in item || "appraisal_amount" in item || "min_bid_amount" in item;
  return {
    id,
    processId: readString(item, ["processId", "process_id"]) ?? "",
      conduct: readString(item, ["conduct"]) ?? null,
    roundNumber: readNumber(item, ["roundNumber", "round_number"]) ?? 0,
    classification,
    classificationLabel: readString(item, ["classificationLabel"]) ?? (classification ? getClassificationLabel(classification) : null),
    edictReference: readString(item, ["edictReference", "edict_reference"]) ?? null,
    edictPlatform: readString(item, ["edictPlatform", "edict_platform"]) ?? null,
    publishedAt: readString(item, ["publishedAt", "published_at"]) ?? null,
    auctioneerRef: readString(item, ["auctioneerRef", "auctioneer_ref"]) ?? null,
    pncpUrl: readString(item, ["pncpUrl", "pncp_url"]) ?? null,
    businessDays: readNumber(item, ["businessDays", "business_days"]) ?? null,
    canSeeAppraisal,
    appraisalAmount: canSeeAppraisal ? readString(item, ["appraisalAmount", "appraisal_amount"]) ?? null : null,
    minBidAmount: canSeeAppraisal ? readString(item, ["minBidAmount", "min_bid_amount"]) ?? null : null,
    status,
    statusLabel: readString(item, ["statusLabel"]) ?? getEdictStatusLabel(status),
    notes: readString(item, ["notes"]) ?? null,
    createdAt: readString(item, ["createdAt", "created_at"]) ?? new Date().toISOString(),
    updatedAt: readString(item, ["updatedAt", "updated_at"]) ?? new Date().toISOString(),
  };
}

function adaptAttempt(input: unknown): AuctionAttemptDto | null {
  const item = readRecord(input);
  if (!item) return null;
  const id = readString(item, ["id"]);
  if (!id) return null;
  const outcome = (readString(item, ["outcome"]) ?? "DESERTED") as AuctionOutcome;
  return {
    id,
    processId: readString(item, ["processId", "process_id"]) ?? "",
    roundNumber: readNumber(item, ["roundNumber", "round_number"]) ?? 0,
    outcome,
    outcomeLabel: readString(item, ["outcomeLabel"]) ?? getOutcomeLabel(outcome),
    notes: readString(item, ["notes"]) ?? null,
    winnerRef: readString(item, ["winnerRef", "winner_ref"]) ?? null,
    soldAmount: readString(item, ["soldAmount", "sold_amount"]) ?? null,
    saleOrigin: readString(item, ["saleOrigin", "sale_origin"]) ?? null,
    saleNoteReference: readString(item, ["saleNoteReference", "sale_note_reference"]) ?? null,
    defaultedSaleRound: readNumber(item, ["defaultedSaleRound", "defaulted_sale_round"]) ?? null,
    // §2.8 — recordedBy é UUID de ator interno: NÃO adaptado/renderizado (suprimido por design).
    createdAt: readString(item, ["createdAt", "created_at"]) ?? new Date().toISOString(),
    updatedAt: readString(item, ["updatedAt", "updated_at"]) ?? new Date().toISOString(),
  };
}

// Linha unificada por rodada (join edital × resultado) p/ a tabela de rodadas do painel de estado.
export type AuctionRoundRow = {
  readonly roundNumber: number;
  readonly edict: AuctionEdictDto | null;
  readonly attempt: AuctionAttemptDto | null;
};

export function buildRoundRows(view: AuctionView): AuctionRoundRow[] {
  const rounds = new Set<number>();
  for (const edict of view.edicts) rounds.add(edict.roundNumber);
  for (const attempt of view.attempts) rounds.add(attempt.roundNumber);
  return [...rounds]
    .sort((a, b) => a - b)
    .map((roundNumber) => ({
      roundNumber,
      edict: view.edicts.find((edict) => edict.roundNumber === roundNumber) ?? null,
      // Última tentativa da rodada (append-only; a mais recente reflete o resultado corrente).
      attempt: [...view.attempts].reverse().find((attempt) => attempt.roundNumber === roundNumber) ?? null,
    }));
}

// B-LEILAO-REVENDA (E2.4/E2.4.2): ESPELHO client-side de isRoundNotNew, negado: a rodada nova é maior que toda rodada com resultado.
export function isNewAuctionRound(view: AuctionView, roundNumber: number): boolean {
  return view.attempts.every((attempt) => attempt.roundNumber < roundNumber);
}

// Rodada default sugerida para uma ação por estágio (o edital de maior rodada; a lotada p/ o arremate/consumação).
export function defaultRoundForStage(view: AuctionView, stage: AuctionStage): number {
  if (view.resalePending) {
    const designated = view.edicts.filter(edict => edict.status === "DESIGNATED" && isNewAuctionRound(view, edict.roundNumber)).at(-1);
    return designated?.roundNumber ?? view.nextRoundNumber ?? 1;
  }
  if (stage === "lotted" || stage === "auctioned" || stage === "closed") {
    const lotted = view.edicts.find((edict) => edict.status === "LOTTED");
    if (lotted) return lotted.roundNumber;
  }
  const maxEdictRound = view.edicts.filter((edict) => isNewAuctionRound(view, edict.roundNumber)).reduce((max, edict) => Math.max(max, edict.roundNumber), 0);
  if (maxEdictRound > 0) return maxEdictRound;
  return view.nextRoundNumber ?? 1; // próxima rodada fornecida pelo servidor
}

function readArray(value: unknown): unknown[] | undefined {
  return Array.isArray(value) ? value : undefined;
}

function readRecord(value: unknown): Record<string, unknown> | undefined {
  return typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : undefined;
}

function readString(input: Record<string, unknown> | undefined, keys: readonly string[]): string | undefined {
  if (!input) return undefined;
  for (const key of keys) {
    const value = input[key];
    if (typeof value === "string" && value.trim()) return value.trim();
  }
  return undefined;
}

function readNumber(input: Record<string, unknown> | undefined, keys: readonly string[]): number | undefined {
  if (!input) return undefined;
  for (const key of keys) {
    const value = input[key];
    const parsed = typeof value === "number" ? value : typeof value === "string" ? Number(value) : Number.NaN;
    if (Number.isFinite(parsed)) return parsed;
  }
  return undefined;
}

// ── B-LEG-M06-01 (01c) — leilão administrativo como OBJETO (tela /patios/leiloes) ─────────────────────────────
// Contagem inteira ≥ 0 do resumo/funil do servidor, OU `null` ("—"): null nunca vira 0 inventado (D-007). É a régua
// de TODO número da tela — indicadores, selos de tendência, etapas do funil e contagem do calendário.
export function readCount(raw: unknown, key: string): number | null {
  const record = readRecord(raw);
  if (!record) return null;
  const value = record[key];
  const parsed = typeof value === "number" ? value : typeof value === "string" ? Number(value) : Number.NaN;
  if (!Number.isFinite(parsed) || parsed < 0) return null;
  return Math.trunc(parsed);
}

// Rótulos PT-BR da situação do leilão NA TELA (white-label; nunca o código DRAFT/PUBLISHED na UI).
const EVENT_SITUATION_LABELS: Record<AuctionEventSituationLike, string> = {
  draft: "Lote em preparação",
  published: "Lote preparado",
  passed: "Data já passou",
  cancelled: "Cancelado",
};
type AuctionEventSituationLike = "draft" | "published" | "passed" | "cancelled";

export function auctionEventSituationLabel(situation: AuctionEventSituationLike): string {
  return EVENT_SITUATION_LABELS[situation];
}

// Tom semântico (Chip/StatusPill) da situação: preparação=âmbar, lote preparado=azul, passou=cinza, cancelado=vermelho.
export function auctionEventSituationTone(situation: AuctionEventSituationLike): ChipTone {
  if (situation === "published") return "info";
  if (situation === "cancelled") return "danger";
  if (situation === "passed") return "audit";
  return "warning";
}

// Tom da classificação do leilão: conservado=verde, sucata=âmbar, inservível=cinza; sem classe = pendente (roxo).
export function auctionClassificationTone(classification: AuctionClassification | null): ChipTone {
  if (classification === "CONSERVED") return "success";
  if (classification === "SCRAP") return "warning";
  if (classification === "UNRECOVERABLE") return "audit";
  return "pending";
}

// Situação NA TELA a partir do status do servidor + data do leilão × hoje (fuso de São Paulo, passado pela tela).
// O servidor só conhece DRAFT/PUBLISHED/CANCELLED; "Data já passou" é derivada aqui (PUBLISHED com data antes de hoje).
export function computeAuctionSituation(status: AuctionEventStatus, auctionOn: string, today: string): AuctionEventSituationLike {
  if (status === "CANCELLED") return "cancelled";
  if (status === "PUBLISHED") return auctionOn < today ? "passed" : "published";
  return "draft";
}

export function adaptAuctionEventListItem(input: unknown): AuctionEventListItem | null {
  const item = readRecord(input);
  if (!item) return null;
  const id = readString(item, ["id"]);
  const name = readString(item, ["name"]);
  const auctionOn = readString(item, ["auction_on", "auctionOn"]);
  if (!id || !name || !auctionOn) return null;
  const classification = (readString(item, ["classification"]) ?? null) as AuctionClassification | null;
  const status = (readString(item, ["status"]) ?? "DRAFT") as AuctionEventStatus;
  return {
    hasSentOutside: item.has_sent_outside === true,
    id,
    branchId: null, // §allowlist: o id da filial não é renderizado; a tela usa só o nome.
    branchName: readString(item, ["branch_name", "branchName"]) ?? null,
    name,
    auctionOn,
    edictOn: readString(item, ["edict_on", "edictOn"]) ?? null,
    classification,
    classificationLabel: classification ? getClassificationLabel(classification) : null,
    legacyClassificationLabel: readString(item, ["legacy_classification_label", "legacyClassificationLabel"]) ?? null,
    classificationPending: item.classification_pending === true || item.classificationPending === true,
    status,
    version: readNumber(item, ["version"]) ?? 1,
    publishedAt: readString(item, ["published_at", "publishedAt"]) ?? null,
    cancelledAt: readString(item, ["cancelled_at", "cancelledAt"]) ?? null,
    cancelledReason: readString(item, ["cancelled_reason", "cancelledReason"]) ?? null,
    createdAt: readString(item, ["created_at", "createdAt"]) ?? auctionOn,
    updatedAt: readString(item, ["updated_at", "updatedAt"]) ?? auctionOn,
    lotCount: readCount(item, "lot_count") ?? readCount(item, "lotCount"),
  };
}

export function adaptAuctionEventList(response: unknown): { items: AuctionEventListItem[]; total: number } {
  const payload = readRecord(response);
  const items = (readArray(payload?.items) ?? []).map(adaptAuctionEventListItem).filter((item): item is AuctionEventListItem => Boolean(item));
  return { items, total: readCount(payload, "total") ?? items.length };
}

function adaptAuctionEventChange(input: unknown): AuctionEventChange | null {
  const item = readRecord(input);
  if (!item) return null;
  const id = readString(item, ["id"]);
  if (!id) return null;
  return {
    id,
    version: readNumber(item, ["version"]) ?? 0,
    // §2.8 — actor_id é id interno: NÃO é lido nem renderizado.
    reason: readString(item, ["reason"]) ?? null,
    createdAt: readString(item, ["created_at", "createdAt"]) ?? new Date().toISOString(),
  };
}

export function adaptAuctionEventDetail(response: unknown): AuctionEventDetail | null {
  const base = adaptAuctionEventListItem(response);
  if (!base) return null;
  const payload = readRecord(response);
  const changes = (readArray(payload?.changes) ?? [])
    .map(adaptAuctionEventChange)
    .filter((change): change is AuctionEventChange => Boolean(change))
    .sort((a, b) => b.version - a.version);
  return { ...base, changes };
}

export function adaptAuctionLotRow(input: unknown): AuctionLotRow | null {
  const item = readRecord(input);
  if (!item) return null;
  const id = readString(item, ["id"]);
  const processId = readString(item, ["process_id", "processId"]);
  const status = readString(item, ["status"]);
  if (!id || !processId || !status) return null;
  const classification = (readString(item, ["classification"]) ?? null) as AuctionClassification | null;
  const processRestricted = item.process_restricted === true || item.processRestricted === true;
  const process = readRecord(item.process);
  const restrictionAlerts = (readArray(process?.restriction_alerts ?? process?.restrictionAlerts) ?? [])
    .map((alert) => (typeof alert === "string" ? alert : readString(readRecord(alert), ["label", "reason", "type"]) ?? null))
    .filter((alert): alert is string => Boolean(alert));
  return {
    id,
    processId,
    conduct: readString(process, ["conduct"]) ?? null,
    custodySeq: readNumber(process, ["custody_seq", "custodySeq"]) ?? null,
    classification,
    classificationLabel: classification ? getClassificationLabel(classification) : null,
    status,
    processRestricted,
    // §allowlist/recorte: processo restrito (fora do recorte do ator) nunca mostra placa nem veículo.
    plate: processRestricted || !process ? null : readString(process, ["plate"]) ?? null,
    vehicleLabel: processRestricted || !process ? null : readString(process, ["vehicle_label", "vehicleLabel"]) ?? null,
    vehicleTypeName: processRestricted || !process ? null : readString(process, ["vehicle_type_name", "vehicleTypeName"]) ?? null,
    enteredAt: process ? readString(process, ["entered_at", "enteredAt"]) ?? null : null,
    restrictionAlerts,
    withdrawnAt: readString(item, ["withdrawn_at", "withdrawnAt"]) ?? null,
    withdrawReason: readString(item, ["withdraw_reason", "withdrawReason"]) ?? null,
    closeReason: readString(item, ["close_reason", "closeReason"]) ?? null,
    closedAt: readString(item, ["closed_at", "closedAt"]) ?? null,
  };
}

export function adaptAuctionLotList(response: unknown): { items: AuctionLotRow[]; total: number } {
  const payload = readRecord(response);
  const rows = readArray(payload?.items);
  const total = payload?.total;
  if (!rows || typeof total !== "number" || !Number.isSafeInteger(total) || total < rows.length || (rows.length === 0 && total > 0)) {
    throw new Error("invalid_auction_lot_list");
  }

  const items = rows.map((row) => {
    const lot = adaptAuctionLotRow(row);
    if (!lot) throw new Error("invalid_auction_lot_row");
    return lot;
  });
  return { items, total };
}

export function adaptAuctionEventSummary(response: unknown): AuctionEventSummary | null {
  const raw = readRecord(response);
  if (!raw) return null;
  const byMonth = (readArray(raw.by_month ?? raw.byMonth) ?? []).map((entry) => {
    const record = readRecord(entry) ?? {};
    return { month: readString(record, ["month"]) ?? "", events: readCount(record, "events") ?? 0, lots: readCount(record, "lots") ?? 0 };
  });
  const byClassification = (readArray(raw.by_classification ?? raw.byClassification) ?? []).map((entry) => {
    const record = readRecord(entry) ?? {};
    return { classification: (readString(record, ["classification"]) ?? null) as AuctionClassification | null, events: readCount(record, "events") ?? 0 };
  });
  const branches = (readArray(raw.branches) ?? []).map((entry) => {
    const record = readRecord(entry) ?? {};
    // §allowlist: o id da filial fica no filtro (query), mas nunca é renderizado; a tela usa só o nome.
    return { id: readString(record, ["id"]) ?? null, name: readString(record, ["name"]) ?? null, events: readCount(record, "events") ?? 0 };
  });
  const calendarRecord = readRecord(raw.calendar) ?? {};
  const days = (readArray(calendarRecord.days) ?? []).map((entry) => {
    const record = readRecord(entry) ?? {};
    return { date: readString(record, ["date"]) ?? "", auctions: readCount(record, "auctions") ?? 0, edicts: readCount(record, "edicts") ?? 0 };
  });
  const nextEventRecord = readRecord(raw.next_event ?? raw.nextEvent);
  const nextEvent = nextEventRecord
    ? {
        id: readString(nextEventRecord, ["id"]) ?? "",
        name: readString(nextEventRecord, ["name"]) ?? "",
        auctionOn: readString(nextEventRecord, ["auction_on", "auctionOn"]) ?? "",
        edictOn: readString(nextEventRecord, ["edict_on", "edictOn"]) ?? null,
        publishedAt: readString(nextEventRecord, ["published_at", "publishedAt"]) ?? null,
        status: (readString(nextEventRecord, ["status"]) ?? "DRAFT") as AuctionEventStatus,
        classification: (readString(nextEventRecord, ["classification"]) ?? null) as AuctionClassification | null,
        lotCount: readCount(nextEventRecord, "lot_count") ?? readCount(nextEventRecord, "lotCount"),
        restrictionAlertCount: readCount(nextEventRecord, "restriction_alert_count") ?? readCount(nextEventRecord, "restrictionAlertCount"),
      }
    : null;
  return {
    today: readString(raw, ["today"]) ?? "",
    active: readCount(raw, "active"),
    cancelled: readCount(raw, "cancelled"),
    draft: readCount(raw, "draft"),
    published: readCount(raw, "published"),
    passed: readCount(raw, "passed"),
    next30: readCount(raw, "next_30") ?? readCount(raw, "next30"),
    next7: readCount(raw, "next_7") ?? readCount(raw, "next7"),
    noClassification: readCount(raw, "no_classification") ?? readCount(raw, "noClassification"),
    lotsUpcoming: readCount(raw, "lots_upcoming") ?? readCount(raw, "lotsUpcoming"),
    createdLast30: readCount(raw, "created_last_30") ?? readCount(raw, "createdLast30"),
    publishedLast7: readCount(raw, "published_last_7") ?? readCount(raw, "publishedLast7"),
    byMonth,
    byClassification,
    branches,
    calendar: { month: readString(calendarRecord, ["month"]) ?? "", days },
    nextEvent,
  };
}

export function adaptAuctionFunnel(response: unknown): AuctionFunnelSummary {
  const raw = readRecord(response);
  const stages = (readArray(raw?.stages) ?? []).map((entry) => {
    const stage = readRecord(entry) ?? {};
    return { status: (readString(stage, ["status"]) ?? "") as ImpoundStatus, count: readCount(stage, "count") };
  });
  const eligible = readRecord(raw?.eligible_without_lot ?? raw?.eligibleWithoutLot);
  const byVehicleType = (readArray(eligible?.by_vehicle_type ?? eligible?.byVehicleType) ?? []).map((entry) => {
    const record = readRecord(entry) ?? {};
    return {
      vehicleTypeId: readString(record, ["vehicle_type_id", "vehicleTypeId"]) ?? null,
      name: readString(record, ["name"]) ?? null,
      count: readCount(record, "count") ?? 0,
    };
  });
  return {
    stages,
    total: readCount(raw, "total"),
    eligibleWithoutLot: { total: readCount(eligible, "total"), byVehicleType },
  };
}

// Linha da aba "Veículos no funil" a partir do DTO do impound (/impound-processes). daysInYard = de enteredAt a hoje.
export function adaptAuctionFunnelProcessRow(input: unknown, nowMs: number): AuctionFunnelProcessRow | null {
  const item = readRecord(input);
  if (!item) return null;
  const id = readString(item, ["id"]);
  if (!id) return null;
  const plate = readString(item, ["vehiclePlate", "vehicle_plate"]) ?? null;
  const unidentified = item.vehicleUnidentified === true || item.vehicle_unidentified === true;
  const brandModel = [readString(item, ["vehicleBrand", "vehicle_brand"]), readString(item, ["vehicleModel", "vehicle_model"])].filter(Boolean).join(" ");
  const vehicleLabel = plate ?? (brandModel || (unidentified ? "Não identificado" : "Sem placa informada"));
  const enteredAt = readString(item, ["enteredAt", "entered_at"]) ?? null;
  const daysInYard = enteredAt ? Math.max(0, Math.floor((nowMs - new Date(enteredAt).getTime()) / 86400000)) : null;
  const event = readRecord(item.activeAuctionEvent ?? item.active_auction_event);
  return {
    id,
    plate,
    vehicleLabel,
    vehicleTypeName: readString(item, ["vehicleTypeName", "vehicle_type_name"]) ?? null,
    status: (readString(item, ["status"]) ?? "") as ImpoundStatus,
    statusLabel: readString(item, ["statusLabel", "status_label"]) ?? "",
    auctionEventName: event ? readString(event, ["name"]) ?? null : null,
    enteredAt,
    daysInYard: daysInYard !== null && Number.isFinite(daysInYard) ? daysInYard : null,
    originAuthority: readString(item, ["originAuthority", "origin_authority"]) ?? "",
  };
}

export function adaptAuctionFunnelProcessList(response: unknown, nowMs: number): { items: AuctionFunnelProcessRow[]; total: number } {
  const payload = readRecord(response);
  const items = (readArray(payload?.items) ?? [])
    .map((raw) => adaptAuctionFunnelProcessRow(raw, nowMs))
    .filter((row): row is AuctionFunnelProcessRow => Boolean(row));
  const pagination = readRecord(payload?.pagination);
  return { items, total: readCount(pagination, "total") ?? readCount(payload, "total") ?? items.length };
}

// B-FECHA-PATIO-QR-LEILAO (06L) — a lista "Liberados por leilão" (GET /impound-processes?queue=auction&status=AUCTION_CLOSED).
// Só o que a tela mostra: nenhum campo de proprietário é lido (dado pessoal fica no dossiê).
export function adaptAuctionReleasedRow(input: unknown, nowMs: number): AuctionReleasedRow | null {
  const item = readRecord(input);
  if (!item) return null;
  const id = readString(item, ["id"]);
  if (!id) return null;
  const plate = readString(item, ["vehiclePlate", "vehicle_plate"]) ?? null;
  const unidentified = item.vehicleUnidentified === true || item.vehicle_unidentified === true;
  const brandModelColor = [
    readString(item, ["vehicleBrand", "vehicle_brand"]),
    readString(item, ["vehicleModel", "vehicle_model"]),
    readString(item, ["vehicleColor", "vehicle_color"]),
  ]
    .filter(Boolean)
    .join(" ");
  const enteredAt = readString(item, ["enteredAt", "entered_at"]) ?? null;
  const days = enteredAt ? Math.max(0, Math.floor((nowMs - new Date(enteredAt).getTime()) / 86400000)) : null;
  const event = readRecord(item.activeAuctionEvent ?? item.active_auction_event);
  const sectorUop = [readString(item, ["branchName", "branch_name"]), readString(item, ["uopName", "uop_name"])].filter(Boolean).join(" · ");
  return {
    id,
    plate,
    sealNumber: readString(item, ["sealNumber", "seal_number"]) ?? null,
    vehicleLabel: brandModelColor || (unidentified ? "Não identificado" : "Sem dados do veículo"),
    auctionEventName: event ? readString(event, ["name"]) ?? null : null,
    enteredAt,
    daysInYard: days !== null && Number.isFinite(days) ? days : null,
    originAuthority: readString(item, ["originAuthority", "origin_authority"]) ?? "",
    statusLabel: readString(item, ["statusLabel", "status_label"]) ?? "",
    sectorUop: sectorUop || null,
  };
}

export function adaptAuctionReleasedList(response: unknown, nowMs: number): { items: AuctionReleasedRow[]; total: number } {
  const payload = readRecord(response);
  const items = (readArray(payload?.items) ?? [])
    .map((raw) => adaptAuctionReleasedRow(raw, nowMs))
    .filter((row): row is AuctionReleasedRow => Boolean(row));
  const pagination = readRecord(payload?.pagination);
  return { items, total: readCount(pagination, "total") ?? readCount(payload, "total") ?? items.length };
}

// Motivos da lista de aptos, em linguagem de operação. Motivo novo do servidor manda abrir o dossiê, nunca "pode".
const REASON_LABELS: Readonly<Record<string, string>> = {
  auction_custody_removal_charge_missing: "Falta lançar o encargo de remoção no dossiê",
  auction_custody_inspection_incomplete: "Conclua a vistoria de entrada no dossiê",
  auction_custody_yard_missing: "Vincule o veículo a um pátio no dossiê",
  auction_scope_not_public: "O perfil de custódia não permite leilão público",
  auction_owner_initial_missing: "Registre a notificação inicial ao proprietário no dossiê",
  debts_settled: "Os débitos do veículo já estão quitados",
  legacy_billed_period_unconfirmed: "Confira o período já cobrado no sistema anterior no dossiê",
  owner_notice_missing: "Falta o aviso ao proprietário",
  deadline_not_reached: "O prazo ainda não venceu",
  classification_required: "Informe a classificação do lote",
  notification_incomplete: "Os avisos ao proprietário não estão completos",
  chain_broken: "O histórico do processo precisa de conferência",
  release_in_progress: "Há uma liberação em andamento",
  theft_restriction: "Registro de furto ou roubo",
  block_restriction: "Há um bloqueio",
  judicial_case_restriction: "Há processo judicial",
  already_lotted: "Já está em outro leilão",
  lot_already_closed_in_event: "Retirado deste leilão",
  event_branch_mismatch: "É de outra filial",
  no_current_tariff: "Sem tabela de diárias em vigor",
  event_date_in_past: "A data do leilão já passou",
  active_custody_required: "Não está em guarda no pátio",
};

export function auctionReasonLabel(reason: string): string {
  return REASON_LABELS[reason] ?? "Há outra pendência: abra o dossiê";
}

export function auctionIncludeErrorMessage(reason: string | null, status?: number): string {
  switch (reason) {
    case "process_not_eligible":
      return "Nada foi incluído: um dos veículos não pode mais entrar (a situação mudou ou a dívida foi quitada).";
    case "process_already_lotted":
      return "Nada foi incluído: um dos veículos já entrou em outro leilão.";
    case "lot_already_closed_in_event":
      return "Nada foi incluído: um dos veículos já foi retirado deste leilão.";
    case "event_not_draft":
      return "Nada foi incluído: este leilão não aceita mais veículos.";
    case "event_cancelled":
      return "Nada foi incluído: este leilão foi cancelado.";
    case "event_date_in_past":
      return "Nada foi incluído: a data do leilão já passou.";
    default:
      if (status === 403) return "Nada foi incluído: o seu acesso não permite incluir veículos.";
      if (status === 404) return "Nada foi incluído: o leilão ou um dos veículos não foi encontrado.";
      if (status === 409) return "Nada foi incluído: outra pessoa mexeu nestes veículos. A lista foi atualizada.";
      return "Não foi possível confirmar a inclusão. Confira a lista antes de tentar de novo.";
  }
}

function adaptEligibleVehicle(raw: unknown): EligibleVehicle | null {
  const item = readRecord(raw);
  const processId = readString(item, ["process_id", "processId"]);
  if (!item || !processId) return null;
  const alerts = (readArray(item.restriction_alerts) ?? []).map((entry) => {
    const alert = readRecord(entry);
    return { type: readString(alert, ["type"]) ?? "", label: readString(alert, ["label"]) ?? readString(alert, ["type"]) ?? "" };
  });
  return {
    processId,
    label: readString(item, ["vehicle_label"]) ?? null,
    plate: readString(item, ["plate"]) ?? null,
    enteredAt: readString(item, ["entered_at"]) ?? null,
    daysInYard: readCount(item, "days_in_yard") ?? 0,
    alerts,
    // Fail-closed: só entra quem o servidor disse que pode.
    eligible: item.eligible === true,
    reasons: (readArray(item.reasons) ?? []).filter((reason): reason is string => typeof reason === "string"),
    balance: readString(item, ["balance"]) ?? null,
  };
}

export function adaptEligibleList(response: unknown): { items: EligibleVehicle[]; total: number } {
  const payload = readRecord(response);
  const items = (readArray(payload?.items) ?? []).map(adaptEligibleVehicle).filter((item): item is EligibleVehicle => Boolean(item));
  return { items, total: readCount(payload, "total") ?? items.length };
}
