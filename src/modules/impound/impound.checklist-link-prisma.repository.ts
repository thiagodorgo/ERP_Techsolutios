import { Prisma, type PrismaClient } from "@prisma/client";

import { withTenantRls } from "../../database/rls.js";
import {
  resolveYardVehicleInspectionType,
  YARD_VEHICLE_INSPECTION_TYPES,
  type YardChecklistRole,
  type YardVehicleInspectionType,
} from "../checklists/yard-checklist.types.js";
import type { ChecklistTransactionToken } from "../checklists/checklist.repository.js";
import {
  resolveCurrentRunId,
  type ImpoundChecklistLinkRepository,
  type YardChecklistProcessContext,
  type YardProcessLocation,
  type YardProcessPage,
  type YardProcessQuery,
  type YardProcessSummary,
} from "./impound.checklist-link.repository.js";
import { ChecklistError } from "../checklists/checklist.types.js";
import { ImpoundChecklistLinkError, type ChecklistLinkSource, type ChecklistRunSummary, type CreateChecklistLinkInput, type ImpoundProcessChecklistLink } from "./impound.checklist-link.types.js";

type PrismaExecutor = PrismaClient | Prisma.TransactionClient;

/** Tipo → (pátio, ou null = todos) → modelo. A ordem de chegada das regras decide o empate. */
function templatesByTypeAndYard(
  rules: readonly { vehicle_inspection_type: string | null; template_id: string; yard_id: string | null }[],
): Map<string, Map<string | null, string>> {
  const templates = new Map<string, Map<string | null, string>>();
  for (const rule of rules) {
    if (!rule.vehicle_inspection_type) continue;
    const byYard = templates.get(rule.vehicle_inspection_type) ?? new Map<string | null, string>();
    if (!byYard.has(rule.yard_id)) byYard.set(rule.yard_id, rule.template_id);
    templates.set(rule.vehicle_inspection_type, byYard);
  }
  return templates;
}

export class PrismaImpoundChecklistLinkRepository implements ImpoundChecklistLinkRepository {
  constructor(private readonly client: PrismaExecutor) {}

  async processExists(tenantId: string, processId: string): Promise<boolean> {
    const process = await this.client.impoundProcess.findFirst({ where: { tenant_id: tenantId, id: processId }, select: { id: true } });
    return process !== null;
  }

  async getYardChecklistProcessContext(
    tenantId: string,
    processId: string,
  ): Promise<YardChecklistProcessContext | undefined> {
    const process = await this.client.impoundProcess.findFirst({
      where: { tenant_id: tenantId, id: processId },
      select: { yard_id: true, vehicle_type: { select: { name: true, category: true } } },
    });
    if (!process?.vehicle_type) return undefined;
    const vehicleInspectionType = resolveYardVehicleInspectionType(process.vehicle_type);
    return vehicleInspectionType
      ? { vehicleInspectionType, ...(process.yard_id ? { yardId: process.yard_id } : {}) }
      : undefined;
  }

  async findYardChecklistTemplate(
    tenantId: string,
    vehicleInspectionType: YardVehicleInspectionType,
    role: YardChecklistRole,
    yardId?: string,
  ): Promise<string | undefined> {
    const rule = await this.client.checklistApplicabilityRule.findFirst({
      where: {
        tenant_id: tenantId,
        vehicle_inspection_type: vehicleInspectionType,
        role,
        is_active: true,
        deleted_at: null,
        template: { status: "published" },
        OR: yardId ? [{ yard_id: null }, { yard_id: yardId }] : [{ yard_id: null }],
      },
      // A regra do pátio vem antes da de todos os pátios (nulos por último).
      orderBy: [{ yard_id: { sort: "asc", nulls: "last" } }, { created_at: "desc" }, { id: "asc" }],
      select: { template_id: true },
    });
    return rule?.template_id;
  }

  async findChecklistRun(tenantId: string, checklistRunId: string): Promise<ChecklistRunSummary | undefined> {
    const run = await this.client.checklistRun.findFirst({ where: { tenant_id: tenantId, id: checklistRunId } });
    return run ? mapRun(run) : undefined;
  }

  // Idempotente via upsert na unique (tenant_id, process_id, checklist_run_id) — repetir o mesmo par nunca
  // duplica nem falha por conflito.
  async createLink(input: CreateChecklistLinkInput): Promise<ImpoundProcessChecklistLink> {
    const created = await this.client.impoundProcessChecklistLink.upsert({
      where: {
        tenant_id_process_id_checklist_run_id: {
          tenant_id: input.tenantId,
          process_id: input.processId,
          checklist_run_id: input.checklistRunId,
        },
      },
      create: {
        tenant_id: input.tenantId,
        process_id: input.processId,
        checklist_run_id: input.checklistRunId,
        link_source: input.linkSource,
        created_by: input.createdBy ?? null,
      },
      update: {},
    });
    return mapLink(created);
  }

  // ── B-LEG-M02-03a · lista estreita de custódias para o app de campo ─────────────────────────────────────
  // `select` fechado: só o que o app usa para escolher a custódia. Proprietário, motorista, chassi, RENAVAM,
  // auto de infração e documento ficam FORA — o campo não ganha leitura ampla de dossiê (§2.7 do plano).
  async listYardProcesses(tenantId: string, query: YardProcessQuery): Promise<YardProcessPage> {
    const where = buildYardProcessWhere(tenantId, query);
    const entryInspectionStatuses = query.entryInspectionStatuses;

    // Sem filtro de situação: a página e o total saem do banco como antes; a situação e os nomes enriquecem
    // SÓ a página. Com filtro: o banco resolve as runs correntes e devolve os ids que satisfazem a situação
    // dentro do MESMO recorte. O tamanho desse conjunto é o total; a paginação SQL limita os IDs
    // antes da projeção Prisma.
    if (!entryInspectionStatuses) {
      const [rows, total] = await Promise.all([
        this.client.impoundProcess.findMany({
          where,
          select: {
            id: true,
            status: true,
            vehicle_plate: true,
            entered_at: true,
            branch_id: true,
            uop_id: true,
            authority_unit_id: true,
            yard_id: true,
            profile_id: true,
            service_order_id: true,
            vehicle_type: { select: { name: true, category: true } },
          },
          orderBy: [{ created_at: "desc" }, { id: "asc" }],
          take: query.limit,
          skip: query.offset,
        }),
        this.client.impoundProcess.count({ where }),
      ]);
      const summaries = rows.map(mapYardProcess);
      const situations = await this.loadYardEntrySituations(tenantId, summaries);
      const items = await this.withYardLocationNames(
        tenantId,
        summaries.map((summary) => ({ ...summary, ...(situations.get(summary.id) ?? {}) })),
      );
      return { items, total };
    }

    const matchingIds = await this.findYardProcessIdsByEntryInspectionStatus(
      tenantId,
      query,
      entryInspectionStatuses,
    );
    // O conjunto já recebeu todos os filtros, inclusive o recorte do ator. Passá-lo inteiro
    // para `in` estoura o limite de parâmetros do Prisma em organizações grandes (P-849).
    // ANY recebe um único array; só a página ordenada segue para a projeção Prisma.
    const pageIds = matchingIds === undefined
      ? undefined
      : matchingIds.length === 0
        ? []
        : (await this.client.$queryRaw<Array<{ id: string }>>(Prisma.sql`
            SELECT id FROM impound_processes
            WHERE tenant_id = ${tenantId}::uuid AND id = ANY(${[...matchingIds]}::uuid[])
            ORDER BY created_at DESC, id ASC
            LIMIT ${query.limit} OFFSET ${query.offset}
          `)).map((row) => row.id);
    const filteredWhere: Prisma.ImpoundProcessWhereInput =
      pageIds === undefined ? where : { AND: [where, { id: { in: pageIds } }] };
    const [rows, total] = await Promise.all([
      this.client.impoundProcess.findMany({
        where: filteredWhere,
        select: {
          id: true,
          status: true,
          vehicle_plate: true,
          entered_at: true,
          branch_id: true,
          uop_id: true,
          authority_unit_id: true,
          yard_id: true,
          profile_id: true,
          service_order_id: true,
          vehicle_type: { select: { name: true, category: true } },
        },
        orderBy: [{ created_at: "desc" }, { id: "asc" }],
        take: query.limit,
        skip: pageIds === undefined ? query.offset : 0,
      }),
      matchingIds === undefined ? this.client.impoundProcess.count({ where: filteredWhere }) : matchingIds.length,
    ]);
    const summaries = rows.map(mapYardProcess);
    const situations = await this.loadYardEntrySituations(tenantId, summaries);
    const items = await this.withYardLocationNames(
      tenantId,
      summaries.map((summary) => ({ ...summary, ...(situations.get(summary.id) ?? {}) })),
    );
    return { items, total };
  }

  /**
   * Resolve o predicado de situação NO PostgreSQL. A CTE preserva a regra existente: último vínculo
   * compatível com papel+modelo e, a partir dele, a sucessora corrente da cadeia de reaberturas. O caminho
   * visitado fecha ciclos corrompidos com a mesma semântica defensiva de `resolveCurrentRunId`.
   *
   * `undefined` significa que não existe modelo aplicável e o filtro pediu `none`: nesse caso TODO processo
   * do where-base casa e não é preciso materializar uma lista de ids. Os demais casos devolvem apenas ids.
   */
  private async findYardProcessIdsByEntryInspectionStatus(
    tenantId: string,
    query: YardProcessQuery,
    entryInspectionStatuses: readonly string[],
  ): Promise<readonly string[] | undefined> {
    const [vehicleTypes, rules] = await Promise.all([
      this.client.vehicleType.findMany({
        where: { tenant_id: tenantId },
        select: { id: true, name: true, category: true },
      }),
      this.client.checklistApplicabilityRule.findMany({
        where: {
          tenant_id: tenantId,
          role: "custody_yard",
          is_active: true,
          deleted_at: null,
          vehicle_inspection_type: { in: [...YARD_VEHICLE_INSPECTION_TYPES] },
          template: { status: "published" },
        },
        orderBy: [{ yard_id: { sort: "asc", nulls: "last" } }, { created_at: "desc" }, { id: "asc" }],
        select: { vehicle_inspection_type: true, template_id: true, yard_id: true },
      }),
    ]);

    const templates = templatesByTypeAndYard(rules);
    const applicable = vehicleTypes.flatMap((vehicleType) => {
      const inspectionType = resolveYardVehicleInspectionType(vehicleType);
      const byYard = inspectionType ? templates.get(inspectionType) : undefined;
      return [...(byYard ?? [])].map(([yardId, templateId]) => ({ vehicleTypeId: vehicleType.id, yardId, templateId }));
    });

    const includeNone = entryInspectionStatuses.includes("none");
    const runStatuses = entryInspectionStatuses.filter((status) => status !== "none");
    if (applicable.length === 0) return includeNone ? undefined : [];

    const basePredicates: Prisma.Sql[] = [Prisma.sql`process.tenant_id = ${tenantId}::uuid`];
    if (query.statuses && query.statuses.length > 0) {
      basePredicates.push(Prisma.sql`process.status = ANY(${[...query.statuses]}::text[])`);
    }
    if (query.branchId) basePredicates.push(Prisma.sql`process.branch_id = ${query.branchId}::uuid`);
    if (query.uopId) basePredicates.push(Prisma.sql`(process.authority_unit_id = ${query.uopId}::uuid OR process.uop_id = ${query.uopId}::uuid)`);
    if (query.yardId) basePredicates.push(Prisma.sql`process.yard_id = ${query.yardId}::uuid`);
    if (query.search) basePredicates.push(Prisma.sql`process.vehicle_plate ILIKE ${`%${query.search}%`}`);
    if (query.scope) {
      basePredicates.push(Prisma.sql`(
        process.branch_id = ANY(${[...query.scope.branchIds]}::uuid[])
        OR process.uop_id = ANY(${[...query.scope.branchIds]}::uuid[])
        OR process.yard_id = ANY(${[...query.scope.yardIds]}::uuid[])
        OR process.profile_id = ANY(${[...query.scope.authorityIds]}::uuid[])
      )`);
    }

    const statusPredicates: Prisma.Sql[] = [];
    if (includeNone) statusPredicates.push(Prisma.sql`current_runs.current_run_id IS NULL`);
    if (runStatuses.length > 0) {
      statusPredicates.push(Prisma.sql`current_run.status = ANY(${runStatuses}::text[])`);
    }

    const applicableValues = applicable.map(({ vehicleTypeId, yardId, templateId }) =>
      Prisma.sql`(${vehicleTypeId}::uuid, ${yardId}::uuid, ${templateId}::uuid)`,
    );
    const rows = await this.client.$queryRaw<Array<{ id: string }>>(Prisma.sql`
      WITH RECURSIVE applicable(vehicle_type_id, yard_id, template_id) AS (
        VALUES ${Prisma.join(applicableValues)}
      ),
      roots AS (
        SELECT DISTINCT ON (link.process_id)
          link.process_id,
          run.id AS root_run_id
        FROM impound_process_checklist_links AS link
        JOIN impound_processes AS linked_process
          ON linked_process.tenant_id = link.tenant_id
         AND linked_process.id = link.process_id
        JOIN LATERAL (
          SELECT candidate.template_id
          FROM applicable AS candidate
          WHERE candidate.vehicle_type_id = linked_process.vehicle_type_id
            AND (candidate.yard_id IS NULL OR candidate.yard_id = linked_process.yard_id)
          ORDER BY candidate.yard_id NULLS LAST
          LIMIT 1
        ) AS chosen ON TRUE
        JOIN checklist_runs AS run
          ON run.tenant_id = link.tenant_id
         AND run.id = link.checklist_run_id
         AND run.role = 'custody_yard'
         AND run.template_id = chosen.template_id
        WHERE link.tenant_id = ${tenantId}::uuid
        ORDER BY link.process_id, link.created_at DESC
      ),
      run_chain(process_id, current_run_id, path) AS (
        SELECT roots.process_id, roots.root_run_id, ARRAY[roots.root_run_id]
        FROM roots
        UNION ALL
        SELECT run_chain.process_id, successor.id, run_chain.path || successor.id
        FROM run_chain
        JOIN checklist_runs AS successor
          ON successor.tenant_id = ${tenantId}::uuid
         AND successor.reopened_from_run_id = run_chain.current_run_id
        WHERE NOT successor.id = ANY(run_chain.path)
      ),
      current_runs AS (
        SELECT DISTINCT ON (process_id) process_id, current_run_id
        FROM run_chain
        ORDER BY process_id, cardinality(path) DESC
      )
      SELECT process.id
      FROM impound_processes AS process
      LEFT JOIN current_runs ON current_runs.process_id = process.id
      LEFT JOIN checklist_runs AS current_run
        ON current_run.tenant_id = process.tenant_id
       AND current_run.id = current_runs.current_run_id
      WHERE ${Prisma.join(basePredicates, " AND ")}
        AND (${Prisma.join(statusPredicates, " OR ")})
    `);
    return rows.map((row) => row.id);
  }

  /**
   * B-LEG-M02-03c-0 — a situação da vistoria de ENTRADA por processo, com a MESMA regra de
   * `findCurrentYardRun` do serviço: modelo publicado do tipo (`custody_yard`) → raiz vinculada por
   * papel+modelo (ordem de `listChecklistRunsForProcess`: vínculo mais recente primeiro) → cadeia de
   * reaberturas (`loadSupersessionChain` + `resolveCurrentRunId`) → status FRESCO de `checklist_runs`.
   * Tudo por organização, em leituras de página; sem tipo/modelo/raiz/run o processo fica sem situação.
   */
  private async loadYardEntrySituations(
    tenantId: string,
    processes: readonly YardProcessSummary[],
  ): Promise<Map<string, Pick<YardProcessSummary, "entryInspectionRunId" | "entryInspectionStatus">>> {
    const situations = new Map<string, Pick<YardProcessSummary, "entryInspectionRunId" | "entryInspectionStatus">>();
    const types = [
      ...new Set(
        processes
          .map((process) => process.vehicleInspectionType)
          .filter((type): type is YardVehicleInspectionType => type !== undefined),
      ),
    ];
    if (processes.length === 0 || types.length === 0) return situations;

    const rules = await this.client.checklistApplicabilityRule.findMany({
      where: {
        tenant_id: tenantId,
        role: "custody_yard",
        is_active: true,
        deleted_at: null,
        vehicle_inspection_type: { in: types },
        template: { status: "published" },
      },
      orderBy: [{ yard_id: { sort: "asc", nulls: "last" } }, { created_at: "desc" }, { id: "asc" }],
      select: { vehicle_inspection_type: true, template_id: true, yard_id: true },
    });
    const templates = templatesByTypeAndYard(rules);
    if (templates.size === 0) return situations;

    const processById = new Map(processes.map((process) => [process.id, process]));
    const links = await this.client.impoundProcessChecklistLink.findMany({
      where: { tenant_id: tenantId, process_id: { in: processes.map((process) => process.id) } },
      orderBy: { created_at: "desc" },
      select: { process_id: true, run: { select: { id: true, role: true, template_id: true } } },
    });
    const rootByProcess = new Map<string, string>();
    for (const link of links) {
      if (rootByProcess.has(link.process_id)) continue;
      const process = processById.get(link.process_id);
      const byYard = process?.vehicleInspectionType ? templates.get(process.vehicleInspectionType) : undefined;
      const templateId = (process?.yardId ? byYard?.get(process.yardId) : undefined) ?? byYard?.get(null);
      if (templateId && link.run.role === "custody_yard" && link.run.template_id === templateId) {
        rootByProcess.set(link.process_id, link.run.id);
      }
    }
    if (rootByProcess.size === 0) return situations;

    const supersededBy = await this.loadSupersessionChain(tenantId, [...rootByProcess.values()]);
    const currentByProcess = new Map<string, string>();
    for (const [processId, rootId] of rootByProcess) {
      currentByProcess.set(processId, resolveCurrentRunId(supersededBy, rootId) ?? rootId);
    }

    const currentRuns = await this.client.checklistRun.findMany({
      where: { tenant_id: tenantId, id: { in: [...new Set(currentByProcess.values())] } },
      select: { id: true, status: true },
    });
    const statusById = new Map(currentRuns.map((run) => [run.id, run.status]));
    for (const [processId, currentId] of currentByProcess) {
      const status = statusById.get(currentId);
      if (status !== undefined) {
        situations.set(processId, { entryInspectionRunId: currentId, entryInspectionStatus: status });
      }
    }
    return situations;
  }

  /**
   * Nomes de setor/UOP (`Branch`) e pátio (`Yard`) em UMA leitura por página, com `tenant_id` e `id in (...)`
   * — o molde de `withEntryBranchNamesMany`: nome de outra organização nunca aparece; sem cadastro, ausente.
   */
  private async withYardLocationNames(
    tenantId: string,
    items: readonly YardProcessSummary[],
  ): Promise<YardProcessSummary[]> {
    const branchIds = new Set<string>();
    const yardIds = new Set<string>();
    const uopIds = new Set<string>();
    for (const item of items) {
      if (item.branchId) branchIds.add(item.branchId);
      if (item.uopId) { branchIds.add(item.uopId); uopIds.add(item.uopId); }
      if (item.yardId) yardIds.add(item.yardId);
    }
    const [branches, yards, units] = await Promise.all([
      branchIds.size === 0
        ? []
        : this.client.branch.findMany({ where: { tenant_id: tenantId, id: { in: [...branchIds] } }, select: { id: true, name: true } }),
      yardIds.size === 0
        ? []
        : this.client.yard.findMany({ where: { tenant_id: tenantId, id: { in: [...yardIds] } }, select: { id: true, name: true } }),
      uopIds.size === 0
        ? []
        : this.client.authorityUnit.findMany({ where: { tenant_id: tenantId, id: { in: [...uopIds] } }, select: { id: true, name: true } }),
    ]);
    const branchNameById = new Map(branches.map((branch) => [branch.id, branch.name]));
    const unitNameById = new Map(units.map((unit) => [unit.id, unit.name]));
    const yardNameById = new Map(yards.map((yard) => [yard.id, yard.name]));
    return items.map((item) => {
      const branchName = item.branchId ? branchNameById.get(item.branchId) : undefined;
      const uopName = item.uopId ? unitNameById.get(item.uopId) ?? branchNameById.get(item.uopId) : undefined;
      const yardName = item.yardId ? yardNameById.get(item.yardId) : undefined;
      return {
        ...item,
        ...(branchName === undefined ? {} : { branchName }),
        ...(uopName === undefined ? {} : { uopName }),
        ...(yardName === undefined ? {} : { yardName }),
      };
    });
  }

  async getYardProcessLocation(tenantId: string, processId: string): Promise<YardProcessLocation | undefined> {
    const row = await this.client.impoundProcess.findFirst({
      where: { tenant_id: tenantId, id: processId },
      select: { branch_id: true, uop_id: true, yard_id: true, profile_id: true },
    });
    if (!row) return undefined;

    return {
      profileId: row.profile_id,
      ...(row.branch_id === null ? {} : { branchId: row.branch_id }),
      ...(row.uop_id === null ? {} : { uopId: row.uop_id }),
      ...(row.yard_id === null ? {} : { yardId: row.yard_id }),
    };
  }

  async getYardExitRecipientContext(tenantId: string, processId: string) {
    const release = await this.client.impoundRelease.findFirst({
      where: {
        tenant_id: tenantId,
        process_id: processId,
        kind: "STANDARD",
        status: { in: ["IN_PROGRESS", "AUTHORIZED"] },
      },
      orderBy: { created_at: "desc" },
      // B-LEG-M02-04b-serv (E2.7/E2.8): a comparação e a escrita precisam da liberação ativa (id + abertura)
      // e do retrato do retirante — NUNCA do documento (recipient_document não é selecionado).
      select: { id: true, created_at: true, recipient_party_id: true, recipient_name: true },
    });
    if (!release) return undefined;
    // E2.10: a versão do retirante mora na cadeia de eventos (sem coluna nova) — seq do último
    // RELEASE_RECIPIENT_CHANGED desta liberação; 0 quando nunca trocou.
    const versionRows = await this.client.$queryRaw<Array<{ n: number }>>`
      SELECT COALESCE(MAX(seq), 0)::int AS n
      FROM custody_events
      WHERE tenant_id = ${tenantId}::uuid
        AND process_id = ${processId}::uuid
        AND type = 'RELEASE_RECIPIENT_CHANGED'
        AND payload->>'releaseId' = ${release.id}
    `;
    return {
      releaseId: release.id,
      releaseCreatedAt: release.created_at,
      ...(release.recipient_party_id ? { recipientPartyId: release.recipient_party_id } : {}),
      ...(release.recipient_name ? { recipientName: release.recipient_name } : {}),
      recipientVersion: versionRows[0]?.n ?? 0,
    };
  }

  async listYardInspectionTypesWithTemplate(
    tenantId: string,
    role: YardChecklistRole,
  ): Promise<readonly YardVehicleInspectionType[]> {
    const rules = await this.client.checklistApplicabilityRule.findMany({
      where: {
        tenant_id: tenantId,
        role,
        is_active: true,
        deleted_at: null,
        vehicle_inspection_type: { not: null },
        template: { status: "published" },
      },
      distinct: ["vehicle_inspection_type"],
      select: { vehicle_inspection_type: true },
    });

    // O vocabulário do banco é app-validado (sem CHECK de enum): só entra na resposta o que está na fonte
    // única `YARD_VEHICLE_INSPECTION_TYPES`. Valor desconhecido SOME (D-007 — dado corrompido não vira
    // dado inventado, e o app simplesmente não oferece a entrada para aquele processo).
    return rules
      .map((rule) => rule.vehicle_inspection_type)
      .filter(
        (type): type is YardVehicleInspectionType =>
          type !== null && (YARD_VEHICLE_INSPECTION_TYPES as readonly string[]).includes(type),
      );
  }

  createLinkInTransaction(
    transaction: ChecklistTransactionToken,
    input: CreateChecklistLinkInput,
  ): Promise<ImpoundProcessChecklistLink> {
    return linkInChecklistTransaction(transaction, input);
  }

  async listChecklistRunsForProcess(tenantId: string, processId: string): Promise<readonly ChecklistRunSummary[]> {
    const links = await this.client.impoundProcessChecklistLink.findMany({
      where: { tenant_id: tenantId, process_id: processId },
      // Ω-VID PR-08 — inclui o NOME do template (rótulo do formulário) para a aba do dossiê. select estreito no
      // template (só `name`) — §allowlist: nenhum outro campo do template vaza.
      include: { run: { include: { template: { select: { name: true } } } } },
      orderBy: { created_at: "desc" },
    });

    // Junta PR-03, 2ª rodada (A1 do agente-dba-guardiao): a versão anterior disparava a consulta de
    // substituições com `in: []` — o Prisma traduz para `1=0`, que não quebra, só queima um round-trip em
    // todo dossiê sem checklist, que é a maioria deles. Quem garante o zero hoje é a fronteira vazia do
    // percurso abaixo; este retorno diz o mesmo mais cedo e mais perto de quem lê — um processo sem vínculo
    // termina no primeiro SELECT, sem montar mapa nenhum.
    if (links.length === 0) return [];

    const runIds = links.map((link) => link.run.id);
    const [supersededBy, historicalRunIds] = await Promise.all([
      this.loadSupersessionChain(tenantId, runIds),
      this.findHistoricalRunIds(tenantId, runIds),
    ]);

    return links.map((link) =>
      mapRun(
        link.run,
        link.run.template?.name,
        supersededBy.get(link.run.id),
        resolveCurrentRunId(supersededBy, link.run.id),
        historicalRunIds.has(link.run.id),
      ),
    );
  }

  /**
   * B-LEG-M02-15 15cb — quais destas runs são HISTÓRICAS (vindas do sistema antigo). É a MESMA regra
   * que faz a reabertura responder 409 `legacy_historical_run_read_only` (`isLegacyHistoricalRun`,
   * checklist-prisma.repository.ts): o mapa do importador (`legacy_inspection_maps`) desta organização
   * que aponta para a run. Aqui em UMA consulta para a lista inteira (o 409 confere uma run só);
   * `run_id` é anulável no mapa (linha só de acervo não marca run nenhuma). Select estreito: só o
   * run_id — nenhuma coluna do acervo sai (§allowlist).
   */
  private async findHistoricalRunIds(tenantId: string, runIds: readonly string[]): Promise<ReadonlySet<string>> {
    if (runIds.length === 0) return new Set();
    const maps = await this.client.legacyInspectionMap.findMany({
      where: { tenant_id: tenantId, run_id: { in: [...runIds] } }, // HISTORICAL_SAME_RULE_AS_409
      select: { run_id: true },
    });
    return new Set(maps.map((map) => map.run_id).filter((runId): runId is string => runId !== null));
  }

  /**
   * CHECKLIST P1 PR-03 (junta, MÉDIA): o vínculo aponta para a vistoria ORIGINAL — reabrir cria outra run,
   * e sem estas leituras o dossiê apresentaria a versão SUBSTITUÍDA como se fosse a vigente.
   *
   * Junta PR-03, 2ª rodada (BAIXA do critico-adversarial): a versão anterior resolvia UM salto e parava. A
   * segunda correção da mesma vistoria (v1→v2→v3) já a derrubava — o dossiê apontava a v2, que também já
   * tinha sido substituída. Percorremos a cadeia inteira.
   *
   * O custo real é por PROFUNDIDADE, não por linha: cada volta avança TODAS as vistorias do processo um
   * salto de uma vez. Dossiê sem reabertura nenhuma = 1 consulta (o mesmo de antes); v1→v2→v3 = 3. Como
   * reabrir é excepcional (exige `checklist_runs:reopen` e motivo escrito), a cadeia é rasa na prática — foi
   * o que dispensou o CTE recursivo em SQL cru, que custaria perder a tipagem do Prisma e escrever o filtro
   * de organização à mão dentro da transação RLS.
   *
   * O laço termina sempre, inclusive num ciclo A→B→A — que o banco NÃO barra (o CHECK só proíbe A→A). São
   * duas guardas com papéis diferentes, medidos por mutação:
   *   · `supersededBy.has(origin)` — o primeiro sucessor de uma origem vence e nunca é reescrito. É esta que
   *     FECHA o laço: reencontrando um trecho já mapeado, a volta seguinte não produz fronteira nova;
   *   · `visited` — impede que um id volte à fronteira. Sem ela o laço ainda termina, só que gastando uma
   *     consulta a mais (no ciclo A→B→A: 3 em vez de 2).
   */
  private async loadSupersessionChain(tenantId: string, rootRunIds: readonly string[]): Promise<Map<string, string>> {
    const supersededBy = new Map<string, string>();
    const visited = new Set<string>(rootRunIds);
    let frontier = [...visited];

    while (frontier.length > 0) {
      // Leitura estreita: só o par de ids, nunca o conteúdo da vistoria (§allowlist).
      const successors = await this.client.checklistRun.findMany({
        where: { tenant_id: tenantId, reopened_from_run_id: { in: frontier } },
        select: { id: true, reopened_from_run_id: true },
      });

      const nextFrontier: string[] = [];
      for (const successor of successors) {
        const origin = successor.reopened_from_run_id;
        if (origin === null || supersededBy.has(origin)) continue;
        supersededBy.set(origin, successor.id);
        if (visited.has(successor.id)) continue;
        visited.add(successor.id);
        nextFrontier.push(successor.id);
      }
      frontier = nextFrontier;
    }

    return supersededBy;
  }
}

// Wrapper RLS: cada método abre uma transação com o contexto app.current_tenant_id — mesmo padrão do resto do
// módulo impound e de vehicle-identities.
export class RlsPrismaImpoundChecklistLinkRepository implements ImpoundChecklistLinkRepository {
  constructor(private readonly prismaClient: PrismaClient) {}

  processExists(tenantId: string, processId: string): Promise<boolean> {
    return withTenantRls(this.prismaClient, tenantId, (tx) => new PrismaImpoundChecklistLinkRepository(tx).processExists(tenantId, processId));
  }

  getYardChecklistProcessContext(
    tenantId: string,
    processId: string,
  ): Promise<YardChecklistProcessContext | undefined> {
    return withTenantRls(this.prismaClient, tenantId, (tx) =>
      new PrismaImpoundChecklistLinkRepository(tx).getYardChecklistProcessContext(tenantId, processId),
    );
  }

  findYardChecklistTemplate(
    tenantId: string,
    vehicleInspectionType: YardVehicleInspectionType,
    role: YardChecklistRole,
    yardId?: string,
  ): Promise<string | undefined> {
    return withTenantRls(this.prismaClient, tenantId, (tx) =>
      new PrismaImpoundChecklistLinkRepository(tx).findYardChecklistTemplate(
        tenantId,
        vehicleInspectionType,
        role,
        yardId,
      ),
    );
  }

  findChecklistRun(tenantId: string, checklistRunId: string): Promise<ChecklistRunSummary | undefined> {
    return withTenantRls(this.prismaClient, tenantId, (tx) => new PrismaImpoundChecklistLinkRepository(tx).findChecklistRun(tenantId, checklistRunId));
  }

  async createLink(input: CreateChecklistLinkInput): Promise<ImpoundProcessChecklistLink> {
    if (input.linkSource === "MANUAL") {
      const run = await this.findChecklistRun(input.tenantId, input.checklistRunId);
      if (run?.relatedEntityType === "impound_process") {
        const { buildPrismaChecklistService } = await import("../checklists/checklist.service.js");
        const checklists = await buildPrismaChecklistService(this.prismaClient);
        try {
          if (!input.createdBy) throw new ChecklistError(404, "CHECKLIST_RUN_NOT_FOUND", "checklist_run_not_found", "Checklist run not found.");
          await checklists.assertCustodyRunScope({ tenantId: input.tenantId, userId: input.createdBy }, run); // segrecorte:F12:manual-link predicate
        } catch (error) {
          if (error instanceof ChecklistError && error.reason === "checklist_run_not_found") {
            throw new ImpoundChecklistLinkError(404, "IMPOUND_CHECKLIST_RUN_NOT_FOUND", "checklist_run_not_found", "Checklist run was not found for this tenant.");
          }
          throw error;
        }
      }
    }
    return withTenantRls(this.prismaClient, input.tenantId, (tx) => new PrismaImpoundChecklistLinkRepository(tx).createLink(input));
  }

  listChecklistRunsForProcess(tenantId: string, processId: string): Promise<readonly ChecklistRunSummary[]> {
    return withTenantRls(this.prismaClient, tenantId, async (tx) => {
      const runs = await new PrismaImpoundChecklistLinkRepository(tx).listChecklistRunsForProcess(tenantId, processId);
      const authorIds = [...new Set(runs.flatMap((run) => run.collectionJustifiedBy ? [run.collectionJustifiedBy] : []))];
      if (authorIds.length === 0) return runs;
      const authors = await tx.user.findMany({
        where: { tenant_id: tenantId, id: { in: authorIds } },
        select: { id: true, name: true },
      });
      const names = new Map(authors.map(({ id, name }) => [id, name]));
      return runs.map((run) => ({
        ...run,
        collectionJustifiedByName: run.collectionJustifiedBy ? names.get(run.collectionJustifiedBy) : undefined,
      }));
    });
  }

  // ── B-LEG-M02-03a ──────────────────────────────────────────────────────────────────────────────────────
  listYardProcesses(tenantId: string, query: YardProcessQuery): Promise<YardProcessPage> {
    return withTenantRls(this.prismaClient, tenantId, (tx) =>
      new PrismaImpoundChecklistLinkRepository(tx).listYardProcesses(tenantId, query),
    );
  }

  getYardProcessLocation(tenantId: string, processId: string): Promise<YardProcessLocation | undefined> {
    return withTenantRls(this.prismaClient, tenantId, (tx) =>
      new PrismaImpoundChecklistLinkRepository(tx).getYardProcessLocation(tenantId, processId),
    );
  }

  getYardExitRecipientContext(tenantId: string, processId: string) {
    return withTenantRls(this.prismaClient, tenantId, (tx) =>
      new PrismaImpoundChecklistLinkRepository(tx).getYardExitRecipientContext(tenantId, processId),
    );
  }

  listYardInspectionTypesWithTemplate(
    tenantId: string,
    role: YardChecklistRole,
  ): Promise<readonly YardVehicleInspectionType[]> {
    return withTenantRls(this.prismaClient, tenantId, (tx) =>
      new PrismaImpoundChecklistLinkRepository(tx).listYardInspectionTypesWithTemplate(tenantId, role),
    );
  }

  // Não abre transação nova: a alça JÁ É a transação que inseriu a run, aberta pelo módulo checklists sob o
  // mesmo GUC de tenant. Abrir outra aqui é exatamente o defeito que o §2.3 do plano manda evitar (M-06).
  createLinkInTransaction(
    transaction: ChecklistTransactionToken,
    input: CreateChecklistLinkInput,
  ): Promise<ImpoundProcessChecklistLink> {
    return linkInChecklistTransaction(transaction, input);
  }
}

/**
 * Grava o vínculo pela transação que o módulo checklists abriu para inserir a run — é o que torna
 * run + vínculo AUTO UMA unidade atômica (A-03). Se a alça não carregar uma transação, o erro é explícito:
 * um vínculo commitado fora da transação da run é precisamente a prova órfã que isto existe para impedir.
 */
function linkInChecklistTransaction(
  transaction: ChecklistTransactionToken,
  input: CreateChecklistLinkInput,
): Promise<ImpoundProcessChecklistLink> {
  const handle = transaction.checklistTransaction;
  if (typeof handle !== "object" || handle === null) {
    throw new Error("checklist_transaction_handle_required");
  }

  return new PrismaImpoundChecklistLinkRepository(handle as Prisma.TransactionClient).createLink(input);
}

/**
 * Filtro da lista estreita de pátio. O recorte do ator entra em OU nas mesmas dimensões que o módulo impound
 * já usa na lista do console (`allowedBranchIds`/`allowedYardIds`/`allowedProfileIds`), mais a UOP — que
 * também é uma filial (`Branch` de outra natureza). Sem concessão ORGANIZATION os conjuntos podem vir vazios:
 * `IN ()` não casa nada, e é esse mesmo o resultado correto para quem não tem grant (falha fechada).
 */
function buildYardProcessWhere(tenantId: string, query: YardProcessQuery): Prisma.ImpoundProcessWhereInput {
  return {
    tenant_id: tenantId,
    ...(query.statuses && query.statuses.length > 0 ? { status: { in: [...query.statuses] } } : {}),
    ...(query.branchId ? { branch_id: query.branchId } : {}),
    ...(query.uopId ? { AND: [{ OR: [{ authority_unit_id: query.uopId }, { uop_id: query.uopId }] }] } : {}),
    ...(query.yardId ? { yard_id: query.yardId } : {}),
    ...(query.search ? { vehicle_plate: { contains: query.search, mode: "insensitive" } } : {}),
    ...(query.scope
      ? {
          OR: [
            { branch_id: { in: [...query.scope.branchIds] } },
            { uop_id: { in: [...query.scope.branchIds] } },
            { yard_id: { in: [...query.scope.yardIds] } },
            { profile_id: { in: [...query.scope.authorityIds] } },
          ],
        }
      : {}),
  };
}

// A unidade de Órgãos e unidades ou, no processo antigo, a UOP de filial.
function uopReference(id: string | null): { readonly uopId?: string } {
  return id === null ? {} : { uopId: id };
}

function mapYardProcess(row: {
  readonly id: string;
  readonly status: string;
  readonly vehicle_plate: string | null;
  readonly entered_at: Date | null;
  readonly branch_id: string | null;
  readonly uop_id: string | null;
  readonly authority_unit_id: string | null;
  readonly yard_id: string | null;
  readonly profile_id: string;
  readonly service_order_id: string | null;
  readonly vehicle_type: { readonly name: string; readonly category: string } | null;
}): YardProcessSummary {
  const vehicleInspectionType = row.vehicle_type ? resolveYardVehicleInspectionType(row.vehicle_type) : undefined;

  return {
    id: row.id,
    status: row.status,
    hasServiceOrder: row.service_order_id !== null,
    profileId: row.profile_id,
    enteredAt: row.entered_at ?? undefined,
    ...(row.vehicle_plate === null ? {} : { vehiclePlate: row.vehicle_plate }),
    ...(vehicleInspectionType ? { vehicleInspectionType } : {}),
    ...(row.branch_id === null ? {} : { branchId: row.branch_id }),
    ...uopReference(row.authority_unit_id ?? row.uop_id),
    ...(row.yard_id === null ? {} : { yardId: row.yard_id }),
  };
}

export async function createPrismaImpoundChecklistLinkRepository(): Promise<RlsPrismaImpoundChecklistLinkRepository> {
  const { prisma } = await import("../../database/prisma.js");
  return new RlsPrismaImpoundChecklistLinkRepository(prisma);
}

function mapLink(record: {
  readonly id: string;
  readonly tenant_id: string;
  readonly process_id: string;
  readonly checklist_run_id: string;
  readonly link_source: string;
  readonly created_by: string | null;
  readonly created_at: Date;
}): ImpoundProcessChecklistLink {
  return {
    id: record.id,
    tenantId: record.tenant_id,
    processId: record.process_id,
    checklistRunId: record.checklist_run_id,
    linkSource: record.link_source as ChecklistLinkSource,
    createdBy: record.created_by ?? undefined,
    createdAt: record.created_at,
  };
}

function mapRun(
  record: {
    readonly id: string;
    readonly tenant_id: string;
    readonly template_id: string;
    readonly template_version: number;
    readonly status: string;
    readonly related_entity_type: string | null;
    readonly related_entity_id: string | null;
    readonly started_at: Date;
    readonly completed_at: Date | null;
    readonly reopened_from_run_id?: string | null;
    readonly role?: string | null;
    readonly execution_template_type?: string | null;
    readonly collection_justification?: string | null;
    readonly collection_justified_by?: string | null;
    readonly collection_justified_at?: Date | null;
  },
  templateName?: string,
  supersededByRunId?: string,
  currentRunId?: string,
  historical?: boolean,
): ChecklistRunSummary {
  return {
    id: record.id,
    tenantId: record.tenant_id,
    templateId: record.template_id,
    templateName: templateName ?? undefined,
    templateVersion: record.template_version,
    role: record.role ?? undefined,
    executionTemplateType: record.execution_template_type ?? undefined,
    collectionJustification: record.collection_justification ?? undefined,
    collectionJustifiedBy: record.collection_justified_by ?? undefined,
    collectionJustifiedAt: record.collection_justified_at ?? undefined,
    status: record.status,
    reopenedFromRunId: record.reopened_from_run_id ?? undefined,
    supersededByRunId,
    currentRunId,
    historical,
    relatedEntityType: record.related_entity_type ?? undefined,
    relatedEntityId: record.related_entity_id ?? undefined,
    startedAt: record.started_at,
    completedAt: record.completed_at ?? undefined,
  };
}
