import type { AuditEventView } from "./audit-events.types";

// PR-C TELAS PADRONIZADAS — camada de APRESENTAÇÃO da trilha de auditoria (sc_audit).
// Traduz as `action` REAIS do backend (taxonomia auditada em src/**: auth.*, user.*, work_order.*, …)
// para rótulos PT-BR de negócio com dot semântico, agrupa os eventos por dia (America/Sao_Paulo)
// e deriva os KPIs SOMENTE dos eventos carregados (D-007 — nada fabricado aqui).
// Ação fora do dicionário → rótulo genérico honesto ("Atividade registrada no sistema"),
// NUNCA a string técnica crua na UI (§3/§11.2); o CSV exportado preserva a action original.

const DOT = {
  green: "var(--tela-ok-vivo)",
  blue: "var(--tela-info)",
  amber: "var(--tela-aviso-vivo)",
  red: "var(--tela-perigo-marca)",
  slate: "var(--tela-texto-3)",
  purple: "var(--tela-roxo)",
} as const;

export type AuditActionMeta = { readonly label: string; readonly dot: string };

// ── Dicionário exato (actions confirmadas no backend) ─────────────────────────
const EXACT_ACTIONS: Record<string, AuditActionMeta> = {
  "auth.login.success": { label: "Entrou no sistema", dot: DOT.green },
  "auth.login.failed": { label: "Tentativa de acesso recusada", dot: DOT.red },
  "auth.logout": { label: "Saiu do sistema", dot: DOT.slate },
  "auth.refresh.success": { label: "Sessão renovada", dot: DOT.blue },
  "auth.refresh.failed": { label: "Falha ao renovar a sessão", dot: DOT.red },
  "auth.session.created": { label: "Sessão iniciada", dot: DOT.blue },
  "auth.session.revoked": { label: "Sessão encerrada pelo sistema", dot: DOT.amber },
  "user.created": { label: "Usuário criado", dot: DOT.blue },
  "user.updated": { label: "Perfil de usuário alterado", dot: DOT.purple },
  "user.password_reset": { label: "Senha de usuário redefinida", dot: DOT.amber },
  "user.password_reset_by_group_patio": { label: "Senha de usuário redefinida pelo pátio do grupo", dot: DOT.amber },
  "user.second_factor_reset": { label: "Verificação em duas etapas redefinida", dot: DOT.amber },
  "user.second_factor_reset_by_group_patio": { label: "Verificação em duas etapas redefinida pelo pátio do grupo", dot: DOT.amber },
  "user.access_granted": { label: "Acesso concedido a usuário", dot: DOT.purple },
  "user.access_ended_group_exit": { label: "Acesso de usuário encerrado pela saída do grupo", dot: DOT.amber },
  "user.access_ended_group_manager_revoked": { label: "Acesso de gestor do grupo encerrado", dot: DOT.amber },
  "user.session_revoke_denied": { label: "Encerramento de sessão recusado", dot: DOT.red },
  "user_permission_grant.upserted": { label: "Permissão de usuário alterada", dot: DOT.purple },
  "user_permission_grant.revoked": { label: "Permissão de usuário removida", dot: DOT.amber },
  "auth.password.sessions_revoked": { label: "Sessões encerradas pela troca de senha", dot: DOT.amber },
  "auth.invitation.issued": { label: "Convite de acesso enviado", dot: DOT.blue },
  "auth.invitation.accepted": { label: "Convite de acesso aceito", dot: DOT.green },
  "auth.mfa.activated": { label: "Verificação em duas etapas ativada", dot: DOT.green },
  "auth.login.second_factor_required": { label: "Segunda etapa de acesso pedida", dot: DOT.blue },
  "evidence.upload.accepted": { label: "Evidência recebida", dot: DOT.blue },
  "evidence.upload.stored": { label: "Evidência armazenada", dot: DOT.green },
  "evidence.upload.rejected": { label: "Evidência recusada", dot: DOT.red },
  "evidence.upload.scan_failed": { label: "Falha na verificação de evidência", dot: DOT.amber },
  "field_dispatch.created": { label: "Despacho de campo criado", dot: DOT.blue },
  "field_dispatch.reassigned": { label: "Despacho reatribuído", dot: DOT.amber },
  "work_order.invoiced": { label: "Ordem de serviço faturada", dot: DOT.green },
  "approval.requested": { label: "Aprovação solicitada", dot: DOT.amber },
  "team.member_added": { label: "Integrante adicionado à equipe", dot: DOT.blue },
  "team.member_removed": { label: "Integrante removido da equipe", dot: DOT.amber },
  "tenant_setting.upserted": { label: "Configuração da organização alterada", dot: DOT.purple },
  // Pátio, liberação, cobrança e caixa: a varredura de `tests/auditoria-patio-rotulos.test.tsx` cobra rótulo para toda ação nova.
  "permission.denied": { label: "Acesso recusado por falta de permissão", dot: DOT.red },
  "impound.created": { label: "Processo de pátio criado", dot: DOT.blue },
  "impound.preentry.created": { label: "Pré-entrada registrada", dot: DOT.blue },
  "impound.updated": { label: "Dados do processo corrigidos", dot: DOT.slate },
  "impound.transitioned": { label: "Situação do veículo alterada", dot: DOT.purple },
  "impound.custody_event.appended": { label: "Evento de custódia registrado", dot: DOT.blue },
  "impound.reception_pending": { label: "Recebimento com pendência registrado", dot: DOT.amber },
  "impound.reception_documents_confirmed": { label: "Documentos da chegada conferidos", dot: DOT.green },
  "impound.checklist_run.linked": { label: "Vistoria ligada ao processo", dot: DOT.blue },
  "impound.yard_checklist_run.created": { label: "Vistoria do pátio iniciada", dot: DOT.blue },
  "impound.inspection.saved": { label: "Vistoria de chegada salva", dot: DOT.slate },
  "impound.inspection.completed": { label: "Vistoria de chegada concluída", dot: DOT.green },
  "impound.inspection.corrected": { label: "Vistoria de chegada corrigida", dot: DOT.amber },
  "impound.inspection.photo_added": { label: "Foto incluída na vistoria", dot: DOT.blue },
  "impound.inspection.photo_invalidated": { label: "Foto da vistoria anulada", dot: DOT.amber },
  "impound.legacy_inspection_confirmed": { label: "Vistoria do sistema antigo conferida", dot: DOT.green },
  "impound.spot_assigned": { label: "Vaga alocada ao veículo", dot: DOT.blue },
  "impound.spot_moved": { label: "Veículo mudado de vaga", dot: DOT.blue },
  "impound.spot_vacated": { label: "Vaga desocupada", dot: DOT.slate },
  "impound.late_entry_granted": { label: "Lançamento fora do prazo liberado", dot: DOT.amber },
  "impound.legal_restriction.created": { label: "Restrição do veículo registrada", dot: DOT.amber },
  "impound.legal_restriction.updated": { label: "Restrição do veículo alterada", dot: DOT.slate },
  "impound.legal_restriction.closed": { label: "Restrição do veículo encerrada", dot: DOT.green },
  "impound.hold.created": { label: "Bloqueio do veículo registrado", dot: DOT.red },
  "impound.hold.released": { label: "Bloqueio do veículo retirado", dot: DOT.green },
  "impound.operational_profile.updated": { label: "Dados operacionais do processo alterados", dot: DOT.slate },
  "impound.void.created": { label: "Processo de pátio anulado", dot: DOT.red },
  "impound.reentry.created": { label: "Nova entrada do veículo registrada", dot: DOT.blue },
  "impound.exit_by_court_order": { label: "Saída por ordem judicial", dot: DOT.amber },
  "impound.exit_to_other_destination": { label: "Saída para outro destino", dot: DOT.amber },
  "impound.yard_transfer.started": { label: "Transferência de pátio iniciada", dot: DOT.blue },
  "impound.yard_transfer.received": { label: "Transferência de pátio recebida", dot: DOT.green },
  "impound.yard_transfer.cancelled": { label: "Transferência de pátio cancelada", dot: DOT.red },
  "impound.document.created": { label: "Documento do processo gerado", dot: DOT.blue },
  "impound.document.version_created": { label: "Nova versão de documento gerada", dot: DOT.blue },
  "impound.document.printed": { label: "Documento do processo impresso", dot: DOT.slate },
  "impound.document.auction_release_term.created": { label: "Termo de liberação de leilão gerado", dot: DOT.blue },
  "impound.document.commitment_term.access": { label: "Termo de compromisso consultado", dot: DOT.slate },
  "impound.received_document.created": { label: "Ofício recebido registrado", dot: DOT.blue },
  "impound.received_document.voided": { label: "Ofício recebido anulado", dot: DOT.amber },
  "impound.notification.issued": { label: "Notificação emitida", dot: DOT.blue },
  "impound.notification.registered_performed": { label: "Notificação registrada como cumprida", dot: DOT.green },
  "impound.notification.waived": { label: "Notificação dispensada", dot: DOT.amber },
  "impound.notification.dispatched": { label: "Notificação enviada", dot: DOT.blue },
  "impound.notification.returned": { label: "Retorno de notificação registrado", dot: DOT.slate },
  "impound.notification.dispatch_voided": { label: "Envio de notificação anulado", dot: DOT.amber },
  "impound.presentation.created": { label: "Apresentação do veículo registrada", dot: DOT.blue },
  "impound.presentation.completed": { label: "Apresentação do veículo concluída", dot: DOT.green },
  "impound.presentation.corrected": { label: "Apresentação do veículo corrigida", dot: DOT.amber },
  "impound.presentation.voided": { label: "Apresentação do veículo anulada", dot: DOT.red },
  "impound.legacy_sale_regularization.requested": { label: "Regularização de venda antiga pedida", dot: DOT.amber },
  "impound.legacy_sale_regularization.approved": { label: "Regularização de venda antiga aprovada", dot: DOT.green },
  "release.started": { label: "Liberação iniciada", dot: DOT.blue },
  "release.recipient_set": { label: "Responsável pela retirada informado", dot: DOT.blue },
  "release.transport_set": { label: "Forma de saída informada", dot: DOT.blue },
  "release.requirement_checked": { label: "Exigência da liberação conferida", dot: DOT.green },
  "release.authority_approved": { label: "Liberação autorizada", dot: DOT.green },
  "release.authority_revoked": { label: "Autorização da liberação cancelada", dot: DOT.red },
  "release.internal_approval_undone": { label: "Autorização interna desfeita", dot: DOT.amber },
  "release.consumed": { label: "Saída do veículo concluída", dot: DOT.green },
  "release.for_repair_setup": { label: "Saída para reparo preparada", dot: DOT.blue },
  "release.for_repair_started": { label: "Saída para reparo iniciada", dot: DOT.amber },
  "release.for_repair_returned": { label: "Retorno do reparo registrado", dot: DOT.green },
  "release.legacy_billed_period.registered": { label: "Período já cobrado registrado", dot: DOT.blue },
  "release.legacy_billed_period.corrected": { label: "Período já cobrado corrigido", dot: DOT.amber },
  "charging.charge.created": { label: "Débito do veículo lançado", dot: DOT.blue },
  "charging.comment.created": { label: "Comentário de cobrança registrado", dot: DOT.slate },
  "charging.entry_composition.registered": { label: "Débitos da entrada lançados", dot: DOT.blue },
  "charging.entry_exemption.registered": { label: "Isenção da entrada registrada", dot: DOT.amber },
  "charging.removal.created": { label: "Cobrança de remoção lançada", dot: DOT.blue },
  "charging.removal.exit_adjustment.created": { label: "Ajuste da remoção na saída lançado", dot: DOT.amber },
  "charging.removal_tariff.tie_break": { label: "Tarifa de remoção escolhida entre iguais", dot: DOT.slate },
  "charging.settled": { label: "Débitos do veículo quitados", dot: DOT.green },
  "charging.settlement_reversed": { label: "Quitação do veículo estornada", dot: DOT.red },
  "charging.settlement_receipt.list": { label: "Recibos do veículo consultados", dot: DOT.slate },
  "charging.settlement_receipt.read": { label: "Recibo de quitação aberto", dot: DOT.slate },
  "charging.settlement_receipt.logo_read": { label: "Logotipo do recibo aberto", dot: DOT.slate },
  "charging.statement.projected": { label: "Guia de débitos consultada", dot: DOT.slate },
  "financial_cash_session.opened": { label: "Caixa aberto", dot: DOT.blue },
  "financial_cash_session.closed": { label: "Caixa fechado", dot: DOT.slate },
  "financial_cash_session.difference_reviewed": { label: "Diferença de caixa conferida", dot: DOT.green },
  "cash_in.registered": { label: "Entrada de caixa registrada", dot: DOT.green },
  "cash_in.reversed": { label: "Entrada de caixa estornada", dot: DOT.red },
  "cash_out.reversed": { label: "Saída de caixa estornada", dot: DOT.red },
  "cash_out.finance_reversed": { label: "Saída de caixa estornada pelo financeiro", dot: DOT.red },
  "financial_entry.created": { label: "Lançamento financeiro registrado", dot: DOT.blue },
  "financial_entry.updated": { label: "Lançamento financeiro alterado", dot: DOT.slate },
  "financial_entry.deleted": { label: "Lançamento financeiro excluído", dot: DOT.red },
  "financial_entry.reversed": { label: "Lançamento financeiro estornado", dot: DOT.red },
  "financial_entry.title_settled": { label: "Baixa de conta registrada", dot: DOT.green },
  "financial_entry.reconciled": { label: "Lançamento conciliado com o banco", dot: DOT.green },
  "financial_entry.unreconciled": { label: "Conciliação desfeita", dot: DOT.amber },
  "financial_settlement_batch.created": { label: "Baixa de várias contas registrada", dot: DOT.green },
  "financial_title.created": { label: "Conta a pagar ou a receber criada", dot: DOT.blue },
  "financial_title.updated": { label: "Conta a pagar ou a receber alterada", dot: DOT.slate },
  "financial_title.deleted": { label: "Conta a pagar ou a receber excluída", dot: DOT.red },
  "financial_title.status_changed": { label: "Situação da conta alterada", dot: DOT.purple },
  "financial_title.source_launched": { label: "Conta lançada a partir do registro de origem", dot: DOT.blue },
  "financial_title.source_retracted": { label: "Conta retirada pelo registro de origem", dot: DOT.amber },
  "financial_title_launch.created": { label: "Conta lançada com parcelas", dot: DOT.blue },
  "financial_account.yards_replaced": { label: "Pátios da conta financeira alterados", dot: DOT.purple },
  "financial_category.created": { label: "Classificação financeira criada", dot: DOT.blue },
  "financial_category.updated": { label: "Classificação financeira alterada", dot: DOT.slate },
  "financial_institution.created": { label: "Instituição financeira criada", dot: DOT.blue },
  "financial_institution.updated": { label: "Instituição financeira alterada", dot: DOT.slate },
  "financial_institution.deactivated": { label: "Instituição financeira desativada", dot: DOT.amber },
  "financial_period.closed": { label: "Mês fechado", dot: DOT.slate },
  "financial_period.reopened": { label: "Mês reaberto", dot: DOT.amber },
  "financial_yard_stamp.draft_created": { label: "Correção de pátio dos lançamentos preparada", dot: DOT.blue },
  "financial_yard_stamp.applied": { label: "Correção de pátio dos lançamentos aplicada", dot: DOT.green },
  "financial_yard_stamp.undone": { label: "Correção de pátio dos lançamentos desfeita", dot: DOT.red },
  "payout_recipient.create": { label: "Recebedor de repasse cadastrado", dot: DOT.blue },
  "payout_recipient.account_confirm": { label: "Conta de repasse confirmada", dot: DOT.green },
  "payout_rule.create": { label: "Regra de repasse criada", dot: DOT.blue },
  "payout_rule.activate": { label: "Regra de repasse em vigor", dot: DOT.green },
  "payout_share_rate.create": { label: "Percentual de repasse criado", dot: DOT.blue },
  "payout_share_rate.contract_approve": { label: "Contrato do percentual de repasse aprovado", dot: DOT.green },
  "payout_share_rate.activate": { label: "Percentual de repasse em vigor", dot: DOT.green },
  "yard_price_sheet.created": { label: "Planilha de preços do pátio criada", dot: DOT.blue },
  "yard_price_sheet_item.created": { label: "Preço incluído na planilha do pátio", dot: DOT.blue },
  "yard_price_sheet_item.updated": { label: "Preço da planilha do pátio alterado", dot: DOT.amber },
};

// ── Humanização genérica "entidade.verbo" (só entidades/verbos REAIS do backend) ──
type EntityMeta = { readonly label: string; readonly fem: boolean };

const ENTITY_LABELS: Record<string, EntityMeta> = {
  work_order: { label: "Ordem de serviço", fem: true },
  service_quote: { label: "Orçamento de serviço", fem: false },
  customer: { label: "Cliente", fem: false },
  vehicle: { label: "Veículo", fem: false },
  vehicle_identity: { label: "Identidade de veículo", fem: true },
  branch: { label: "Filial", fem: true },
  tenant: { label: "Organização", fem: true },
  team: { label: "Equipe", fem: true },
  supplier: { label: "Fornecedor", fem: false },
  tag: { label: "Etiqueta", fem: true },
  poi: { label: "Ponto de interesse", fem: false },
  service_catalog: { label: "Catálogo de serviços", fem: false },
  price_table: { label: "Tabela de preços", fem: true },
  tariff: { label: "Tarifa", fem: true },
  attachment: { label: "Anexo", fem: false },
  inventory_item: { label: "Item de estoque", fem: false },
  stock_movement: { label: "Movimentação de estoque", fem: true },
  cycle_count: { label: "Contagem de estoque", fem: true },
  financial_account: { label: "Conta financeira", fem: true },
  expense_report: { label: "Relatório de despesas", fem: false },
  expense_item: { label: "Despesa", fem: true },
  commission: { label: "Comissão", fem: true },
  fuel_log: { label: "Abastecimento", fem: false },
  fine: { label: "Multa", fem: true },
  insurance_policy: { label: "Apólice de seguro", fem: true },
  damage: { label: "Registro de dano", fem: false },
  impound: { label: "Processo de pátio", fem: false },
  yard: { label: "Pátio", fem: false },
  yard_area: { label: "Área de pátio", fem: true },
  yard_spot: { label: "Vaga de pátio", fem: true },
  release: { label: "Liberação de veículo", fem: true },
  auction: { label: "Leilão", fem: false },
  jurisdiction_profile: { label: "Perfil de jurisdição", fem: false },
  authority_credential: { label: "Credencial de autoridade", fem: true },
  telemetry: { label: "Telemetria", fem: true },
  field_location: { label: "Posição de campo", fem: true },
};

type VerbMeta = { readonly masc: string; readonly fem: string; readonly dot: string };

const VERB_LABELS: Record<string, VerbMeta> = {
  created: { masc: "criado", fem: "criada", dot: DOT.blue },
  updated: { masc: "alterado", fem: "alterada", dot: DOT.slate },
  deleted: { masc: "excluído", fem: "excluída", dot: DOT.red },
  uploaded: { masc: "enviado", fem: "enviada", dot: DOT.blue },
  cancelled: { masc: "cancelado", fem: "cancelada", dot: DOT.red },
  assigned: { masc: "atribuído", fem: "atribuída", dot: DOT.blue },
  approved: { masc: "aprovado", fem: "aprovada", dot: DOT.green },
  settled: { masc: "liquidado", fem: "liquidada", dot: DOT.green },
  reversed: { masc: "estornado", fem: "estornada", dot: DOT.red },
  opened: { masc: "aberto", fem: "aberta", dot: DOT.blue },
  closed: { masc: "encerrado", fem: "encerrada", dot: DOT.slate },
  duplicated: { masc: "duplicado", fem: "duplicada", dot: DOT.blue },
  shared: { masc: "compartilhado", fem: "compartilhada", dot: DOT.blue },
  revoked: { masc: "revogado", fem: "revogada", dot: DOT.amber },
  suspended: { masc: "suspenso", fem: "suspensa", dot: DOT.amber },
  submitted: { masc: "enviado", fem: "enviada", dot: DOT.blue },
  recorded: { masc: "registrado", fem: "registrada", dot: DOT.blue },
  ingested: { masc: "recebido", fem: "recebida", dot: DOT.slate },
};

const FALLBACK_META: AuditActionMeta = { label: "Atividade registrada no sistema", dot: DOT.slate };

/** Rótulo PT-BR + dot semântico para uma `action` real. Desconhecida → genérico honesto. */
export function auditActionMeta(action: string): AuditActionMeta {
  const exact = EXACT_ACTIONS[action];
  if (exact) return exact;

  const separator = action.lastIndexOf(".");
  if (separator > 0) {
    const entity = ENTITY_LABELS[action.slice(0, separator)];
    const verb = VERB_LABELS[action.slice(separator + 1)];
    if (entity && verb) {
      return { label: `${entity.label} ${entity.fem ? verb.fem : verb.masc}`, dot: verb.dot };
    }
  }
  return FALLBACK_META;
}

// ── KPIs derivados APENAS dos eventos carregados ──────────────────────────────
export type AuditKpis = {
  readonly total: number;
  readonly logins: number;
  readonly loginActors: number;
  readonly ended: number;
  readonly endedBySystem: number;
  readonly denied: number;
  /** Só entradas e renovações recusadas; `denied` soma também as recusas por falta de permissão. */
  readonly deniedLogins: number;
};

export function computeAuditKpis(events: readonly AuditEventView[]): AuditKpis {
  let logins = 0;
  let logout = 0;
  let revoked = 0;
  let deniedLogins = 0;
  let deniedPermissions = 0;
  const loginActorSet = new Set<string>();

  for (const event of events) {
    if (event.action === "auth.login.success") {
      logins += 1;
      loginActorSet.add(event.actor);
    } else if (event.action === "auth.logout") logout += 1;
    else if (event.action === "auth.session.revoked") revoked += 1;
    else if (event.action === "auth.login.failed" || event.action === "auth.refresh.failed") deniedLogins += 1;
    else if (event.action === "permission.denied") deniedPermissions += 1;
  }

  return {
    total: events.length,
    logins,
    loginActors: loginActorSet.size,
    ended: logout + revoked,
    endedBySystem: revoked,
    denied: deniedLogins + deniedPermissions,
    deniedLogins,
  };
}

// ── Agrupamento por dia (America/Sao_Paulo) — "HOJE · 4 DE AGOSTO" etc. ───────
const DAY_KEY_FORMATTER = new Intl.DateTimeFormat("en-CA", {
  timeZone: "America/Sao_Paulo",
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
});

const DAY_LABEL_FORMATTER = new Intl.DateTimeFormat("pt-BR", {
  timeZone: "America/Sao_Paulo",
  day: "numeric",
  month: "long",
});

const DAY_LABEL_YEAR_FORMATTER = new Intl.DateTimeFormat("pt-BR", {
  timeZone: "America/Sao_Paulo",
  day: "numeric",
  month: "long",
  year: "numeric",
});

const TIME_FORMATTER = new Intl.DateTimeFormat("pt-BR", {
  timeZone: "America/Sao_Paulo",
  hour: "2-digit",
  minute: "2-digit",
  hour12: false,
});

/** Hora "HH:mm" (America/Sao_Paulo) do instante ISO; sem instante → "—". */
export function formatEventTime(whenIso: string): string {
  if (!whenIso) return "—";
  const date = new Date(whenIso);
  if (Number.isNaN(date.getTime())) return "—";
  return TIME_FORMATTER.format(date);
}

export type AuditDayGroup = {
  readonly key: string;
  readonly label: string;
  readonly events: readonly AuditEventView[];
};

const NO_DATE_KEY = "sem-data";

/**
 * Agrupa os eventos (já ordenados DESC pelo adapter) por dia-calendário de São Paulo,
 * preservando a ordem. Rótulos: "HOJE · 4 DE AGOSTO" / "ONTEM · 3 DE AGOSTO" / "1 DE AGOSTO"
 * (ano incluído quando difere do ano corrente). Evento sem instante → "DATA NÃO REGISTRADA".
 */
export function groupAuditEventsByDay(events: readonly AuditEventView[], now: Date = new Date()): AuditDayGroup[] {
  const todayKey = DAY_KEY_FORMATTER.format(now);
  const yesterdayKey = DAY_KEY_FORMATTER.format(new Date(now.getTime() - 86_400_000));
  const currentYear = todayKey.slice(0, 4);

  const groups: { key: string; label: string; events: AuditEventView[] }[] = [];
  const byKey = new Map<string, { key: string; label: string; events: AuditEventView[] }>();

  for (const event of events) {
    const date = event.whenIso ? new Date(event.whenIso) : null;
    const valid = date && !Number.isNaN(date.getTime()) ? date : null;
    const key = valid ? DAY_KEY_FORMATTER.format(valid) : NO_DATE_KEY;

    let group = byKey.get(key);
    if (!group) {
      let label = "DATA NÃO REGISTRADA";
      if (valid) {
        const base = key.startsWith(currentYear) ? DAY_LABEL_FORMATTER.format(valid) : DAY_LABEL_YEAR_FORMATTER.format(valid);
        const prefix = key === todayKey ? "HOJE · " : key === yesterdayKey ? "ONTEM · " : "";
        label = `${prefix}${base.toLocaleUpperCase("pt-BR")}`;
      }
      group = { key, label, events: [] };
      byKey.set(key, group);
      groups.push(group);
    }
    group.events.push(event);
  }

  return groups;
}

// ── Apresentação do ator (§2.8: o DTO só traz o id opaco — NUNCA UUID cru na UI) ──
// Mesma paleta rotativa do design (InitialsAvatar); a cor é determinística por ATOR,
// então o mesmo usuário mantém a mesma cor mesmo sem o nome (degradação declarada:
// o backend não expõe nome/e-mail do ator no DTO de auditoria — P-AUD-ACTOR-NAME).
const ACTOR_PALETTE: readonly (readonly [string, string])[] = [
  ["var(--tela-info-fundo)", "var(--tela-info)"],
  ["var(--tela-ok-fundo)", "var(--tela-ok)"],
  ["var(--tela-roxo-fundo)", "var(--tela-roxo)"],
  ["var(--tela-aviso-fundo)", "var(--tela-aviso)"],
  ["var(--tela-ceu-fundo)", "var(--tela-ceu)"],
];

export type AuditActorPresentation = {
  readonly name: string;
  readonly isSystem: boolean;
  readonly bg: string;
  readonly fg: string;
};

export function auditActorPresentation(actor: string, actorName?: string): AuditActorPresentation {
  if (actor === "Sistema") {
    return { name: "Sistema", isSystem: true, bg: "var(--tela-neutro-fundo)", fg: "var(--tela-texto-2)" };
  }
  let sum = 0;
  for (let index = 0; index < actor.length; index += 1) {
    sum = (sum + actor.charCodeAt(index)) % ACTOR_PALETTE.length;
  }
  const [bg, fg] = ACTOR_PALETTE[sum];
  return { name: actorName ?? "Usuário", isSystem: false, bg, fg };
}
