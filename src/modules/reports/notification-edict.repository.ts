import { Prisma, type PrismaClient } from "@prisma/client";

import { withTenantRls } from "../../database/rls.js";
import { PrismaNotificationRepository, type EdictNotificationRow as VivoEdictRow } from "../impound/impound.notifications-prisma.repository.js";
import type { NotificationChannel, NotificationStatus } from "../impound/impound.notifications.types.js";
import { PROMOTION_LINK_RELATION, PROMOTION_TARGET_ENTITY_TYPE } from "../legacy-archive/legacy-archive-promotion.types.js";
import type { NotificationEdictDataset, NotificationEdictQuery, NotificationEdictRow } from "./notification-edict.types.js";

// B-LEG-M13-05a — repositório do edital mensal (leitura pura). Funde DOIS braços sob a MESMA janela de
// competência [from, toExclusive):
//   - vivo      → notificações COMPLEMENTARY_EDICT (projeção lean em impound.notifications-prisma.repository);
//   - histórico → registros do arquivo antigo (historical_records, tabela `veiculos`), MENOS os já promovidos
//                 a processo vivo (anti-duplicação via historical_links relation=promoted_to_work).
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
        status: input.status,
        allowedBranchIds: input.allowedBranchIds,
        allowedYardIds: input.allowedYardIds,
        unitIds: input.unitIds,
      });
      const vivoRows: NotificationEdictRow[] = vivo.map((row) => toVivoRow(row));
      const vivoProcessIds = [...new Set(vivoRows.map((row) => row.processId).filter((id): id is string => id !== null))];

      const historicoRows = await this.listHistorico(tx, input, vivoProcessIds);
      const rows = [...vivoRows, ...historicoRows];
      return { rows, total: rows.length };
    });
  }

  private async listHistorico(
    tx: Prisma.TransactionClient,
    input: NotificationEdictQuery,
    vivoProcessIds: string[],
  ): Promise<NotificationEdictRow[]> {
    // Portal (unitIds) e escopo SÓ de pátio (ou branch presente-mas-vazio) não têm filial no registro antigo
    // (HistoricalRecord só carrega branch_id) ⇒ braço histórico contribui NADA (fail-closed, documentado).
    // Status: o histórico é SEMPRE o substituto "DUE"; então ISSUED/WAIVED/FAILED ⇒ nada (documentado).
    if (input.status !== undefined && input.status !== "DUE") return [];
    const branchCondition: Prisma.Sql | null = (() => {
      if (input.unitIds !== undefined) return null;
      if (input.allowedBranchIds === undefined && input.allowedYardIds === undefined) return Prisma.sql``; // org-wide
      if (input.allowedBranchIds && input.allowedBranchIds.length > 0) {
        return Prisma.sql`AND hr.branch_id = ANY(${[...input.allowedBranchIds]}::uuid[])`;
      }
      return null; // yard-only ou branch vazio ⇒ nada
    })();
    if (branchCondition === null) return [];

    const antiDup = vivoProcessIds.length > 0
      ? Prisma.sql`AND NOT EXISTS (
          SELECT 1 FROM historical_links hl
          WHERE hl.tenant_id = hr.tenant_id AND hl.historical_record_id = hr.id
            AND hl.relation = ${PROMOTION_LINK_RELATION}
            AND hl.target_entity_type = ${PROMOTION_TARGET_ENTITY_TYPE}
            AND hl.target_entity_id = ANY(${vivoProcessIds}::uuid[])
        )`
      : Prisma.sql``;

    const rows = await tx.$queryRaw<HistoricoDbRow[]>`
      SELECT hr.id, hr.business_date, hr.payload
      FROM historical_records hr
      WHERE hr.tenant_id = ${input.tenantId}::uuid
        AND hr.source_table = 'veiculos'
        AND hr.record_class = ANY(${[...HISTORICO_RECORD_CLASSES]}::text[])
        AND hr.business_date >= ${input.from}
        AND hr.business_date < ${input.toExclusive}
        ${branchCondition}
        ${antiDup}
      ORDER BY hr.business_date DESC, hr.id ASC
    `;
    return rows.map((row) => toHistoricoRow(row));
  }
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
  readonly branchId?: string;
  // Espelho de HistoricalLink.promoted_to_work: se o id estiver entre os processos VIVOS da query, a linha sai.
  readonly promotedToProcessId?: string;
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
    const vivoRows = (this.vivo.get(input.tenantId) ?? [])
      .filter((seed) => seed.dueAt.getTime() >= input.from.getTime() && seed.dueAt.getTime() < input.toExclusive.getTime())
      .filter((seed) => input.status === undefined || seed.status === input.status)
      .filter((seed) => seedInScope(seed, input))
      .sort((left, right) => right.dueAt.getTime() - left.dueAt.getTime() || left.processId.localeCompare(right.processId))
      .map((seed): NotificationEdictRow => ({ arm: "vivo", processId: seed.processId, drv: seed.drv, ownerName: seed.ownerName, creditorName: seed.creditorName, plate: seed.plate, chassis: seed.chassis, brand: seed.brand, model: seed.model, color: seed.color, dueAt: seed.dueAt, status: seed.status, channel: seed.channel }));

    const promoted = new Set(vivoRows.map((row) => row.processId).filter((id): id is string => id !== null));
    const historicoActive = input.unitIds === undefined && (input.status === undefined || input.status === "DUE") && historicoBranchIds(input) !== null;
    const historicoRows = !historicoActive
      ? []
      : (this.historico.get(input.tenantId) ?? [])
          .filter((seed) => seed.dueAt.getTime() >= input.from.getTime() && seed.dueAt.getTime() < input.toExclusive.getTime())
          .filter((seed) => historicoBranchIds(input) === undefined || (seed.branchId !== undefined && seed.branchId !== null && historicoBranchIds(input)!.includes(seed.branchId)))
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

// undefined = org-wide; null = braço histórico NÃO participa; array = só essas filiais.
function historicoBranchIds(input: NotificationEdictQuery): readonly string[] | null | undefined {
  if (input.unitIds !== undefined) return null;
  if (input.allowedBranchIds === undefined && input.allowedYardIds === undefined) return undefined;
  if (input.allowedBranchIds && input.allowedBranchIds.length > 0) return [...input.allowedBranchIds];
  return null;
}