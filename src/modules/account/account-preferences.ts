// B-CONFIGURACOES-USUARIO (F1) — preferências pessoais da conta, guardadas em `User.ui_preferences`, chave `account`.
// Sem migração. Lista fechada: chave desconhecida ou valor fora da lista dá 422 e nada muda (CA-01).

import { NOTIFICATION_TYPES } from "../notifications/notification.types.js";
import { isNicknameAllowed, normalizeNickname } from "./nickname.rules.js";

export const ACCOUNT_COLOR_SCHEMES = ["grafite", "branca", "preta", "azul", "escuro", "contraste"] as const;
export const ACCOUNT_SIDEBAR_STARTS = ["open", "collapsed"] as const;
export const ACCOUNT_PAGE_SIZES = [20, 50, 100] as const;
export const ACCOUNT_LANGUAGES = ["pt-BR", "es", "en"] as const;
export const ACCOUNT_LIST_DENSITIES = ["compact", "comfortable"] as const;
export const ACCOUNT_TEXT_SIZES = ["default", "large"] as const;
export const ACCOUNT_PREFERENCE_KEYS = ["nickname", "colorScheme", "sidebarStart", "startPage", "pageSize", "language", "listDensity", "defaultYard", "listColumns", "mutedNotifications", "textSize"] as const;

export type AccountPreferenceKey = (typeof ACCOUNT_PREFERENCE_KEYS)[number];

// F6 (pátio padrão) — só o formato UUID entra aqui; QUEM pode ser escolhido é medido contra o alcance da pessoa
// (account.service.ts, filtro de organização + pátios visíveis). Decoração de alcance jamais concede acesso.
export const DEFAULT_YARD_SHAPE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// F6 (colunas por lista) — lista FECHADA das listas e das colunas de cada lista, espelho das chaves reais do
// frontend: patios-processos (frontend/src/modules/patios/processes/processes.list.ts:8,11-33), patios-saidas-outros
// e patios-saidas-judicial (frontend/src/modules/patios/processes/exit-queue.columns.ts:12-48), acervo-legado
// (frontend/src/modules/legacy-archive/pages/LegacyArchivePage.tsx:53 + views/legacy-archive.shared.tsx:197-204).
export const ACCOUNT_LIST_COLUMNS_REGISTRY = {
  "patios-processos": ["vehicle", "seal", "chassis", "brand", "model", "color", "vehicleType", "removalDocument", "status", "restrictions", "yard", "sectorUop", "enteredAt", "days", "releasedAt", "entryCount", "authority", "fiscal", "fiscalAmount", "actions"],
  "patios-saidas-outros": ["plate", "vehicle", "chassis", "removalDocument", "destination", "reason", "exitAt", "days", "yard"],
  "patios-saidas-judicial": ["plate", "vehicle", "chassis", "removalDocument", "courtCase", "exitAt", "days", "term"],
  "acervo-legado": ["nome", "email", "perfil", "lotacao", "situacao", "registro"],
} as const satisfies Readonly<Record<string, readonly string[]>>;

export type AccountListName = keyof typeof ACCOUNT_LIST_COLUMNS_REGISTRY;
export type AccountListColumns = Readonly<Record<string, readonly string[]>>;

/** Tamanho máximo de entradas por lista (antes da deduplicação). */
export const ACCOUNT_LIST_COLUMNS_MAX_PER_LIST = 24;

// F6 (avisos silenciados) — política fechada do plano (planos/plano-B-CONFIGURACOES-USUARIO.md:74, aplicada pela
// emenda-B-CONFIGURACOES-USUARIO-2812 item 3): SÓ estes sete assuntos podem ser silenciados. Tudo o mais
// (segurança da conta, aviso escrito pela gestão, OS não iniciada, falha de checklist, divergência, aprovação
// reprovada, dinheiro, autoridade, remoção, leilão…) NUNCA se silencia, e nenhum aviso crítico sai do sino.
export const MUTABLE_NOTIFICATION_SUBJECTS = [
  "fine.due",
  "insurance.renewal",
  "maintenance.due",
  "inventory.reorder_point",
  "approval.approved",
  "checklist_run.completed",
  "checklist_run.acknowledgement_created",
] as const;

/** Complemento fechado: todo tipo de aviso conhecido que NÃO está entre os sete silenciáveis. */
export const NEVER_MUTED_NOTIFICATION_SUBJECTS: readonly string[] = NOTIFICATION_TYPES.filter(
  (type) => !(MUTABLE_NOTIFICATION_SUBJECTS as readonly string[]).includes(type),
);

export type AccountPreferences = {
  readonly nickname?: string;
  readonly colorScheme?: (typeof ACCOUNT_COLOR_SCHEMES)[number];
  readonly sidebarStart?: (typeof ACCOUNT_SIDEBAR_STARTS)[number];
  readonly startPage?: string;
  readonly pageSize?: (typeof ACCOUNT_PAGE_SIZES)[number];
  readonly language?: (typeof ACCOUNT_LANGUAGES)[number];
  readonly listDensity?: (typeof ACCOUNT_LIST_DENSITIES)[number];
  /** Pátio padrão (filtro inicial das telas já autorizadas); some da leitura quando o acesso é perdido. */
  readonly defaultYard?: string;
  /** Colunas visíveis por lista; nomes de lista e de coluna em lista fechada. */
  readonly listColumns?: AccountListColumns;
  /** Assuntos silenciados (só os sete mutáveis); o sino e a contagem excluem, a central preserva. */
  readonly mutedNotifications?: readonly string[];
  readonly textSize?: (typeof ACCOUNT_TEXT_SIZES)[number];
};

export type AccountPreferencesPatch = {
  /** Chaves a gravar, já validadas. */
  readonly set: AccountPreferences;
  /** Chaves a voltar ao padrão (valor `null` ou apelido vazio). */
  readonly remove: readonly AccountPreferenceKey[];
};

export class AccountError extends Error {
  constructor(
    readonly statusCode: number,
    readonly code: string,
    readonly reason: string,
    message: string,
  ) {
    super(message);
    this.name = "AccountError";
  }
}

export function invalidPreference(key: string): AccountError {
  // O nome da chave que o cliente mandou nunca volta na resposta: só o motivo.
  void key;
  return new AccountError(422, "UNPROCESSABLE_ENTITY", "invalid_preference", "Preferência inválida.");
}

function invalidPreferenceValue(key: string): AccountError {
  void key;
  return new AccountError(422, "UNPROCESSABLE_ENTITY", "invalid_preference", "Preferência inválida.");
}

export function nicknameNotAllowed(): AccountError {
  return new AccountError(422, "UNPROCESSABLE_ENTITY", "nickname_not_allowed", "Escolha outro apelido.");
}

const PREFERENCE_KEY_SET: ReadonlySet<string> = new Set(ACCOUNT_PREFERENCE_KEYS);
const START_PAGE_SHAPE = /^\/(?!\/)[A-Za-z0-9/_-]{0,118}$/u;

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function oneOf<T extends string | number>(key: string, value: unknown, allowed: readonly T[]): T {
  if (typeof value !== (typeof allowed[0]) || !allowed.includes(value as T)) throw invalidPreferenceValue(key);
  return value as T;
}

/** Colunas por lista: nomes de lista e de coluna em lista FECHADA, com tamanho máximo (F6). */
function parseListColumnsValue(key: string, raw: unknown): AccountListColumns {
  if (!isPlainObject(raw)) throw invalidPreferenceValue(key);
  const result: Record<string, readonly string[]> = {};
  for (const [list, columns] of Object.entries(raw)) {
    // Object.hasOwn: nome de lista "herdado" do protótipo (__proto__, toString…) não é lista.
    if (!Object.hasOwn(ACCOUNT_LIST_COLUMNS_REGISTRY, list)) throw invalidPreferenceValue(key);
    if (!Array.isArray(columns) || columns.length > ACCOUNT_LIST_COLUMNS_MAX_PER_LIST) throw invalidPreferenceValue(key);
    const allowed: readonly string[] = ACCOUNT_LIST_COLUMNS_REGISTRY[list as AccountListName];
    const seen = new Set<string>();
    for (const column of columns) {
      if (typeof column !== "string" || !allowed.includes(column)) throw invalidPreferenceValue(key);
      seen.add(column);
    }
    result[list] = [...seen];
  }
  return result;
}

/** Avisos silenciados: só os sete assuntos mutáveis; qualquer outro (nunca-silenciável) dá 422 (F6). */
function parseMutedNotificationsValue(key: string, raw: unknown): readonly string[] {
  if (!Array.isArray(raw)) throw invalidPreferenceValue(key);
  const seen = new Set<string>();
  for (const subject of raw) {
    if (typeof subject !== "string" || !(MUTABLE_NOTIFICATION_SUBJECTS as readonly string[]).includes(subject)) throw invalidPreferenceValue(key);
    seen.add(subject);
  }
  return [...seen];
}

/** Valida o corpo do PATCH. Só entra o que está na lista; `null` devolve a chave ao padrão. */
export function parseAccountPreferencesPatch(body: unknown): AccountPreferencesPatch {
  if (!isPlainObject(body)) throw invalidPreferenceValue("body");
  const set: Record<string, unknown> = {};
  const remove: AccountPreferenceKey[] = [];

  for (const [key, raw] of Object.entries(body)) {
    if (!PREFERENCE_KEY_SET.has(key)) throw invalidPreference(key);
    const preferenceKey = key as AccountPreferenceKey;

    if (raw === null) {
      remove.push(preferenceKey);
      continue;
    }

    switch (preferenceKey) {
      case "nickname": {
        if (typeof raw !== "string") throw invalidPreferenceValue(key);
        const nickname = normalizeNickname(raw);
        // Vazio volta ao nome verdadeiro.
        if (nickname === "") {
          remove.push(preferenceKey);
          break;
        }
        // Só o formato aqui; a repetição entre pessoas é conferida com o cadastro, na gravação.
        if (!isNicknameAllowed(nickname, [])) throw nicknameNotAllowed();
        set[key] = nickname;
        break;
      }
      case "colorScheme":
        set[key] = oneOf(key, raw, ACCOUNT_COLOR_SCHEMES);
        break;
      case "sidebarStart":
        set[key] = oneOf(key, raw, ACCOUNT_SIDEBAR_STARTS);
        break;
      case "language":
        set[key] = oneOf(key, raw, ACCOUNT_LANGUAGES);
        break;
      case "listDensity":
        set[key] = oneOf(key, raw, ACCOUNT_LIST_DENSITIES);
        break;
      case "textSize":
        set[key] = oneOf(key, raw, ACCOUNT_TEXT_SIZES);
        break;
      case "pageSize":
        set[key] = oneOf(key, raw, ACCOUNT_PAGE_SIZES);
        break;
      case "startPage":
        if (typeof raw !== "string" || !START_PAGE_SHAPE.test(raw) || raw.includes("..")) throw invalidPreferenceValue(key);
        set[key] = raw;
        break;
      case "defaultYard":
        // Só o formato aqui; SE o pátio é visível para a pessoa é medido contra o alcance, na gravação e na leitura
        // (account.service.ts). Pátio de outra organização nunca passa nesse filtro.
        if (typeof raw !== "string" || !DEFAULT_YARD_SHAPE.test(raw)) throw invalidPreferenceValue(key);
        set[key] = raw;
        break;
      case "listColumns":
        set[key] = parseListColumnsValue(key, raw);
        break;
      case "mutedNotifications":
        set[key] = parseMutedNotificationsValue(key, raw);
        break;
    }
  }

  return { set: set as AccountPreferences, remove };
}

/** listColumns guardado: só listas e colunas das listas fechadas sobrevivem; o resto cai (F6). */
function storedListColumns(stored: unknown): AccountListColumns | undefined {
  if (!isPlainObject(stored)) return undefined;
  const result: Record<string, readonly string[]> = {};
  for (const [list, columns] of Object.entries(stored)) {
    if (!Object.hasOwn(ACCOUNT_LIST_COLUMNS_REGISTRY, list) || !Array.isArray(columns)) continue;
    const allowed: readonly string[] = ACCOUNT_LIST_COLUMNS_REGISTRY[list as AccountListName];
    const seen = new Set<string>();
    for (const column of columns) {
      if (typeof column === "string" && allowed.includes(column)) seen.add(column);
    }
    result[list] = [...seen].slice(0, ACCOUNT_LIST_COLUMNS_MAX_PER_LIST);
  }
  return result;
}

/** mutedNotifications guardado: só assuntos silenciáveis sobrevivem (nunca-silenciável editado à mão é ignorado) (F6). */
function storedMutedNotifications(stored: unknown): readonly string[] | undefined {
  if (!Array.isArray(stored)) return undefined;
  const seen = new Set<string>();
  for (const subject of stored) {
    if (typeof subject === "string" && (MUTABLE_NOTIFICATION_SUBJECTS as readonly string[]).includes(subject)) seen.add(subject);
  }
  return [...seen];
}

/**
 * F6 — o pátio padrão é ignorado (some da resposta) quando a pessoa não o enxerga mais; o gravado não é apagado.
 * `visibleYardIds` vem do alcance efetivo medido no servidor (account.service.ts), nunca do pedido.
 */
export function dropHiddenDefaultYard(preferences: AccountPreferences, visibleYardIds: readonly string[]): AccountPreferences {
  const { defaultYard } = preferences;
  if (defaultYard === undefined || visibleYardIds.includes(defaultYard)) return preferences;
  const rest: Record<string, unknown> = { ...preferences };
  delete rest.defaultYard;
  return rest as AccountPreferences;
}

/** Lê o que está guardado, ignorando qualquer coisa fora da lista (dado antigo ou editado à mão). */
export function accountPreferencesFrom(stored: unknown): AccountPreferences {
  if (!isPlainObject(stored)) return {};
  const result: Record<string, unknown> = {};
  const nickname = stored.nickname;
  if (typeof nickname === "string" && nickname !== "") result.nickname = nickname;
  if (typeof stored.colorScheme === "string" && (ACCOUNT_COLOR_SCHEMES as readonly string[]).includes(stored.colorScheme)) result.colorScheme = stored.colorScheme;
  if (typeof stored.sidebarStart === "string" && (ACCOUNT_SIDEBAR_STARTS as readonly string[]).includes(stored.sidebarStart)) result.sidebarStart = stored.sidebarStart;
  if (typeof stored.language === "string" && (ACCOUNT_LANGUAGES as readonly string[]).includes(stored.language)) result.language = stored.language;
  if (typeof stored.listDensity === "string" && (ACCOUNT_LIST_DENSITIES as readonly string[]).includes(stored.listDensity)) result.listDensity = stored.listDensity;
  if (typeof stored.textSize === "string" && (ACCOUNT_TEXT_SIZES as readonly string[]).includes(stored.textSize)) result.textSize = stored.textSize;
  if (typeof stored.pageSize === "number" && (ACCOUNT_PAGE_SIZES as readonly number[]).includes(stored.pageSize)) result.pageSize = stored.pageSize;
  if (typeof stored.startPage === "string" && START_PAGE_SHAPE.test(stored.startPage)) result.startPage = stored.startPage;
  if (typeof stored.defaultYard === "string" && DEFAULT_YARD_SHAPE.test(stored.defaultYard)) result.defaultYard = stored.defaultYard;
  const listColumns = storedListColumns(stored.listColumns);
  if (listColumns !== undefined) result.listColumns = listColumns;
  const mutedNotifications = storedMutedNotifications(stored.mutedNotifications);
  if (mutedNotifications !== undefined) result.mutedNotifications = mutedNotifications;
  return result as AccountPreferences;
}
