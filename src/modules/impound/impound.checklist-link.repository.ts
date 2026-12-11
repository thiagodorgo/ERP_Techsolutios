import { randomUUID } from "node:crypto";

import type { ChecklistTransactionToken } from "../checklists/checklist.repository.js";
import type { ChecklistRunSummary, CreateChecklistLinkInput, ImpoundProcessChecklistLink } from "./impound.checklist-link.types.js";
import type { YardChecklistRole, YardVehicleInspectionType } from "../checklists/yard-checklist.types.js";

export type YardChecklistProcessContext = {
  readonly vehicleInspectionType: YardVehicleInspectionType;
};

export type YardExitRecipientContext = {
  readonly recipientPartyId?: string;
};

// ── B-LEG-M02-03a · lista estreita de custódias para o app de campo ────────────────────────────────────────
// O app do guincheiro precisa escolher a custódia ANTES de ter uma OS (o caminhão de terceiro chega sem
// ordem de serviço). Esta é a superfície MÍNIMA para isso: identificação do processo, onde ele está e qual
// formulário o tipo cadastrado escolhe. Nada de proprietário, motorista, chassi, RENAVAM, auto de infração ou
// documento — o campo não ganha leitura ampla de dossiê por conveniência (§2.7 do plano).

/** Onde o processo está. Serve tanto ao filtro da lista quanto à checagem de escopo de um processo só. */
export type YardProcessLocation = {
  readonly branchId?: string;
  readonly uopId?: string;
  readonly yardId?: string;
  readonly profileId?: string;
};

/**
 * Recorte de acesso do ator, já resolvido. `undefined` = organização inteira (quem não tem leitor de escopo
 * injetado). Com recorte, os três conjuntos valem em OU — mesmas dimensões que o filtro de lista do módulo
 * impound (`allowedBranchIds`/`allowedYardIds`/`allowedProfileIds`), mais a UOP, que também é uma filial.
 */
export type YardProcessScopeFilter = {
  readonly branchIds: readonly string[];
  readonly yardIds: readonly string[];
  readonly authorityIds: readonly string[];
};

export type YardProcessQuery = {
  readonly statuses?: readonly string[];
  readonly branchId?: string;
  readonly uopId?: string;
  readonly yardId?: string;
  readonly search?: string;
  readonly scope?: YardProcessScopeFilter;
  readonly limit: number;
  readonly offset: number;
};

export type YardProcessSummary = YardProcessLocation & {
  readonly id: string;
  readonly status: string;
  readonly vehiclePlate?: string;
  /** `undefined` quando o tipo cadastrado não resolve um dos quatro formulários publicados. */
  readonly vehicleInspectionType?: YardVehicleInspectionType;
  readonly hasServiceOrder: boolean;
  readonly enteredAt?: Date;
};

export type YardProcessPage = {
  readonly items: readonly YardProcessSummary[];
  readonly total: number;
};

/**
 * O processo está no recorte do ator? Falha FECHADA, como `canAccessScopedResource`: sem concessão
 * ORGANIZATION, um processo que não declara nenhuma dimensão que o ator tem fica de fora — ausência de grant
 * nunca equivale a organização inteira.
 */
export function yardProcessInScope(
  process: YardProcessLocation,
  scope: YardProcessScopeFilter | undefined,
): boolean {
  if (!scope) return true;

  return [
    process.branchId ? scope.branchIds.includes(process.branchId) : null,
    process.uopId ? scope.branchIds.includes(process.uopId) : null,
    process.yardId ? scope.yardIds.includes(process.yardId) : null,
    process.profileId ? scope.authorityIds.includes(process.profileId) : null,
  ].some((dimension) => dimension === true);
}

export interface ImpoundChecklistLinkRepository {
  processExists(tenantId: string, processId: string): Promise<boolean>;
  getYardChecklistProcessContext(tenantId: string, processId: string): Promise<YardChecklistProcessContext | undefined>;
  findYardChecklistTemplate(
    tenantId: string,
    vehicleInspectionType: YardVehicleInspectionType,
    role: YardChecklistRole,
  ): Promise<string | undefined>;
  findChecklistRun(tenantId: string, checklistRunId: string): Promise<ChecklistRunSummary | undefined>;
  // Idempotente: repetir o MESMO par (tenant, process, run) retorna o vínculo já existente em vez de duplicar
  // (a unique constraint (tenant_id, process_id, checklist_run_id) faz o mesmo papel no Postgres).
  createLink(input: CreateChecklistLinkInput): Promise<ImpoundProcessChecklistLink>;
  listChecklistRunsForProcess(tenantId: string, processId: string): Promise<readonly ChecklistRunSummary[]>;
  rememberChecklistRun?(run: ChecklistRunSummary): void;

  // ── B-LEG-M02-03a ──────────────────────────────────────────────────────────────────────────────────────
  /** Lista estreita e paginada das custódias do recorte do ator (a OS não é obrigatória). */
  listYardProcesses(tenantId: string, query: YardProcessQuery): Promise<YardProcessPage>;
  /** Onde o processo está — base da checagem de escopo (404 uniforme para filial/pátio fora do recorte). */
  getYardProcessLocation(tenantId: string, processId: string): Promise<YardProcessLocation | undefined>;
  getYardExitRecipientContext(tenantId: string, processId: string): Promise<YardExitRecipientContext | undefined>;
  /** Tipos de veículo com regra de aplicabilidade ativa e modelo PUBLICADO para a fase. */
  listYardInspectionTypesWithTemplate(
    tenantId: string,
    role: YardChecklistRole,
  ): Promise<readonly YardVehicleInspectionType[]>;
  /**
   * Grava o vínculo na transação que inseriu a run, pela alça opaca do módulo checklists. É o que faz
   * run + vínculo AUTO serem UMA unidade: ou os dois commitam, ou nenhum existe (§2.3 do plano).
   */
  createLinkInTransaction(
    transaction: ChecklistTransactionToken,
    input: CreateChecklistLinkInput,
  ): Promise<ImpoundProcessChecklistLink>;

  reset?(): void;
}

/**
 * Junta PR-03, 2ª rodada (BAIXA do critico-adversarial) — de sucessor IMEDIATO até a versão VIGENTE.
 *
 * O mapa recebido é "quem substituiu quem" (origem → sucessor imediato). Percorrer é seguro porque o
 * `@@unique([tenant_id, reopened_from_run_id])` garante NO MÁXIMO um sucessor por versão: a cadeia de
 * reaberturas é uma lista, nunca uma árvore com dois fins.
 *
 * O conjunto de visitados NÃO é zelo decorativo: o banco barra a auto-referência A→A (CHECK da migração
 * 20260860000000), mas NÃO barra A→B→A. Se um dado assim existir, sem esta guarda o dossiê entraria em
 * laço infinito e a aba nunca carregaria. Ao reencontrar um id já visto, paramos no último id REAL da
 * cadeia — D-007: dado corrompido não vira dado inventado, vira o que ainda dá para afirmar.
 *
 * `undefined` quando ninguém substituiu esta versão: ela própria é a vigente.
 */
export function resolveCurrentRunId(supersededBy: ReadonlyMap<string, string>, runId: string): string | undefined {
  const visited = new Set<string>([runId]);
  let current = runId;

  for (;;) {
    const next = supersededBy.get(current);
    if (next === undefined || visited.has(next)) break;
    visited.add(next);
    current = next;
  }

  return current === runId ? undefined : current;
}

export class InMemoryImpoundChecklistLinkRepository implements ImpoundChecklistLinkRepository {
  private readonly processes = new Set<string>(); // `${tenantId}:${processId}`
  private readonly runs = new Map<string, ChecklistRunSummary>(); // key = `${tenantId}:${runId}`
  private readonly links: ImpoundProcessChecklistLink[] = [];
  private readonly processContexts = new Map<string, YardChecklistProcessContext>();
  private readonly processRecords = new Map<string, YardProcessSummary>();
  private readonly yardTemplates = new Map<string, string>();
  private readonly exitRecipients = new Map<string, YardExitRecipientContext>();

  async processExists(tenantId: string, processId: string): Promise<boolean> {
    return this.processes.has(`${tenantId}:${processId}`);
  }

  async getYardChecklistProcessContext(
    tenantId: string,
    processId: string,
  ): Promise<YardChecklistProcessContext | undefined> {
    return this.processContexts.get(`${tenantId}:${processId}`);
  }

  async findYardChecklistTemplate(
    tenantId: string,
    vehicleInspectionType: YardVehicleInspectionType,
    role: YardChecklistRole,
  ): Promise<string | undefined> {
    return this.yardTemplates.get(`${tenantId}:${vehicleInspectionType}:${role}`);
  }

  async findChecklistRun(tenantId: string, checklistRunId: string): Promise<ChecklistRunSummary | undefined> {
    return this.runs.get(`${tenantId}:${checklistRunId}`);
  }

  async createLink(input: CreateChecklistLinkInput): Promise<ImpoundProcessChecklistLink> {
    const existing = this.links.find(
      (link) => link.tenantId === input.tenantId && link.processId === input.processId && link.checklistRunId === input.checklistRunId,
    );
    if (existing) return existing;

    const link: ImpoundProcessChecklistLink = {
      id: randomUUID(),
      tenantId: input.tenantId,
      processId: input.processId,
      checklistRunId: input.checklistRunId,
      linkSource: input.linkSource,
      createdBy: input.createdBy,
      createdAt: new Date(),
    };
    this.links.push(link);
    return link;
  }

  async listYardProcesses(tenantId: string, query: YardProcessQuery): Promise<YardProcessPage> {
    const prefix = `${tenantId}:`;
    const matched = [...this.processRecords.entries()]
      .filter(([key]) => key.startsWith(prefix))
      .map(([, process]) => process)
      .filter((process) => yardProcessInScope(process, query.scope))
      .filter((process) => (query.statuses ? query.statuses.includes(process.status) : true))
      .filter((process) => (query.branchId ? process.branchId === query.branchId : true))
      .filter((process) => (query.uopId ? process.uopId === query.uopId : true))
      .filter((process) => (query.yardId ? process.yardId === query.yardId : true))
      .filter((process) =>
        query.search ? (process.vehiclePlate ?? "").toUpperCase().includes(query.search.toUpperCase()) : true,
      )
      .sort(
        (left, right) =>
          (right.enteredAt?.getTime() ?? 0) - (left.enteredAt?.getTime() ?? 0) || left.id.localeCompare(right.id),
      );

    return {
      items: matched.slice(query.offset, query.offset + query.limit),
      total: matched.length,
    };
  }

  async getYardProcessLocation(tenantId: string, processId: string): Promise<YardProcessLocation | undefined> {
    return this.processRecords.get(`${tenantId}:${processId}`);
  }

  async getYardExitRecipientContext(
    tenantId: string,
    processId: string,
  ): Promise<YardExitRecipientContext | undefined> {
    return this.exitRecipients.get(`${tenantId}:${processId}`);
  }

  async listYardInspectionTypesWithTemplate(
    tenantId: string,
    role: YardChecklistRole,
  ): Promise<readonly YardVehicleInspectionType[]> {
    const prefix = `${tenantId}:`;
    const suffix = `:${role}`;
    return [...this.yardTemplates.keys()]
      .filter((key) => key.startsWith(prefix) && key.endsWith(suffix))
      .map((key) => key.slice(prefix.length, key.length - suffix.length) as YardVehicleInspectionType);
  }

  // Em memória não há transação: a alça chega vazia e o vínculo é gravado no mesmo passo, antes de a run
  // ficar visível no double de checklists (ver `MEMORY_CHECKLIST_TRANSACTION`). A prova de atomicidade é a
  // suíte `-db` (T-06).
  createLinkInTransaction(
    _transaction: ChecklistTransactionToken,
    input: CreateChecklistLinkInput,
  ): Promise<ImpoundProcessChecklistLink> {
    return this.createLink(input);
  }

  async listChecklistRunsForProcess(tenantId: string, processId: string): Promise<readonly ChecklistRunSummary[]> {
    const linkedRuns = this.links
      .filter((link) => link.tenantId === tenantId && link.processId === processId)
      .map((link) => this.runs.get(`${tenantId}:${link.checklistRunId}`))
      .filter((run): run is ChecklistRunSummary => run !== undefined);

    // Mesmo retorno cedo do repositório Prisma (lá ele poupa um round-trip; aqui é só paridade de caminho,
    // para que os dois repositórios exercitem exatamente a mesma sequência de decisões).
    if (linkedRuns.length === 0) return [];

    const supersededBy = this.buildSupersessionMap(tenantId);

    return linkedRuns
      // Paridade com o repositório Prisma (junta PR-03): quem substituiu a original — e qual versão vale
      // HOJE — é resolvido aqui também; o dossiê nunca apresenta a substituída como se fosse a vigente.
      .map((run) => ({
        ...run,
        supersededByRunId: supersededBy.get(run.id),
        currentRunId: resolveCurrentRunId(supersededBy, run.id),
      }))
      .sort((left, right) => right.startedAt.getTime() - left.startedAt.getTime());
  }

  // "Quem substituiu quem" para o tenant inteiro. Em memória cabe varrer tudo de uma vez; o repositório
  // Prisma faz o mesmo mapa por níveis, para não carregar as vistorias da organização inteira.
  private buildSupersessionMap(tenantId: string): Map<string, string> {
    const supersededBy = new Map<string, string>();

    for (const run of this.runs.values()) {
      if (run.tenantId !== tenantId || run.reopenedFromRunId === undefined) continue;
      // O primeiro sucessor registrado vence. No Postgres o unique (tenant_id, reopened_from_run_id) torna
      // o empate impossível; aqui nada impede um teste de registrar dois — e um resultado determinístico é
      // melhor do que depender da ordem de varredura.
      if (!supersededBy.has(run.reopenedFromRunId)) supersededBy.set(run.reopenedFromRunId, run.id);
    }

    return supersededBy;
  }

  // Helpers SÓ de teste — este módulo não depende do repositório real de impound/checklists.
  registerProcessForTests(tenantId: string, processId: string): void {
    this.processes.add(`${tenantId}:${processId}`);
  }

  registerYardProcessForTests(
    tenantId: string,
    processId: string,
    vehicleInspectionType: YardVehicleInspectionType,
    details: Partial<Omit<YardProcessSummary, "id" | "vehicleInspectionType">> = {},
  ): void {
    this.registerProcessForTests(tenantId, processId);
    this.processContexts.set(`${tenantId}:${processId}`, { vehicleInspectionType });
    this.processRecords.set(`${tenantId}:${processId}`, {
      id: processId,
      vehicleInspectionType,
      status: details.status ?? "ACTIVE_CUSTODY",
      hasServiceOrder: details.hasServiceOrder ?? false,
      ...(details.vehiclePlate === undefined ? {} : { vehiclePlate: details.vehiclePlate }),
      ...(details.branchId === undefined ? {} : { branchId: details.branchId }),
      ...(details.uopId === undefined ? {} : { uopId: details.uopId }),
      ...(details.yardId === undefined ? {} : { yardId: details.yardId }),
      ...(details.profileId === undefined ? {} : { profileId: details.profileId }),
      ...(details.enteredAt === undefined ? {} : { enteredAt: details.enteredAt }),
    });
  }

  registerYardTemplateForTests(
    tenantId: string,
    vehicleInspectionType: YardVehicleInspectionType,
    role: YardChecklistRole,
    templateId: string,
  ): void {
    this.yardTemplates.set(`${tenantId}:${vehicleInspectionType}:${role}`, templateId);
  }

  registerYardExitRecipientForTests(tenantId: string, processId: string, recipientPartyId: string): void {
    this.exitRecipients.set(`${tenantId}:${processId}`, { recipientPartyId });
  }

  registerChecklistRunForTests(run: ChecklistRunSummary): void {
    this.runs.set(`${run.tenantId}:${run.id}`, run);
  }

  rememberChecklistRun(run: ChecklistRunSummary): void {
    this.registerChecklistRunForTests(run);
  }

  reset(): void {
    this.processes.clear();
    this.runs.clear();
    this.links.length = 0;
    this.processContexts.clear();
    this.processRecords.clear();
    this.yardTemplates.clear();
    this.exitRecipients.clear();
  }
}
