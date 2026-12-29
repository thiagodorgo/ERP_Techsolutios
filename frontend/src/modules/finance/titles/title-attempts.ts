import type { CreateFinancialTitlePayload, CreateInstallmentsPayload } from "./financial-titles.types";

// B-LEG-M04-07 (07c, G-01) — conta a pagar que saiu para o servidor e ainda não tem resposta. Fica neste navegador, por
// organização e pessoa (como em `patios/cash/cash-attempts.ts` e na baixa agrupada): fechar a janela não pode esconder um
// envio em dúvida nem deixar repeti-lo com outra chave. Guarda o corpo inteiro, porque só o MESMO corpo com a MESMA chave
// faz o servidor devolver a conta que já existe. Só sai quando o servidor decide.

export type TitleAttempt =
  | { readonly kind: "single"; readonly body: CreateFinancialTitlePayload }
  | { readonly kind: "installments"; readonly body: CreateInstallmentsPayload };

export const titleAttemptsKey = (tenantId: string | undefined, userId: string | undefined): string => `conta-a-pagar-envios:${encodeURIComponent(tenantId ?? "")}:${encodeURIComponent(userId ?? "")}`;

function isAttempt(value: unknown): value is TitleAttempt {
  const item = value as { kind?: unknown; body?: Record<string, unknown> } | null;
  const body = item?.body;
  if (typeof body?.client_action_id !== "string" || typeof body.party_name !== "string") return false;
  return item?.kind === "single" ? typeof body.amount === "number" && typeof body.due_date === "string" : item?.kind === "installments" && typeof body.total_amount === "number" && Array.isArray(body.installments);
}

export function readTitleAttempts(key: string): readonly TitleAttempt[] {
  try {
    const saved: unknown = JSON.parse(window.localStorage.getItem(key) ?? "[]");
    return Array.isArray(saved) ? saved.filter(isAttempt) : [];
  } catch {
    return [];
  }
}

const without = (key: string, actionId: string) => readTitleAttempts(key).filter((item) => item.body.client_action_id !== actionId);

/** `false` = o navegador não guardou. Quem chama não envia: sem o registro, um envio em dúvida poderia virar outra conta. */
export function keepTitleAttempt(key: string, attempt: TitleAttempt): boolean {
  try {
    const saved = JSON.stringify([...without(key, attempt.body.client_action_id), attempt]);
    window.localStorage.setItem(key, saved);
    return window.localStorage.getItem(key) === saved;
  } catch {
    return false;
  }
}

export function dropTitleAttempt(key: string, actionId: string): void {
  try {
    const rest = without(key, actionId);
    if (rest.length > 0) window.localStorage.setItem(key, JSON.stringify(rest));
    else window.localStorage.removeItem(key);
  } catch {
    // Se o navegador mantiver o registro, ele só poderá ser reenviado com a mesma chave.
  }
}
