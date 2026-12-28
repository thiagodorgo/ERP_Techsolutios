// B-CONFIGURACOES-USUARIO (F1) — preferências pessoais da conta, guardadas em `User.ui_preferences`, chave `account`.
// Sem migração. Lista fechada: chave desconhecida ou valor fora da lista dá 422 e nada muda (CA-01).

import { isNicknameAllowed, normalizeNickname } from "./nickname.rules.js";

export const ACCOUNT_COLOR_SCHEMES = ["grafite", "branca", "preta", "azul"] as const;
export const ACCOUNT_SIDEBAR_STARTS = ["open", "collapsed"] as const;
export const ACCOUNT_PAGE_SIZES = [20, 50, 100] as const;
export const ACCOUNT_LANGUAGES = ["pt-BR", "es", "en"] as const;
export const ACCOUNT_LIST_DENSITIES = ["compact", "comfortable"] as const;
export const ACCOUNT_TEXT_SIZES = ["default", "large"] as const;
export const ACCOUNT_PREFERENCE_KEYS = ["nickname", "colorScheme", "sidebarStart", "startPage", "pageSize", "language", "listDensity", "textSize"] as const;

export type AccountPreferenceKey = (typeof ACCOUNT_PREFERENCE_KEYS)[number];

export type AccountPreferences = {
  readonly nickname?: string;
  readonly colorScheme?: (typeof ACCOUNT_COLOR_SCHEMES)[number];
  readonly sidebarStart?: (typeof ACCOUNT_SIDEBAR_STARTS)[number];
  readonly startPage?: string;
  readonly pageSize?: (typeof ACCOUNT_PAGE_SIZES)[number];
  readonly language?: (typeof ACCOUNT_LANGUAGES)[number];
  readonly listDensity?: (typeof ACCOUNT_LIST_DENSITIES)[number];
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

/** Valida o corpo do PATCH. Só entra o que está na lista; `null` devolve a chave ao padrão. */
export function parseAccountPreferencesPatch(body: unknown): AccountPreferencesPatch {
  if (!isPlainObject(body)) throw invalidPreferenceValue("body");
  const set: Record<string, string | number> = {};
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
    }
  }

  return { set: set as AccountPreferences, remove };
}

/** Lê o que está guardado, ignorando qualquer coisa fora da lista (dado antigo ou editado à mão). */
export function accountPreferencesFrom(stored: unknown): AccountPreferences {
  if (!isPlainObject(stored)) return {};
  const result: Record<string, string | number> = {};
  const nickname = stored.nickname;
  if (typeof nickname === "string" && nickname !== "") result.nickname = nickname;
  if (typeof stored.colorScheme === "string" && (ACCOUNT_COLOR_SCHEMES as readonly string[]).includes(stored.colorScheme)) result.colorScheme = stored.colorScheme;
  if (typeof stored.sidebarStart === "string" && (ACCOUNT_SIDEBAR_STARTS as readonly string[]).includes(stored.sidebarStart)) result.sidebarStart = stored.sidebarStart;
  if (typeof stored.language === "string" && (ACCOUNT_LANGUAGES as readonly string[]).includes(stored.language)) result.language = stored.language;
  if (typeof stored.listDensity === "string" && (ACCOUNT_LIST_DENSITIES as readonly string[]).includes(stored.listDensity)) result.listDensity = stored.listDensity;
  if (typeof stored.textSize === "string" && (ACCOUNT_TEXT_SIZES as readonly string[]).includes(stored.textSize)) result.textSize = stored.textSize;
  if (typeof stored.pageSize === "number" && (ACCOUNT_PAGE_SIZES as readonly number[]).includes(stored.pageSize)) result.pageSize = stored.pageSize;
  if (typeof stored.startPage === "string" && START_PAGE_SHAPE.test(stored.startPage)) result.startPage = stored.startPage;
  return result as AccountPreferences;
}
