import type { UsersData } from "./users.types";

// B-LEG-M11-06 (VOLTA A2) — estado da lista de Usuários, decidido por um reducer puro (o mesmo desenho de
// `work-orders/work-orders.state.ts`, tela-modelo): vazio ≠ erro ≠ sem permissão ≠ dados desatualizados (§7).
//
//   · sucesso → troca os dados e guarda a hora da carga boa;
//   · falha em SEGUNDO PLANO com dado já carregado, no MESMO contexto → mantém a última carga boa e marca `stale`
//     (a tela mostra a faixa "Dados desatualizados" com a hora e "Tentar novamente");
//   · falha na primeira carga (ou fora do segundo plano) → erro, sem inventar última carga;
//   · 401/403 → a lista sai (fail-closed), mesmo com dado na tela: perda de acesso não deixa dado privado visível;
//   · contexto novo (organização, filial ou usuário) → o estado anterior não conta: resposta de outro contexto nunca
//     repovoa o atual.

export type UsersListState = {
  readonly data: UsersData;
  readonly error: string | null;
  /** Há dado na tela, mas a última atualização em segundo plano falhou. */
  readonly stale: boolean;
  /** ISO da última carga bem-sucedida NESTE contexto; `null` enquanto nada carregou. */
  readonly lastUpdatedAt: string | null;
  /** O servidor recusou a consulta (401/403). */
  readonly forbidden: boolean;
  /** Organização · filial · usuário do pedido que produziu este estado. */
  readonly contextKey: string;
};

const EMPTY_PAGINATION = { limit: 20, offset: 0, total: 0 } as const;
const LIST_ERROR = "Não foi possível consultar os usuários.";
const LIST_FORBIDDEN = "Seu perfil não consulta os usuários desta organização.";

export function initialUsersState(contextKey = ""): UsersListState {
  return {
    data: { items: [], pagination: { ...EMPTY_PAGINATION }, source: "api" },
    error: null,
    stale: false,
    lastUpdatedAt: null,
    forbidden: false,
    contextKey,
  };
}

export function nextUsersState(
  prev: UsersListState,
  result: UsersData,
  background: boolean,
  contextKey: string,
  now: string = new Date().toISOString(),
): UsersListState {
  const base = prev.contextKey === contextKey ? prev : initialUsersState(contextKey);

  if (result.forbidden === true) {
    return {
      data: { items: [], pagination: result.pagination, source: "fallback", fallbackReason: LIST_FORBIDDEN, forbidden: true },
      error: LIST_FORBIDDEN,
      stale: false,
      lastUpdatedAt: null,
      forbidden: true,
      contextKey,
    };
  }

  if (result.source === "api" || result.source === "mock") {
    return { data: result, error: null, stale: false, lastUpdatedAt: now, forbidden: false, contextKey };
  }

  const reason = result.fallbackReason ?? LIST_ERROR;
  if (background && base.lastUpdatedAt !== null) {
    // Mantém a última carga boa (dados e hora); só acende a faixa.
    return { ...base, error: null, stale: true };
  }
  return {
    data: { items: [], pagination: result.pagination, source: "fallback", fallbackReason: reason },
    error: reason,
    stale: false,
    lastUpdatedAt: base.lastUpdatedAt,
    forbidden: false,
    contextKey,
  };
}
