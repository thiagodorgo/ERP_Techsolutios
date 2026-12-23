import { randomUUID } from "node:crypto";

// -----------------------------------------------------------------------------------------------
// B-LEG-M04-02c (§3.8) — HISTÓRICO DE NEGÓCIO do título. Uma linha por alteração que mudou algo:
// `launched` (o ato de lançar, 1 ou N parcelas), `updated` (PATCH), `status_changed` (PATCH …/status)
// e `deleted` (DELETE, inclusive o "retirar" de frota). A linha é gravada NA MESMA transação da
// alteração — se o histórico falha, a alteração não acontece (A20).
//
// SÓ INSERÇÃO: não há mutador neste contrato (o gatilho do banco recusa UPDATE e DELETE, A21).
// `changes` carrega APENAS os campos da lista fechada do §3.8: nome de pessoa e descrição entram, no
// máximo, como { changed: true } — texto livre nunca vai para o histórico.
//
// Não substitui nem duplica a auditoria de segurança (`audit_logs`, de melhor esforço): são dois
// registros com fins diferentes.
// -----------------------------------------------------------------------------------------------

export const FINANCIAL_TITLE_CHANGE_KINDS = ["launched", "updated", "status_changed", "deleted"] as const;
export type FinancialTitleChangeKind = (typeof FINANCIAL_TITLE_CHANGE_KINDS)[number];

export type FinancialTitleChange = {
  readonly id: string;
  readonly tenantId: string;
  readonly titleId: string;
  readonly kind: FinancialTitleChangeKind;
  readonly changes: Readonly<Record<string, unknown>>;
  readonly actorUserId: string | null;
  readonly occurredAt: Date;
};

export type RecordFinancialTitleChangeInput = {
  readonly tenantId: string;
  readonly titleId: string;
  readonly kind: FinancialTitleChangeKind;
  readonly changes: Readonly<Record<string, unknown>>;
  readonly actorUserId: string | null;
};

/** O item do contrato de `GET …/history` (§3.8): a linha e o ator resolvido (id e nome). */
export type FinancialTitleHistoryItem = {
  readonly id: string;
  readonly kind: FinancialTitleChangeKind;
  readonly occurredAt: Date;
  readonly changes: Readonly<Record<string, unknown>>;
  readonly actor: { readonly userId: string | null; readonly name: string | null };
};

export interface FinancialTitleChangeRepository {
  /** Grava a linha de histórico. Chamado SEMPRE dentro da unidade de trabalho da alteração. */
  record(input: RecordFinancialTitleChangeInput): Promise<FinancialTitleChange>;
  /** As linhas de UM título da organização, do mais novo para o mais antigo, recortadas por `limit`. */
  listByTitle(tenantId: string, titleId: string, limit: number): Promise<FinancialTitleHistoryItem[]>;
  reset?(): void;
}

/**
 * Dublê de memória (mesmo idioma dos repositórios InMemory da casa): lista em ordem de inserção +
 * par snapshot/restore para o undo-log da unidade de trabalho. A prova REAL de atomicidade é o
 * Postgres; isto mantém as provas de memória vivas.
 *
 * Ordem: `occurredAt` descendente e, no empate (duas linhas do mesmo instante — o relógio de memória
 * tem resolução de milissegundo), a mais inserida por último vem primeiro. O desempate é pela ordem
 * de inserção, nunca por sorteio de id.
 */
export class InMemoryFinancialTitleChangeRepository implements FinancialTitleChangeRepository {
  private rows: FinancialTitleChange[] = [];

  async record(input: RecordFinancialTitleChangeInput): Promise<FinancialTitleChange> {
    const row: FinancialTitleChange = { ...input, id: randomUUID(), occurredAt: new Date() };
    this.rows.push(row);
    return row;
  }

  async listByTitle(tenantId: string, titleId: string, limit: number): Promise<FinancialTitleHistoryItem[]> {
    return this.rows
      .filter((row) => row.tenantId === tenantId && row.titleId === titleId)
      .reverse()
      .sort((left, right) => right.occurredAt.getTime() - left.occurredAt.getTime())
      .slice(0, limit)
      .map(toHistoryItem);
  }

  reset(): void {
    this.rows = [];
  }

  // Par snapshot/restore do UNDO-LOG da unidade de trabalho (financial-uow): a ordem de inserção é
  // preservada nos dois sentidos, então o rollback devolve também a ordem do histórico.
  snapshotTenantForUow(tenantId: string): FinancialTitleChange[] {
    return this.rows.filter((row) => row.tenantId === tenantId).map((row) => ({ ...row }));
  }

  restoreTenantForUow(tenantId: string, rows: readonly FinancialTitleChange[]): void {
    this.rows = this.rows.filter((row) => row.tenantId !== tenantId);
    for (const row of rows) this.rows.push({ ...row });
  }
}

export function toHistoryItem(row: {
  readonly id: string;
  readonly kind: FinancialTitleChangeKind;
  readonly occurredAt: Date;
  readonly changes: Readonly<Record<string, unknown>>;
  readonly actorUserId: string | null;
  readonly actorName?: string | null;
}): FinancialTitleHistoryItem {
  return {
    id: row.id,
    kind: row.kind,
    occurredAt: row.occurredAt,
    changes: row.changes,
    actor: { userId: row.actorUserId, name: row.actorName ?? null },
  };
}
