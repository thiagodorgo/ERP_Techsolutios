import { ApiError } from "../../services/api/client";

// d15colsrv (F4) — vistoria de coleta/entrega feita pela web como EXCEÇÃO (D-DONO-2912-VISTORIA-COLETA-WEB-TRES-REGRAS).
// O servidor decide em toda porta de escrita; a tela só mostra o que ele permite e explica a recusa em português.

export { allowsCollectionWeb } from "../../../../src/modules/checklists/checklist.types";
export const JUSTIFICATION_MIN = 5;
export const JUSTIFICATION_MAX = 500;

export type CollectionJustification = {
  readonly reason: string;
  readonly justifiedByName: string | null;
  readonly justifiedAt: string;
};

/** Os dois tipos de modelo que o servidor trata como coleta/entrega na criação pela web. */
export function isCollectionTemplateType(type: string | null | undefined): boolean {
  return type === "towing_collection" || type === "towing_delivery";
}

export const APP_ONLY_NOTICE =
  "A vistoria de coleta e de entrega é feita no aplicativo, pelo guincheiro. Pela web, só o Gestor de unidade para cima preenche, informando por que não foi feita no local.";

export function justificationError(reason: string): string | null {
  const length = reason.trim().length;
  if (length < JUSTIFICATION_MIN) return `Escreva por que a vistoria não foi feita no local, com pelo menos ${JUSTIFICATION_MIN} caracteres.`;
  if (length > JUSTIFICATION_MAX) return `A justificativa pode ter no máximo ${JUSTIFICATION_MAX} caracteres.`;
  return null;
}

/** Persiste só a chave de repetição na aba, inclusive se a resposta do servidor se perder. */
export function takeCollectionStartAction(key: string): string {
  const fresh = globalThis.crypto.randomUUID();
  try {
    const stored = window.sessionStorage.getItem(key);
    if (stored && /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(stored)) return stored;
    window.sessionStorage.setItem(key, fresh);
  } catch {
    // Navegador sem armazenamento disponível: a tela conserva a chave em memória.
  }
  return fresh;
}

export function clearCollectionStartAction(key: string): void {
  try {
    window.sessionStorage.removeItem(key);
  } catch {
    // A criação já foi confirmada mesmo quando o armazenamento está indisponível.
  }
}

const MESSAGES: Readonly<Record<string, string>> = {
  collection_execution_permission_required: "O seu perfil não preenche coleta nem entrega pela web. Só o Gestor de unidade para cima pode.",
  collection_start_conflict: "Já existe uma vistoria para este pedido com outros dados. Volte à lista para abri-la.",
  collection_justification_required: "Antes de preencher, informe por que a vistoria não foi feita no local.",
  collection_justification_not_applicable: "Esta vistoria não é de coleta nem de entrega, então não pede justificativa.",
  collection_justification_conflict: "A justificativa desta vistoria já foi registrada com outro texto ou por outra pessoa. A primeira é a que vale.",
  collection_execution_empty_run_required: "A vistoria de coleta ou entrega começa em branco: registre a justificativa antes da primeira resposta.",
  checklist_run_action_permission_required: "O seu perfil não permite fazer esta ação.",
  checklist_run_not_found: "Vistoria não encontrada ou fora do seu alcance.",
};

export function collectionReason(cause: unknown): string | null {
  return cause instanceof ApiError && cause.reason && cause.reason in MESSAGES ? cause.reason : null;
}

/** A recusa do contrato em frase simples; fora dele, a mensagem que a tela já usava. */
export function collectionErrorMessage(cause: unknown, fallback: string): string {
  const reason = collectionReason(cause);
  return reason ? MESSAGES[reason] : fallback;
}
