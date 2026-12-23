import { randomUUID } from "node:crypto";

import { FinancialTitleError } from "./financial-title.types.js";

// -----------------------------------------------------------------------------------------------
// B-LEG-M04-02b (§3.2/§3.4) — o ATO DE LANÇAR (1 ou N parcelas). Um registro por lançamento; guarda
// a chave contra duplicidade (organização + ator + client_action_id) e a impressão digital do pedido
// normalizado. SÓ INSERÇÃO: nunca muda depois de gravado (gatilho no banco; aqui não há mutador).
//
// claim() é o coração da idempotência: INSERT ... ON CONFLICT (chave) DO NOTHING RETURNING. Sem
// linha de volta = outra transação ganhou a chave (o INSERT ESPERA a outra terminar — é isso que
// fecha a corrida do duplo clique sem relógio); o chamador relê o lançamento e decide replay × 409
// pela impressão digital. A tabela nasce vazia e a chave NÃO foi posta em financial_titles (linhas
// antigas repetidas fariam a migração falhar — §3.2).
// -----------------------------------------------------------------------------------------------

export type FinancialTitleLaunch = {
  readonly id: string;
  readonly tenantId: string;
  readonly direction: string;
  readonly installmentsCount: number;
  /** Dinheiro em CENTAVOS inteiros? Não: a coluna é numeric(12,2); o domínio expõe reais (number), como o título. */
  readonly totalAmount: number;
  readonly currency: string;
  readonly clientActionId: string;
  readonly requestFingerprint: string;
  readonly createdBy: string;
  readonly createdAt: Date;
};

export type ClaimFinancialTitleLaunchInput = {
  readonly tenantId: string;
  readonly direction: string;
  readonly installmentsCount: number;
  readonly totalAmount: number;
  readonly currency: string;
  readonly clientActionId: string;
  readonly requestFingerprint: string;
  readonly createdBy: string;
};

export interface FinancialTitleLaunchRepository {
  /**
   * Tenta reivindicar a chave (tenant, ator, client_action_id). Devolve o lançamento criado, ou
   * undefined quando a chave já pertence a outro lançamento (o chamador relê e classifica).
   */
  claim(input: ClaimFinancialTitleLaunchInput): Promise<FinancialTitleLaunch | undefined>;
  /** Leitura da chave — usada DENTRO da unidade (relê o vencedor) e pelo repositório de pool (leitura rápida). */
  findByKey(tenantId: string, createdBy: string, clientActionId: string): Promise<FinancialTitleLaunch | undefined>;
  findById(tenantId: string, launchId: string): Promise<FinancialTitleLaunch | undefined>;
  reset?(): void;
}

/** §3.4 — mesma chave, pedido DIFERENTE: conflito de idempotência (nunca sobrescrever em silêncio). */
export function clientActionConflictError(): FinancialTitleError {
  return new FinancialTitleError(
    409,
    "FINANCIAL_TITLE_CONFLICT",
    "client_action_conflict",
    "A different request was already launched with this client_action_id.",
  );
}

/** §3.4 — client_action_id é obrigatório no endpoint de parcelas. */
export function clientActionIdRequiredError(): FinancialTitleError {
  return new FinancialTitleError(
    400,
    "FINANCIAL_TITLE_INVALID",
    "client_action_id_required",
    "client_action_id is required to launch financial titles.",
  );
}

/**
 * Dublê de memória (mesmo idioma dos repositórios InMemory da casa): mapa por id + par
 * snapshot/restore para o undo-log da unidade de trabalho. A unicidade da chave é verificada
 * SINCRONAMENTE no claim (espelho do ON CONFLICT DO NOTHING) — o mutex por tenant do runner de
 * memória serializa as unidades; a prova REAL de corrida é a suíte -db (barreira do Postgres).
 */
export class InMemoryFinancialTitleLaunchRepository implements FinancialTitleLaunchRepository {
  private readonly launches = new Map<string, FinancialTitleLaunch>();

  async claim(input: ClaimFinancialTitleLaunchInput): Promise<FinancialTitleLaunch | undefined> {
    const existing = await this.findByKey(input.tenantId, input.createdBy, input.clientActionId);
    if (existing) return undefined;
    const launch: FinancialTitleLaunch = {
      ...input,
      id: randomUUID(),
      createdAt: new Date(),
    };
    this.launches.set(launch.id, launch);
    return launch;
  }

  async findByKey(tenantId: string, createdBy: string, clientActionId: string): Promise<FinancialTitleLaunch | undefined> {
    return [...this.launches.values()].find(
      (launch) => launch.tenantId === tenantId && launch.createdBy === createdBy && launch.clientActionId === clientActionId,
    );
  }

  async findById(tenantId: string, launchId: string): Promise<FinancialTitleLaunch | undefined> {
    const launch = this.launches.get(launchId);
    return launch?.tenantId === tenantId ? launch : undefined;
  }

  reset(): void {
    this.launches.clear();
  }

  // Par snapshot/restore do UNDO-LOG da unidade de trabalho (financial-uow). Dublê honesto: a prova
  // de atomicidade é o Postgres; isto mantém as provas de memória vivas.
  snapshotTenantForUow(tenantId: string): FinancialTitleLaunch[] {
    return [...this.launches.values()].filter((launch) => launch.tenantId === tenantId).map((launch) => ({ ...launch }));
  }

  restoreTenantForUow(tenantId: string, rows: readonly FinancialTitleLaunch[]): void {
    for (const [id, launch] of [...this.launches]) {
      if (launch.tenantId === tenantId) this.launches.delete(id);
    }
    for (const row of rows) this.launches.set(row.id, { ...row });
  }
}