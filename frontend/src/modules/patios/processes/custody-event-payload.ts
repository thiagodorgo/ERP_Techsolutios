import { formatMoney, formatRefDate, getKindLabel } from "../charges/charges.adapter";
import { CHANNEL_OPTIONS, KIND_LABELS, RESULT_LABELS, STATUS_LABELS as NOTIFICATION_STATUS_LABELS } from "../notifications/notifications.adapter";
import { formatDateTime, STATUS_OPTIONS } from "./processes.adapter";

// O que a linha do tempo conta de cada evento de custódia. A lista é FECHADA: só aparece campo que tem rótulo aqui, e
// código do sistema só aparece traduzido. Campo ou código novo do servidor fica fora da tela até ganhar o seu português
// (antes caía no nome técnico, e o bloqueio saía como "Action: HOLD"). Identificador e organização nunca aparecem.
export type EventPayloadEntry = { readonly label: string; readonly value: string };

type Codes = Readonly<Record<string, string>>;
type Field = { readonly label: string; readonly read: (raw: unknown) => string | null };

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
// Código do sistema: `palavra_com_traço`, `palavra.com.ponto` ou MAIÚSCULAS_COM_TRAÇO, sem espaço nem número de documento.
const CODE_RE = /^(?:[a-z]+(?:[_.][a-z0-9]+)+|[A-Z]+(?:_[A-Z0-9]+)+)$/;

const REASONS: Codes = {
  process_opened: "Processo aberto",
  simple_preentry_created: "Pré-entrada registrada",
  removal_reconciled: "Remoção reconciliada",
  reentry: "Retorno do veículo",
  ERROR_CORRECTION: "Correção de erro",
  CUSTODY_EXTENSION: "Prorrogação da custódia",
  NEW_REMOVAL: "Nova remoção",
  metadata_corrected: "Correção de cadastro",
  entry_date_corrected: "Correção da data de entrada",
  settlement_reversal: "Quitação estornada",
  release_started: "Liberação iniciada",
  release_authority_revoked: "Autorização da saída desfeita",
  released_for_repair: "Saída para reparo",
  returned_from_repair: "Retorno do reparo",
  settled_before_auction: "Débitos quitados antes do leilão",
  auction_eligible: "Prazo para leilão cumprido",
  auction_pickup: "Retirada pelo arrematante",
  unrecoverable_direct: "Veículo irrecuperável",
  two_strikes_scrap: "Sucata depois de dois leilões sem venda",
  reclaimed_before_sale: "Retomado antes da venda",
  deserted_after_lot: "Leilão sem lance",
  default_reintegrated: "Arrematante não pagou",
};

const EVENTS: Codes = {
  due: "Notificação devida",
  issued: "Notificação emitida",
  waived: "Notificação dispensada",
  dispatched: "Envio registrado",
  returned: "Retorno do envio registrado",
  dispatch_voided: "Envio anulado",
  presented: "Veículo reapresentado",
  due_at_corrected: "Prazo de reapresentação corrigido",
  voided: "Reapresentação anulada",
};

const STAGES: Codes = { ENTRY: "Entrada", EXIT: "Saída", DOCUMENTS: "Documentos", REPAIRS: "Reparos" };
const POSITIONS: Codes = {
  FRONT: "Frente", REAR: "Traseira", LEFT: "Lateral esquerda", RIGHT: "Lateral direita", ROOF: "Teto", DASH_PANEL: "Painel",
  ENGINE: "Compartimento do motor", CHASSIS_ID: "Identificação do chassi", ODOMETER: "Hodômetro", INNER_OBJECTS: "Objetos no interior",
  DAMAGES: "Avarias", RELEASE_DOCUMENT: "Documento de liberação",
};

const code = (labels: Codes) => (raw: unknown): string | null => (typeof raw === "string" && Object.hasOwn(labels, raw) ? labels[raw]! : null);
const filled = (raw: unknown): string | null => (typeof raw === "string" && raw.trim() ? raw.trim() : null);
/** Texto digitado por uma pessoa: vai como está. Identificador e código que ninguém traduziu ficam de fora. */
const text = (raw: unknown): string | null => {
  const value = filled(raw);
  return value && !UUID_RE.test(value) && !CODE_RE.test(value) ? value : null;
};
const number = (raw: unknown): string | null => (typeof raw === "number" ? raw.toLocaleString("pt-BR") : text(raw));
const money = (raw: unknown): string | null => {
  const value = typeof raw === "number" ? String(raw) : filled(raw);
  return value && Number.isFinite(Number(value)) ? formatMoney(value) : null;
};
const instant = (raw: unknown): string | null => (filled(raw) && !Number.isNaN(Date.parse(raw as string)) ? formatDateTime(raw as string) : null);
const day = (raw: unknown): string | null => (filled(raw) && /^\d{4}-\d{2}-\d{2}/.test((raw as string).trim()) ? formatRefDate(raw as string) : null);
const status = (raw: unknown): string | null => STATUS_OPTIONS.find((option) => option.value === raw)?.label ?? text(raw);
const channel = (raw: unknown): string | null => CHANNEL_OPTIONS.find((option) => option.value === raw)?.label ?? null;
const kind = (raw: unknown): string | null =>
  code({ ...KIND_LABELS, service_order_linked: "OS vinculada" })(raw) ?? (["REMOVAL", "DAILY", "ADDITIONAL", "ADJUSTMENT"].includes(String(raw)) ? getKindLabel(String(raw)) : null);
const position = (raw: unknown): string | null => {
  const numbered = typeof raw === "string" ? /^(?:PHOTO|ADDITIONAL)_(\d{2})$/.exec(raw) : null;
  return numbered ? `Foto ${Number(numbered[1])}` : code(POSITIONS)(raw);
};

const FIELDS: Readonly<Record<string, Field>> = {
  action: { label: "Ato", read: code({ HOLD: "Bloqueio registrado", HOLD_RELEASE: "Bloqueio levantado" }) },
  event: { label: "Ocorrência", read: code(EVENTS) },
  phase: { label: "Etapa", read: code({ started: "Saída para o outro pátio", received: "Chegada confirmada", cancelled: "Troca cancelada", CLAIM: "Saldo entregue ao proprietário", FUNSET_REVERSION: "Saldo recolhido ao fundo de trânsito" }) },
  from: { label: "De", read: status },
  to: { label: "Para", read: status },
  reason: { label: "Fundamento", read: (raw) => code(REASONS)(raw) ?? text(raw) },
  correctionReason: { label: "Motivo da correção", read: text },
  documentReference: { label: "Documento", read: text },
  authorityApprovalRef: { label: "Documento da autorização", read: text },
  kind: { label: "Registro", read: kind },
  source: { label: "Origem", read: code({ RECEPTION_WEB: "Recepção", legacy: "Sistema antigo" }) },
  origin: { label: "Origem", read: code({ online: "Pagamento pela internet" }) },
  legacy_event_type: { label: "Registro do sistema antigo", read: code({ ENTRY: "Entrada", EXIT: "Saída", SALE: "Venda em leilão" }) },
  status: { label: "Situação", read: code(NOTIFICATION_STATUS_LABELS) },
  channel: { label: "Canal", read: channel },
  result: { label: "Resultado", read: code(RESULT_LABELS) },
  dispatchSeq: { label: "Envio", read: number },
  dueAt: { label: "Prazo", read: instant },
  sentAt: { label: "Enviada em", read: instant },
  returnedAt: { label: "Retorno em", read: instant },
  presentedAt: { label: "Reapresentado em", read: instant },
  enteredAt: { label: "Entrada", read: instant },
  previousEnteredAt: { label: "Entrada anterior", read: instant },
  releasedAt: { label: "Saída", read: instant },
  chargingEffect: { label: "Cobrança", read: code({ none: "Sem mudança" }) },
  hasNote: { label: "Observação", read: (raw) => (raw === true ? "Registrada" : null) },
  stage: { label: "Momento da foto", read: code(STAGES) },
  position: { label: "Foto", read: position },
  sealNumber: { label: "Lacre", read: text },
  periodSeq: { label: "Diária", read: number },
  refDate: { label: "Referência", read: day },
  quantity: { label: "Quantidade", read: number },
  unitAmount: { label: "Valor unitário", read: money },
  totalAmount: { label: "Valor total", read: money },
  amount: { label: "Valor", read: money },
  settledTotal: { label: "Total quitado", read: money },
  reopenedCount: { label: "Cobranças reabertas", read: number },
  round: { label: "Rodada", read: number },
  soldRound: { label: "Rodada da venda", read: number },
  outcome: { label: "Desfecho", read: code({ DESERTED: "Leilão deserto", SOLD: "Arrematado", NO_PAYMENT: "Arrematante inadimplente" }) },
  edictRef: { label: "Edital", read: text },
  noteRef: { label: "Nota de arrematação", read: text },
  businessDays: { label: "Dias úteis", read: number },
  soldAmount: { label: "Valor da arrematação", read: money },
  hammer: { label: "Valor da arrematação", read: money },
  ownerBalance: { label: "Saldo do proprietário", read: money },
  previousVersion: { label: "Versão anterior", read: number },
  version: { label: "Versão", read: number },
};

export function describeEventPayload(payload: Record<string, unknown> | null | undefined): EventPayloadEntry[] {
  if (!payload || typeof payload !== "object") return [];
  return Object.entries(payload).flatMap(([key, raw]) => {
    const field = Object.hasOwn(FIELDS, key) ? FIELDS[key]! : null;
    const value = field?.read(raw) ?? null;
    return field && value ? [{ label: field.label, value }] : [];
  });
}
