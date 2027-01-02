// Caixas móveis: a posição escolhida fica no navegador, uma chave por ORGANIZAÇÃO e USUÁRIO.
// Só geometria é gravada. Armazenamento bloqueado, valor corrompido ou sem usuário: vale o padrão.

export const BOXES_STORAGE_PREFIX = "erp.mapa.caixas.v1";

export type StoredBox = {
  readonly ax?: "l" | "r";
  readonly ay?: "t" | "b";
  readonly x?: number;
  readonly y?: number;
  readonly aberta?: boolean;
  readonly min?: boolean;
  readonly z?: number;
  readonly movida?: boolean;
};
export type StoredBoxes = Readonly<Record<string, StoredBox>>;

export function boxesStorageKey(tenantId?: string | null, userId?: string | null): string | null {
  if (!tenantId || !userId) return null;
  return `${BOXES_STORAGE_PREFIX}.${tenantId}.${userId}`;
}

const finite = (value: unknown): value is number => typeof value === "number" && Number.isFinite(value);

export function sanitizeBoxes(raw: unknown, ids: readonly string[]): StoredBoxes {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};
  const clean: Record<string, StoredBox> = {};
  for (const id of ids) {
    const value = (raw as Record<string, unknown>)[id];
    if (!value || typeof value !== "object") continue;
    const box = value as Record<string, unknown>;
    const placed = (box.ax === "l" || box.ax === "r") && (box.ay === "t" || box.ay === "b") && finite(box.x) && finite(box.y);
    clean[id] = {
      ...(placed ? { ax: box.ax as "l" | "r", ay: box.ay as "t" | "b", x: box.x as number, y: box.y as number } : {}),
      ...(typeof box.aberta === "boolean" ? { aberta: box.aberta } : {}),
      ...(typeof box.min === "boolean" ? { min: box.min } : {}),
      ...(finite(box.z) ? { z: box.z } : {}),
      ...(typeof box.movida === "boolean" ? { movida: box.movida } : {}),
    };
  }
  return clean;
}

function browserStorage(): Storage | null {
  try {
    return typeof window === "undefined" || !window.localStorage ? null : window.localStorage;
  } catch {
    return null;
  }
}

export function readStoredBoxes(key: string | null, ids: readonly string[]): StoredBoxes {
  if (!key) return {};
  try {
    const raw = browserStorage()?.getItem(key);
    return raw ? sanitizeBoxes(JSON.parse(raw), ids) : {};
  } catch {
    return {};
  }
}

export function writeStoredBoxes(key: string | null, boxes: StoredBoxes): void {
  if (!key) return;
  try {
    browserStorage()?.setItem(key, JSON.stringify(boxes));
  } catch {
    // Sem armazenamento: a escolha vale só nesta tela.
  }
}

export function clearStoredBoxes(key: string | null): void {
  if (!key) return;
  try {
    browserStorage()?.removeItem(key);
  } catch {
    // idem
  }
}
