// B-LEG-M01-02 — colunas opcionais lembradas POR USUÁRIO (substitui o "Informações Adicionais" de 2 conjuntos fixos do
// sistema antigo). v1 no navegador, no molde de `modules/appearance/appearance.storage.ts`: uma chave por ORGANIZAÇÃO e
// USUÁRIO (`techsol.colunas.<tenantId>.<userId>`), valor `{ "<tela>": ["coluna", ...] }` com as colunas VISÍVEIS.
// Todo acesso ao localStorage fica em try/catch (aba anônima, cota cheia ou SSR não derrubam a tela) e há cópia em
// memória para a escolha valer na sessão quando o navegador recusa gravar.
// §2.8: os identificadores entram só como chave local; nenhum deles é renderizado.

export const COLUMN_PREFS_STORAGE_PREFIX = "techsol.colunas";

const SCREEN_KEY_PATTERN = /^[a-z0-9][a-z0-9-]{0,39}$/;
const COLUMN_KEY_PATTERN = /^[A-Za-z0-9][A-Za-z0-9_-]{0,39}$/;

export type ColumnPrefs = Readonly<Record<string, readonly string[]>>;

export type ColumnOption = {
  readonly key: string;
  readonly label: string;
  // Coluna que nunca some (ex.: identificação e ações): não aparece no seletor.
  readonly locked?: boolean;
};

/** Sem organização ou sem usuário não há chave: nada é gravado e a tela fica no padrão. */
export function columnPrefsStorageKey(tenantId?: string | null, userId?: string | null): string | null {
  if (!tenantId || !userId) return null;
  return `${COLUMN_PREFS_STORAGE_PREFIX}.${tenantId}.${userId}`;
}

/** Só pares válidos sobrevivem: tela bem-formada e lista de chaves de coluna bem-formadas. O resto é descartado. */
export function sanitizeColumnPrefs(raw: unknown): ColumnPrefs {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};
  const clean: Record<string, readonly string[]> = {};
  for (const [screen, value] of Object.entries(raw as Record<string, unknown>)) {
    if (!SCREEN_KEY_PATTERN.test(screen) || !Array.isArray(value)) continue;
    clean[screen] = [...new Set(value.filter((key): key is string => typeof key === "string" && COLUMN_KEY_PATTERN.test(key)))];
  }
  return clean;
}

const memory = new Map<string, ColumnPrefs>();

function browserStorage(): Storage | null {
  try {
    if (typeof window === "undefined" || !window.localStorage) return null;
    return window.localStorage;
  } catch {
    return null;
  }
}

export function readColumnPrefs(key: string | null): ColumnPrefs {
  if (!key) return {};
  const storage = browserStorage();
  let raw: string | null = null;
  if (storage) {
    try {
      raw = storage.getItem(key);
    } catch {
      raw = null;
    }
  }
  if (raw === null) return memory.get(key) ?? {};
  try {
    return sanitizeColumnPrefs(JSON.parse(raw));
  } catch {
    return {};
  }
}

/**
 * Colunas visíveis da tela: a escolha guardada do usuário (só chaves que a tela conhece) ou o padrão da tela. As
 * travadas entram sempre. A ordem é sempre a da tela, nunca a da lista guardada.
 */
export function resolveVisibleColumns(prefs: ColumnPrefs, screenKey: string, options: readonly ColumnOption[], defaults: readonly string[]): readonly string[] {
  const known = new Set(options.map((option) => option.key));
  const stored = Object.prototype.hasOwnProperty.call(prefs, screenKey) ? prefs[screenKey] : undefined;
  const chosen = new Set((stored ?? defaults).filter((key) => known.has(key)));
  return options.filter((option) => option.locked || chosen.has(option.key)).map((option) => option.key);
}

/**
 * Grava as colunas visíveis da tela. Devolve `true` quando ficou no navegador; `false` sem chave (sem organização ou
 * sem usuário: nada muda) ou quando o navegador recusou (a escolha vale só nesta sessão, pela cópia em memória).
 */
export function writeScreenColumns(key: string | null, screenKey: string, visible: readonly string[]): boolean {
  if (!key || !SCREEN_KEY_PATTERN.test(screenKey)) return false;
  const next: ColumnPrefs = { ...readColumnPrefs(key), [screenKey]: [...new Set(visible.filter((column) => COLUMN_KEY_PATTERN.test(column)))] };
  memory.set(key, next);
  const storage = browserStorage();
  if (!storage) return false;
  try {
    storage.setItem(key, JSON.stringify(next));
    return true;
  } catch {
    return false;
  }
}

/** Liga ou desliga uma coluna, sem nunca tirar uma travada. */
export function toggleColumn(visible: readonly string[], options: readonly ColumnOption[], columnKey: string): readonly string[] {
  const option = options.find((candidate) => candidate.key === columnKey);
  if (!option || option.locked) return visible;
  const set = new Set(visible);
  if (set.has(columnKey)) set.delete(columnKey);
  else set.add(columnKey);
  return options.filter((candidate) => candidate.locked || set.has(candidate.key)).map((candidate) => candidate.key);
}
