import { randomUUID } from "node:crypto";

import { getMemoryAuthorityUnitRepository } from "../authority/authority-unit.repository.js";
import type { ChecklistTransactionToken } from "../checklists/checklist.repository.js";
import type { ChecklistRunSummary, CreateChecklistLinkInput, ImpoundProcessChecklistLink } from "./impound.checklist-link.types.js";
import type { YardChecklistRole, YardVehicleInspectionType } from "../checklists/yard-checklist.types.js";
import { getMemoryImpoundRepositoryForTests } from "./impound.service.js";

export type YardChecklistProcessContext = {
  readonly vehicleInspectionType: YardVehicleInspectionType;
  /** Pátio do processo: a regra daquele pátio prevalece sobre a de todos os pátios. */
  readonly yardId?: string;
};

/**
 * B-LEG-M02-04b-serv (E2.7/E2.8/E2.10) — o contexto do retirante vem da liberação STANDARD ativa: além da
 * pessoa, traz a própria liberação (id + hora de criação, para a ligação da E2.2), o nome (o app da 04b-app
 * mostra quem assina) e a versão do retirante (E2.10: `seq` do último RELEASE_RECIPIENT_CHANGED, ou 0).
 * Nunca traz `recipient_document`, testemunhas nem anexos.
 */
export type YardExitRecipientContext = {
  readonly recipientPartyId?: string;
  readonly releaseId?: string;
  readonly releaseCreatedAt?: Date;
  readonly recipientName?: string;
  readonly recipientVersion?: number;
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
  readonly authorityUnitId?: string;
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
  /**
   * B-LEG-M02-03c-0 — união de situações da vistoria de ENTRADA (`none` + os 5 status de run). Aplicada
   * ANTES da paginação, por E com os demais filtros; o `total` conta os processos depois do filtro.
   */
  readonly entryInspectionStatuses?: readonly string[];
  /**
   * Leitura FRESCA do status da run corrente, injetada pelo serviço (a mesma leitura de `findCurrentYardRun`:
   * `checklists.getRun`). O espelho em memória abaixo só é escrito na CRIAÇÃO da run — depois de concluir ou
   * reabrir, o status do espelho fica velho; sem este hook a lista divergiria do `available`. O repositório
   * Prisma lê `checklist_runs` direto (sempre fresco) e ignora o hook.
   */
  readonly readRunStatus?: (runId: string) => Promise<string | undefined>;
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
  // B-LEG-M02-03c-0 — nomes da organização do ator (null no DTO quando não há cadastro) e a situação da
  // vistoria de entrada, igual à que o `available` devolve (null quando não há run de pátio).
  readonly yardName?: string;
  readonly branchName?: string;
  readonly uopName?: string;
  readonly entryInspectionRunId?: string;
  readonly entryInspectionStatus?: string;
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

/** O recorte efetivo do ator nas dimensões que `yardProcessInScope` confere. */
export function toYardScopeFilter(scope: {
  readonly branchIds: ReadonlySet<string>;
  readonly yardIds: ReadonlySet<string>;
  readonly authorityIds: ReadonlySet<string>;
}): YardProcessScopeFilter {
  return {
    branchIds: [...scope.branchIds],
    yardIds: [...scope.yardIds],
    authorityIds: [...scope.authorityIds],
  };
}

export interface ImpoundChecklistLinkRepository {
  processExists(tenantId: string, processId: string): Promise<boolean>;
  getYardChecklistProcessContext(tenantId: string, processId: string): Promise<YardChecklistProcessContext | undefined>;
  findYardChecklistTemplate(
    tenantId: string,
    vehicleInspectionType: YardVehicleInspectionType,
    role: YardChecklistRole,
    yardId?: string,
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
  private readonly branchNames = new Map<string, string>(); // key = `${tenantId}:${branchId}`
  private readonly yardNames = new Map<string, string>(); // key = `${tenantId}:${yardId}`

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
    yardId?: string,
  ): Promise<string | undefined> {
    const ofYard = yardId ? this.yardTemplates.get(`${tenantId}:${vehicleInspectionType}:${role}:${yardId}`) : undefined;
    return ofYard ?? this.yardTemplates.get(`${tenantId}:${vehicleInspectionType}:${role}`);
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
      .filter((process) => (query.uopId ? process.authorityUnitId === query.uopId || process.uopId === query.uopId : true))
      .filter((process) => (query.yardId ? process.yardId === query.yardId : true))
      .filter((process) =>
        query.search ? (process.vehiclePlate ?? "").toUpperCase().includes(query.search.toUpperCase()) : true,
      )
      .sort(
        (left, right) =>
          (right.enteredAt?.getTime() ?? 0) - (left.enteredAt?.getTime() ?? 0) || left.id.localeCompare(right.id),
      );

    // O filtro de situação entra ANTES da página: a união é avaliada por processo e o total sai do mesmo
    // predicado. Sem filtro, a situação só é resolvida para a página (o total é o da organização/recorte).
    const wanted = query.entryInspectionStatuses ? new Set(query.entryInspectionStatuses) : undefined;
    const filtradas: YardProcessSummary[] = [];
    for (const process of matched) {
      if (!wanted) {
        filtradas.push(process);
        continue;
      }
      const comSituacao = { ...process, ...(await this.resolveYardEntrySituation(tenantId, process, query.readRunStatus)) };
      if (wanted.has(comSituacao.entryInspectionStatus ?? "none")) filtradas.push(comSituacao);
    }

    const total = filtradas.length;
    const pagina = filtradas.slice(query.offset, query.offset + query.limit);
    const items = await Promise.all(
      pagina.map(async (process) => {
        const comSituacao = wanted
          ? process
          : { ...process, ...(await this.resolveYardEntrySituation(tenantId, process, query.readRunStatus)) };
        return this.withYardLocationNames(tenantId, comSituacao);
      }),
    );

    return { items, total };
  }

  /**
   * A MESMA regra de `findCurrentYardRun` do serviço: modelo publicado do tipo para `custody_yard` → raiz
   * vinculada por papel+modelo (na ordem de `listChecklistRunsForProcess`) → `currentRunId ?? id` → status
   * fresco da run. Sem tipo, modelo, raiz ou run: nada (a lista mostra null; o filtro trata como `none`).
   */
  private async resolveYardEntrySituation(
    tenantId: string,
    process: YardProcessSummary,
    readRunStatus?: (runId: string) => Promise<string | undefined>,
  ): Promise<Pick<YardProcessSummary, "entryInspectionRunId" | "entryInspectionStatus">> {
    if (!process.vehicleInspectionType) return {};
    const templateId = this.yardTemplates.get(`${tenantId}:${process.vehicleInspectionType}:custody_yard`);
    if (!templateId) return {};

    const linked = await this.listChecklistRunsForProcess(tenantId, process.id);
    const root = linked.find((run) => run.role === "custody_yard" && run.templateId === templateId);
    const currentRunId = root?.currentRunId ?? root?.id;
    if (!currentRunId) return {};

    const status = readRunStatus
      ? await readRunStatus(currentRunId)
      : this.runs.get(`${tenantId}:${currentRunId}`)?.status;
    if (status === undefined) return {};

    return { entryInspectionRunId: currentRunId, entryInspectionStatus: status };
  }

  /** Nomes lidos por id DENTRO da organização do ator; sem cadastro, o nome fica ausente (nunca inventado). */
  private async withYardLocationNames(tenantId: string, process: YardProcessSummary): Promise<YardProcessSummary> {
    const branchName = process.branchId ? this.branchNames.get(`${tenantId}:${process.branchId}`) : undefined;
    const unit = process.authorityUnitId ? await getMemoryAuthorityUnitRepository().findById(tenantId, process.authorityUnitId) : undefined;
    const uopName = process.authorityUnitId ? unit?.name : process.uopId ? this.branchNames.get(`${tenantId}:${process.uopId}`) : undefined;
    const yardName = process.yardId ? this.yardNames.get(`${tenantId}:${process.yardId}`) : undefined;
    return {
      ...process,
      ...(process.authorityUnitId === undefined ? {} : { uopId: process.authorityUnitId }),
      ...(branchName === undefined ? {} : { branchName }),
      ...(uopName === undefined ? {} : { uopName }),
      ...(yardName === undefined ? {} : { yardName }),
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
    const now = details.enteredAt ?? new Date();
    getMemoryImpoundRepositoryForTests().seedProcessForTests({
      id: processId,
      tenantId,
      yardId: details.yardId,
      profileId: details.profileId ?? randomUUID(),
      branchId: details.branchId,
      uopId: details.uopId,
      authorityUnitId: details.authorityUnitId,
      vehiclePlate: details.vehiclePlate,
      vehicleUnidentified: !details.vehiclePlate,
      status: "ACTIVE_CUSTODY",
      originAuthority: "Custódia de teste",
      custodySeqHead: 0,
      enteredAt: details.enteredAt,
      createdAt: now,
      updatedAt: now,
    });
    this.processContexts.set(`${tenantId}:${processId}`, { vehicleInspectionType });
    this.processRecords.set(`${tenantId}:${processId}`, {
      id: processId,
      vehicleInspectionType,
      status: details.status ?? "ACTIVE_CUSTODY",
      hasServiceOrder: details.hasServiceOrder ?? false,
      ...(details.vehiclePlate === undefined ? {} : { vehiclePlate: details.vehiclePlate }),
      ...(details.branchId === undefined ? {} : { branchId: details.branchId }),
      ...(details.uopId === undefined ? {} : { uopId: details.uopId }),
      ...(details.authorityUnitId === undefined ? {} : { authorityUnitId: details.authorityUnitId }),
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

  registerYardExitRecipientForTests(
    tenantId: string,
    processId: string,
    recipientPartyId: string,
    release?: {
      readonly releaseId: string;
      readonly releaseCreatedAt: Date;
      readonly recipientName?: string;
      readonly recipientVersion?: number;
    },
  ): void {
    this.exitRecipients.set(`${tenantId}:${processId}`, {
      recipientPartyId,
      ...(release
        ? {
            releaseId: release.releaseId,
            releaseCreatedAt: release.releaseCreatedAt,
            ...(release.recipientName === undefined ? {} : { recipientName: release.recipientName }),
            recipientVersion: release.recipientVersion ?? 0,
          }
        : {}),
    });
  }

  registerBranchNameForTests(tenantId: string, branchId: string, name: string): void {
    this.branchNames.set(`${tenantId}:${branchId}`, name);
  }

  registerYardNameForTests(tenantId: string, yardId: string, name: string): void {
    this.yardNames.set(`${tenantId}:${yardId}`, name);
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
    this.branchNames.clear();
    this.yardNames.clear();
  }
}
