import type { CashOutBody } from "./cash-page.service";
import type { CashOutKind } from "./cash-page.types";

// Envios que saíram para o servidor e ainda não têm resposta. Cada um guarda o caixa em que nasceu e a chave dele: trocar
// de caixa, recarregar ou fechar o navegador não pode esconder um pagamento em dúvida nem deixar repeti-lo com outra
// chave. Fica neste navegador, por organização e pessoa, e só sai quando o servidor decide.

export type CashAttempt = {
  readonly kind: CashOutKind;
  readonly cashSessionId: string;
  readonly yardId: string;
  readonly yardName: string;
  readonly openedBy: string;
  readonly openedAt: string;
  readonly body: CashOutBody;
};

export const attemptsKey = (tenantId: string | undefined, userId: string | undefined): string => `erp-techsolutions.caixa-envios:${tenantId ?? ""}:${userId ?? ""}`;

const TEXTS = ["kind", "cashSessionId", "yardId", "yardName", "openedBy", "openedAt"] as const;
function isAttempt(value: unknown): value is CashAttempt {
  const item = value as Partial<CashAttempt> | null;
  return !!item && TEXTS.every((key) => typeof item[key] === "string") && typeof item.body?.client_action_id === "string" && typeof item.body.amount === "string" && typeof item.body.destination === "string";
}

export function readAttempts(key: string): readonly CashAttempt[] {
  try {
    const saved: unknown = JSON.parse(window.localStorage?.getItem(key) ?? "[]");
    return Array.isArray(saved) ? saved.filter(isAttempt) : [];
  } catch {
    return [];
  }
}

function write(key: string, attempts: readonly CashAttempt[]): void {
  try {
    if (attempts.length > 0) window.localStorage?.setItem(key, JSON.stringify(attempts));
    else window.localStorage?.removeItem(key);
  } catch {
    // Sem lugar para guardar, o reenvio vale enquanto a janela estiver aberta.
  }
}
const without = (key: string, actionId: string) => readAttempts(key).filter((item) => item.body.client_action_id !== actionId);
export const keepAttempt = (key: string, attempt: CashAttempt): void => write(key, [...without(key, attempt.body.client_action_id), attempt]);
export const dropAttempt = (key: string, actionId: string): void => write(key, without(key, actionId));
