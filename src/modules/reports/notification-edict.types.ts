import type { NotificationChannel, NotificationStatus } from "../impound/impound.notifications.types.js";

// B-LEG-M13-05a — "edital mensal e documento" (leitura PURA: nenhuma escrita de estado).
// Relatório com dois braços fundidos sob as MESMAS filtragem/ordenação/paginação:
//   - "vivo"    → notificações COMPLEMENTARY_EDICT das notificações de custódia (competência do mês);
//   - "histórico" → registros históricos (HistoricalRecord) do sistema antigo, exceto os já promovidos
//                   a processo vivo (anti-duplicação via HistoricalLink `promoted_to_work`).
// Kind fixo do braço vivo: o edital é SEMPRE COMPLEMENTARY_EDICT (nunca um kind arbitrário).

export const NOTIFICATION_EDICT_KIND = "COMPLEMENTARY_EDICT" as const;

// Status EXATOS de notificação (validados na APP, sem CHECK no banco) — espelha NOTIFICATION_STATUSES;
// o filtro opcional do relatório só aceita este conjunto fechado (desconhecido ⇒ 400).
export const NOTIFICATION_EDICT_STATUSES = ["DUE", "ISSUED", "WAIVED", "FAILED"] as const;
export type NotificationEdictStatus = (typeof NOTIFICATION_EDICT_STATUSES)[number];

// Filtros de QUERY (surface HTTP). `branchId`/`yardId` são exclusivos do console ERP; o portal
// usa a autoridade (unitIds) resolvida da credencial e NUNCA aceita branch/yard do cliente.
export type NotificationEdictFilters = {
  readonly month: string; // competência civil "YYYY-MM" ancorada no fuso da organização
  readonly status?: NotificationEdictStatus;
  readonly branchId?: string;
  readonly yardId?: string;
};

// Query interna já resolvida (validador + escopo fail-closed do ator). O intervalo [from, toExclusive)
// é a janela do MÊS CIVIL no fuso da organização — semiaberto, sem o bug do fim-inclusivo .999.
export type NotificationEdictQuery = {
  readonly tenantId: string;
  readonly month: string; // competência "YYYY-MM" (eco no resultado; o repositório usa só [from, toExclusive))
  readonly kind: typeof NOTIFICATION_EDICT_KIND;
  readonly from: Date;
  readonly toExclusive: Date;
  // ERP: para notificações vivas, o fuso do pátio de entrada tem precedência sobre a janela da organização.
  readonly useProcessTimezone?: true;
  readonly status?: NotificationEdictStatus;
  // Escopo fail-closed: AUSENTE = org-wide; presente e VAZIO = conjunto vazio.
  readonly allowedBranchIds?: readonly string[];
  readonly allowedYardIds?: readonly string[];
  // Portal: authority_unit_id da credencial (resolve a subárvore autorizada). Ausente no ERP.
  readonly unitIds?: readonly string[];
  readonly limit: number;
  readonly offset: number;
};

// Linha interna FUNDIDA (vivo + histórico) antes do allowlist. Os braços NÃO se distinguem na
// superfície (mesmas 11 colunas), mas `arm`/`processId` ficam aqui p/ teste e depuração:
//   - vivo:      processId = id do processo de custódia; histório → processId = null (não há processo vivo).
//   - status/channel do histórico são SUBSTITUTOS ("DUE"/"EDICT") — o histórico só guarda data de negócio.
export type NotificationEdictRow = {
  readonly arm: "vivo" | "historico";
  readonly processId: string | null;
  readonly drv: string | null;
  readonly ownerName: string | null;
  readonly creditorName: string | null; // null no braço histórico (limitação documentada)
  readonly plate: string | null;
  readonly chassis: string | null;
  readonly brand: string | null;
  readonly model: string | null;
  readonly color: string | null;
  readonly dueAt: Date; // vivo: pn.due_at; histórico: business_date
  readonly status: NotificationStatus;
  readonly channel: NotificationChannel | null; // null no vivo ainda não emitido (DUE/WAIVED) — histórico é sempre "EDICT"
};

export type NotificationEdictDataset = {
  readonly rows: readonly NotificationEdictRow[];
  readonly total: number; // contagem do conjunto FUNDIDO, ANTES da paginação
};

// DTO allowlist (11 colunas + rótulos). NUNCA: tenant_id, processId, CPF/CNPJ, renavam, endereço,
// storage key/token, kind do braço interno, nem qualquer PII além do necessário para o edital.
export type NotificationEdictItem = {
  readonly drv: string | null;
  readonly ownerName: string | null;
  readonly creditorName: string | null;
  readonly plate: string | null;
  readonly chassis: string | null;
  readonly brand: string | null;
  readonly model: string | null;
  readonly color: string | null;
  readonly dueAt: Date;
  readonly status: NotificationStatus;
  readonly statusLabel: string;
  readonly channel: NotificationChannel | null;
  readonly channelLabel: string | null;
};

// Resultado da leitura (lista JSON e documento compartilham as MESMAS linhas em memória).
export type NotificationEdictResult = {
  readonly items: readonly NotificationEdictItem[];
  readonly total: number;
  readonly month: string;
  readonly limit: number;
  readonly offset: number;
};