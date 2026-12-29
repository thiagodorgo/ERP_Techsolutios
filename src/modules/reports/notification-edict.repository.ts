import { Prisma, type PrismaClient } from "@prisma/client";

import { withTenantRls } from "../../database/rls.js";
import { PrismaNotificationRepository, type EdictNotificationRow as VivoEdictRow } from "../impound/impound.notifications-prisma.repository.js";
import type { NotificationChannel, NotificationStatus } from "../impound/impound.notifications.types.js";
import { PROMOTION_LINK_RELATION, PROMOTION_TARGET_ENTITY_TYPE } from "../legacy-archive/legacy-archive-promotion.types.js";
import { LEGACY_ARCHIVE_SOURCE_SYSTEM } from "../legacy-archive/legacy-archive.types.js";
import type { NotificationEdictDataset, NotificationEdictQuery, NotificationEdictRow } from "./notification-edict.types.js";
import { civilMonthRangeUtc } from "./report.validators.js";

// B-LEG-M13-05a — repositório do edital mensal (leitura pura). Funde dois braços da mesma competência civil.
// No ERP, o braço vivo usa o fuso do processo e o histórico usa o da organização.
//   - vivo      → notificações COMPLEMENTARY_EDICT (projeção lean em impound.notifications-prisma.repository);
//   - histórico → registros do arquivo antigo (historical_records, tabela `veiculos`), MENOS os já promovidos
//                 a processo vivo (anti-duplicação via historical_links relation=promoted_to_work) e MENOS os
//                 excluídos no sistema antigo, que só mostrava ve_apagado = 'N' (marca vazia ou nula também não sai).
// Ordem final: TODAS as linhas vivas (na ordem canônica de notificação) SEGUIDAS das históricas (business_date
// DESC, id ASC) — sem reordenar o vivo em memória, para que a M-ED-04 (ordem da notificação) bata no braço vivo.
// NÃO pagina aqui: o conjunto é pequeno por contrato e o serviço fatia para a lista e consome TUDO no documento.

export interface NotificationEdictRepository {
  list(input: NotificationEdictQuery): Promise<NotificationEdictDataset>;
}

// Classes do arquivo antigo que efetivamente viram linha de edital (tabela `veiculos`): nunca test/structure_only.
const HISTORICO_RECORD_CLASSES = ["work", "historical", "both"] as const;

type HistoricoDbRow = {
  readonly id: string;
  readonly business_date: Date;
  readonly payload: Prisma.JsonValue;
};

export class PrismaNotificationEdictRepository implements NotificationEdictRepository {
  constructor(private readonly prismaClient: PrismaClient) {}

  list(input: NotificationEdictQuery): Promise<NotificationEdictDataset> {
    return withTenantRls(this.prismaClient, input.tenantId, async (tx) => {
      const vivo = await new PrismaNotificationRepository(tx).listEdictNotifications({
        tenantId: input.tenantId,
        kind: input.kind,
        from: input.from,
        toExclusive: input.toExclusive,
        ...(input.useProcessTimezone ? { processMonth: input.month } : {}),
        status: input.status,
        allowedBranchIds: input.allowedBranchIds,
        allowedYardIds: input.allowedYardIds,
        unitIds: input.unitIds,
      });
      const vivoRows: NotificationEdictRow[] = vivo.map((row) => toVivoRow(row));
      const historicoRows = await this.listHistorico(tx, input);
      const rows = [...vivoRows, ...historicoRows];
      return { rows, total: rows.length };
    });
  }

  private async listHistorico(
    tx: Prisma.TransactionClient,
    input: NotificationEdictQuery,

  ): Promise<NotificationEdictRow[]> {
    // Status: o histórico é SEMPRE o substituto "DUE"; então ISSUED/WAIVED/FAILED ⇒ nada (documentado).
    if (input.status !== undefined && input.status !== "DUE") return [];
    const scope = historicoScope(input);
    if (scope === null) return [];

    // O escopo do histórico promovido já é verificado pelo processo vivo em scopeCondition.
    // A notificação substitui a ficha em qualquer mês e estado. Consultar pelo elo evita
    // carregar todos os IDs vivos da organização para deduplicar só os históricos do mês.
    const antiDup = Prisma.sql`AND NOT EXISTS (
      SELECT 1 FROM historical_links hl
      JOIN process_notifications pn ON pn.tenant_id = hl.tenant_id AND pn.process_id = hl.target_entity_id
      WHERE hl.tenant_id = hr.tenant_id AND hl.historical_record_id = hr.id
        AND hl.relation = ${PROMOTION_LINK_RELATION}
        AND hl.target_entity_type = ${PROMOTION_TARGET_ENTITY_TYPE}
        AND pn.kind = ${input.kind}
    )`;

    // B-GRV-TESTES-914 — vínculo do registro antigo, calculado na consulta principal (chave T13 de
    // historical_records); a exclusividade do pátio (D-DONO-1812-EDITAL-HISTORICO-2) lê authority_unit_yards
    // numa consulta própria (segunda chave T13), fechada em tenant e is_active, contando TODOS os vínculos:
    //   1. promovido a processo vivo por EXATAMENTE um elo → escopo do processo (filial COALESCE(ip, pátio),
    //      pátio ip.yard_id, unidade wo.authority_unit_id, as junções do braço vivo); dois elos ou elo morto = nada;
    //   2. não promovido → filial hr.branch_id; pátio = destino ÚNICO do de-para `patios`→Yard do `ve_patio`;
    //      unidade = destino ÚNICO do de-para `uop`→AuthorityUnit do `ve_uop` (D-DONO-1812-EDITAL-HISTORICO-2: a
    //      unidade manda; registro SEM unidade entra pelo pátio só quando o vínculo ativo authority_unit_yards
    //      prova que o pátio atende UM único órgão — pátio compartilhado ou sem vínculo fica fora, nunca o
    //      default_yard_id);
    //   3. a chave antiga só vale com dígitos (sem zeros à esquerda, como normalizeLegacySourceKey) e diferente de 0.
    // Organização inteira: sem vínculo nenhum (igual a antes). Vínculo nulo nunca casa (fail-closed).
    const linked = scope.kind !== "organization";
    const legacyKey = (field: string) => Prisma.sql`(
      SELECT CASE WHEN k.v ~ '^[0-9]+$' AND k.v ~ '[1-9]' THEN ltrim(k.v, '0') END
      FROM (SELECT btrim(hr.payload->>${field}) AS v) k
    )`;
    const scopeJoins = linked
      ? Prisma.sql`
        LEFT JOIN LATERAL (
          SELECT count(*)::int AS n, (array_agg(hl.target_entity_id))[1] AS process_id
          FROM historical_links hl
          WHERE hl.tenant_id = hr.tenant_id AND hl.historical_record_id = hr.id
            AND hl.relation = ${PROMOTION_LINK_RELATION}
            AND hl.target_entity_type = ${PROMOTION_TARGET_ENTITY_TYPE}
        ) promo ON TRUE
        LEFT JOIN LATERAL (
          SELECT COALESCE(ip.branch_id, y.branch_id) AS branch_id, ip.yard_id, wo.authority_unit_id AS unit_id
          FROM impound_processes ip
          LEFT JOIN yards y ON y.tenant_id = ip.tenant_id AND y.id = ip.yard_id
          LEFT JOIN work_orders wo ON wo.tenant_id = ip.tenant_id AND wo.id = ip.service_order_id
          WHERE promo.n = 1 AND ip.tenant_id = hr.tenant_id AND ip.id = promo.process_id
        ) live ON TRUE
        LEFT JOIN LATERAL (
          SELECT CASE WHEN count(DISTINCT m.target_id) = 1 THEN (array_agg(m.target_id))[1] END AS yard_id
          FROM legacy_record_maps m
          JOIN yards ty ON ty.tenant_id = m.tenant_id AND ty.id = m.target_id
          WHERE m.tenant_id = hr.tenant_id AND m.source_system = ${LEGACY_ARCHIVE_SOURCE_SYSTEM}
            AND m.source_table = 'patios' AND m.target_model = 'Yard'
            AND m.source_key_normalized = ${legacyKey("ve_patio")}
        ) old_yard ON TRUE
        LEFT JOIN LATERAL (
          SELECT CASE WHEN count(DISTINCT m.target_id) = 1 THEN (array_agg(m.target_id))[1] END AS unit_id
          FROM legacy_record_maps m
          JOIN authority_units tu ON tu.tenant_id = m.tenant_id AND tu.id = m.target_id
          WHERE m.tenant_id = hr.tenant_id AND m.source_system = ${LEGACY_ARCHIVE_SOURCE_SYSTEM}
            AND m.source_table = 'uop' AND m.target_model = 'AuthorityUnit'
            AND m.source_key_normalized = ${legacyKey("ve_uop")}
        ) old_unit ON TRUE`
      : Prisma.sql``;
    // D-DONO-1812-EDITAL-HISTORICO-2 — o registro antigo SEM unidade entra pelo pátio só quando o vínculo
    // ativo authority_unit_yards prova que o pátio atende UM único órgão. A fonte explícita é o próprio
    // vínculo (nenhum campo na resposta). A contagem de órgãos usa TODOS os vínculos ativos do pátio,
    // antes do escopo da credencial; a unidade resolvida precisa cair no escopo autorizado e a unidade
    // informada com de-para inexistente/ambíguo continua fora (legacyKey de `ve_uop` nulo é que abre o
    // pátio como origem).
    const exclusiveYardUnits = scope.kind === "unit"
      ? await tx.$queryRaw<Array<{ yard_id: string; unit_id: string }>>`
          SELECT auy.yard_id::text AS yard_id, (array_agg(DISTINCT auy.unit_id))[1]::text AS unit_id
          FROM authority_unit_yards auy
          WHERE auy.tenant_id = ${input.tenantId}::uuid AND auy.is_active
          GROUP BY auy.yard_id
          HAVING count(DISTINCT auy.unit_id) = 1
        `
      : [];
    const yardUnitJoin = exclusiveYardUnits.length > 0
      ? Prisma.sql`LEFT JOIN LATERAL (
          SELECT vu.unit_id AS unit_id
          FROM (VALUES ${Prisma.join(exclusiveYardUnits.map(({ yard_id, unit_id }) => Prisma.sql`(${yard_id}::uuid, ${unit_id}::uuid)`))}) AS vu(yard_id, unit_id)
          WHERE vu.yard_id = old_yard.yard_id AND ${legacyKey("ve_uop")} IS NULL
        ) old_yard_unit ON TRUE`
      : Prisma.sql`LEFT JOIN LATERAL (SELECT NULL::uuid AS unit_id) old_yard_unit ON TRUE`;
    const scopeCondition = (() => {
      if (scope.kind === "organization") return Prisma.sql``;
      const promoted = Prisma.sql`COALESCE(promo.n, 0) > 0`;
      if (scope.kind === "unit") {
        return Prisma.sql`AND (CASE WHEN ${promoted} THEN live.unit_id ELSE COALESCE(old_unit.unit_id, old_yard_unit.unit_id) END) = ANY(${scope.unitIds}::uuid[])`;
      }
      const parts: Prisma.Sql[] = [];
      if (scope.branchIds.length > 0) {
        parts.push(Prisma.sql`(CASE WHEN ${promoted} THEN live.branch_id ELSE hr.branch_id END) = ANY(${scope.branchIds}::uuid[])`);
      }
      if (scope.yardIds.length > 0) {
        parts.push(Prisma.sql`(CASE WHEN ${promoted} THEN live.yard_id ELSE old_yard.yard_id END) = ANY(${scope.yardIds}::uuid[])`);
      }
      return Prisma.sql`AND COALESCE(${Prisma.join(parts, " OR ")}, FALSE)`;
    })();

    const rows = await tx.$queryRaw<HistoricoDbRow[]>`
      SELECT hr.id, hr.business_date, hr.payload
      FROM historical_records hr
      ${scopeJoins}
      ${yardUnitJoin}
      WHERE hr.tenant_id = ${input.tenantId}::uuid
        AND hr.source_table = 'veiculos'
        AND hr.record_class = ANY(${[...HISTORICO_RECORD_CLASSES]}::text[])
        AND hr.payload->>'ve_apagado' = 'N'
        AND hr.business_date >= ${input.from}
        AND hr.business_date < ${input.toExclusive}
        ${scopeCondition}
        ${antiDup}
      ORDER BY hr.business_date DESC, hr.id ASC
    `;
    return rows.map((row) => toHistoricoRow(row));
  }
}

// Escopo do braço histórico (o mesmo para o SQL e para o espelho em memória):
//   null = não participa (escopo presente e vazio); organization = sem filtro; unit = portal; scoped = console.
type HistoricoScope =
  | { readonly kind: "organization" }
  | { readonly kind: "unit"; readonly unitIds: string[] }
  | { readonly kind: "scoped"; readonly branchIds: string[]; readonly yardIds: string[] };

function historicoScope(input: NotificationEdictQuery): HistoricoScope | null {
  if (input.unitIds !== undefined) {
    return input.unitIds.length > 0 ? { kind: "unit", unitIds: [...input.unitIds] } : null;
  }
  if (input.allowedBranchIds === undefined && input.allowedYardIds === undefined) return { kind: "organization" };
  const branchIds = [...(input.allowedBranchIds ?? [])];
  const yardIds = [...(input.allowedYardIds ?? [])];
  if (branchIds.length === 0 && yardIds.length === 0) return null;
  return { kind: "scoped", branchIds, yardIds };
}

function toVivoRow(row: VivoEdictRow): NotificationEdictRow {
  return {
    arm: "vivo",
    processId: row.process_id,
    drv: row.removal_document_number,
    ownerName: row.owner_name,
    creditorName: row.creditor_name,
    plate: row.vehicle_plate,
    chassis: row.vehicle_chassis,
    brand: row.vehicle_brand,
    model: row.vehicle_model,
    color: row.vehicle_color,
    dueAt: row.due_at,
    status: row.status as NotificationStatus,
    channel: (row.channel ?? null) as NotificationChannel | null,
  };
}

function toHistoricoRow(row: HistoricoDbRow): NotificationEdictRow {
  const payload = row.payload;
  return {
    arm: "historico",
    processId: null,
    drv: payloadString(payload, "ve_drv"),
    ownerName: payloadString(payload, "ve_prop_nome"),
    creditorName: null, // limitação documentada do arquivo antigo (o credor não tem coluna própria)
    plate: payloadString(payload, "ve_veic_placa"),
    chassis: payloadString(payload, "ve_veic_chassi"),
    brand: payloadString(payload, "ve_veic_marca"),
    model: payloadString(payload, "ve_veic_modelo"),
    color: payloadString(payload, "ve_veic_cor"),
    dueAt: row.business_date,
    status: "DUE", // substituto
    channel: "EDICT", // substituto
  };
}

function payloadString(payload: Prisma.JsonValue, key: string): string | null {
  if (payload === null || typeof payload !== "object" || Array.isArray(payload)) return null;
  const value = (payload as Record<string, unknown>)[key];
  return typeof value === "string" ? value : null;
}

// ── InMemory (dev/test) ────────────────────────────────────────────────────────────────────────────────────────
// Espelho SEM banco do mesmo predicado (vivo fail-closed antes do histórico), para os testes de contrato do
// serviço/documento. A ordem espelha o SQL: vivo (due_at DESC, tiebreak processo) + histórico (due_at DESC);
// o empate histórico usa a estabilidade do sort (ordem de inserção) como substituto do `id` do registro.
export type NotificationEdictVivoSeed = {
  readonly processId: string;
  readonly drv: string | null;
  readonly ownerName: string | null;
  readonly creditorName: string | null;
  readonly plate: string | null;
  readonly chassis: string | null;
  readonly brand: string | null;
  readonly model: string | null;
  readonly color: string | null;
  readonly dueAt: Date;
  readonly timeZone?: string;
  readonly status: NotificationStatus;
  readonly channel: NotificationChannel | null;
  readonly branchId?: string;
  readonly yardId?: string;
  readonly unitId?: string;
};

export type NotificationEdictHistoricoSeed = {
  readonly drv: string | null;
  readonly ownerName: string | null;
  readonly plate: string | null;
  readonly chassis: string | null;
  readonly brand: string | null;
  readonly model: string | null;
  readonly color: string | null;
  readonly dueAt: Date;
  // `ve_apagado` do registro antigo; só `N` sai no edital (mesmo predicado do SQL).
  readonly deletionMark?: string | null;
  readonly branchId?: string;
  // B-GRV-TESTES-914: vínculo JÁ resolvido (o espelho não reimplementa o de-para): pátio do `ve_patio` e unidade
  // do `ve_uop`, cada um só quando o de-para tem destino único na organização.
  readonly yardId?: string;
  readonly unitId?: string;
  // Espelho de HistoricalLink.promoted_to_work: edital vivo no escopo substitui a ficha em qualquer mês.
  readonly promotedToProcessId?: string;
  // Escopo do processo vivo do promovido (filial, pátio e unidade da OS); ausente com promoção = sem escopo.
  readonly promotedScope?: { readonly branchId?: string; readonly yardId?: string; readonly unitId?: string };
};

export class InMemoryNotificationEdictRepository implements NotificationEdictRepository {
  private vivo = new Map<string, NotificationEdictVivoSeed[]>();
  private historico = new Map<string, NotificationEdictHistoricoSeed[]>();
  lastQuery: NotificationEdictQuery | undefined;

  setVivo(tenantId: string, seeds: readonly NotificationEdictVivoSeed[]): void {
    this.vivo.set(tenantId, [...seeds]);
  }

  setHistorico(tenantId: string, seeds: readonly NotificationEdictHistoricoSeed[]): void {
    this.historico.set(tenantId, [...seeds]);
  }

  reset(): void {
    this.vivo.clear();
    this.historico.clear();
    this.lastQuery = undefined;
  }

  async list(input: NotificationEdictQuery): Promise<NotificationEdictDataset> {
    this.lastQuery = input;
    const scopedVivo = (this.vivo.get(input.tenantId) ?? []).filter((seed) => seedInScope(seed, input));
    const vivoRows = scopedVivo
      .filter((seed) => {
        const { from, toExclusive } = input.useProcessTimezone && seed.timeZone
          ? civilMonthRangeUtc(input.month, seed.timeZone)
          : input;
        return seed.dueAt >= from && seed.dueAt < toExclusive;
      })
      .filter((seed) => input.status === undefined || seed.status === input.status)
      .sort((left, right) => right.dueAt.getTime() - left.dueAt.getTime() || left.processId.localeCompare(right.processId))
      .map((seed): NotificationEdictRow => ({ arm: "vivo", processId: seed.processId, drv: seed.drv, ownerName: seed.ownerName, creditorName: seed.creditorName, plate: seed.plate, chassis: seed.chassis, brand: seed.brand, model: seed.model, color: seed.color, dueAt: seed.dueAt, status: seed.status, channel: seed.channel }));

    const promoted = new Set(scopedVivo.map((seed) => seed.processId));
    const scope = historicoScope(input);
    const historicoActive = (input.status === undefined || input.status === "DUE") && scope !== null;
    const historicoRows = !historicoActive
      ? []
      : (this.historico.get(input.tenantId) ?? [])
          .filter((seed) => seed.dueAt.getTime() >= input.from.getTime() && seed.dueAt.getTime() < input.toExclusive.getTime())
          .filter((seed) => seed.deletionMark === "N")
          .filter((seed) => historicoSeedInScope(seed, scope))
          .filter((seed) => seed.promotedToProcessId === undefined || !promoted.has(seed.promotedToProcessId))
          .sort((left, right) => right.dueAt.getTime() - left.dueAt.getTime())
          .map((seed): NotificationEdictRow => ({ arm: "historico", processId: null, drv: seed.drv, ownerName: seed.ownerName, creditorName: null, plate: seed.plate, chassis: seed.chassis, brand: seed.brand, model: seed.model, color: seed.color, dueAt: seed.dueAt, status: "DUE", channel: "EDICT" }));

    const rows = [...vivoRows, ...historicoRows];
    return { rows, total: rows.length };
  }
}

function seedInScope(seed: NotificationEdictVivoSeed, input: NotificationEdictQuery): boolean {
  if (input.unitIds !== undefined) return seed.unitId !== undefined && input.unitIds.includes(seed.unitId);
  if (!input.allowedBranchIds && !input.allowedYardIds) return true;
  const branchIds = input.allowedBranchIds ?? [];
  const yardIds = input.allowedYardIds ?? [];
  if (branchIds.length === 0 && yardIds.length === 0) return false;
  return (seed.branchId !== undefined && branchIds.includes(seed.branchId)) || (seed.yardId !== undefined && yardIds.includes(seed.yardId));
}

// Mesmo predicado do SQL: o promovido toma o escopo do processo vivo; o não promovido, o do registro antigo.
function historicoSeedInScope(seed: NotificationEdictHistoricoSeed, scope: HistoricoScope | null): boolean {
  if (scope === null) return false;
  if (scope.kind === "organization") return true;
  const linked = seed.promotedToProcessId !== undefined
    ? seed.promotedScope ?? {}
    : { branchId: seed.branchId, yardId: seed.yardId, unitId: seed.unitId };
  if (scope.kind === "unit") return linked.unitId !== undefined && scope.unitIds.includes(linked.unitId);
  return (linked.branchId !== undefined && scope.branchIds.includes(linked.branchId))
    || (linked.yardId !== undefined && scope.yardIds.includes(linked.yardId));
}
