import type { Prisma } from "@prisma/client";

import { parseM01LegacyDate } from "../legacy-import/contracts/m01-load-contract.js";
import { resolveLegacyWallClock } from "../legacy-import/legacy-wall-clock.js";
import {
  PROMOTION_LINK_RELATION,
  PROMOTION_TARGET_ENTITY_TYPE,
} from "../legacy-archive/legacy-archive-promotion.types.js";
import type { MonthlyCustodyPosition, MonthlyCustodyWindow } from "./monthly-authority.custody.types.js";
import type { MonthlyAuthorityCustody } from "./monthly-authority.repository.js";
import type { MonthlyAuthorityFilters } from "./monthly-authority.validators.js";

export type MonthlyAuthorityHistoricalIdentity = {
  readonly tenantId: string;
  readonly recordId: string;
  readonly sourceSystem: string;
  readonly sourceTable: "veiculos";
  readonly sourceKey: string;
  readonly companyKey: string | null;
  readonly yardId: string;
};

type HistoricalFields = {
  readonly record_id: string;
  readonly source_system: string;
  readonly source_key: string;
  readonly yard_id: string;
  readonly yard_name: string;
  readonly unit_id: string | null;
  readonly unit_name: string | null;
  readonly vehicle_type_id: string | null;
  readonly vehicle_type_name: string | null;
  readonly promoted_process_id: string | null;
  readonly explicit_marker: boolean | null;
  readonly entry_date: string | null;
  readonly entry_time: string | null;
  readonly exit_date: string | null;
  readonly exit_time: string | null;
  readonly open_custody: boolean;
  readonly source_fields: Readonly<Record<string, unknown>>;
};

type HistoricalRead = {
  readonly tenantId: string;
  readonly window: MonthlyCustodyWindow;
  readonly timeZone: string;
  readonly allowedYardIds: readonly string[];
  readonly unitIds: readonly string[] | undefined;
  readonly filters: Pick<MonthlyAuthorityFilters, "branchId" | "vehicleTypeId" | "origin">;
};

function nonBlank(value: string | null): string | null {
  return value?.trim() || null;
}

function sourceText(value: unknown): string | null {
  if (typeof value === "string") return nonBlank(value);
  return typeof value === "number" && Number.isSafeInteger(value) ? String(value) : null;
}

// Equivalências explícitas de ve_status@2 (docs/migracao-legado/m01/estados.csv).
const legacyStatusLabels = new Map([
  ["1", "Em Pátio"], ["5", "Em Pátio"], ["6", "Retirado pelo Proprietário"],
  ["7", "Em Processo de Leilão"], ["8", "Leiloado"], ["9", "Débitos Quitados"],
  ["10", "Removido Outros Destinos"], ["11", "Liberado por Leilão"], ["12", "Liberado por Autoridade"],
  ["13", "Em Trânsito"], ["15", "Bloqueado"], ["16", "Furto/Roubo-Está no Pátio"],
  ["17", "Furto/Roubo-Está na Delegacia"], ["18", "Retirado por Oficial de Justiça/Juiz"],
  ["20", "Bloqueado (Em Leilão)"], ["21", "Preparação para Leilão"], ["23", "RENAJUD em Pátio"],
]);

function legacyTime(value: string | null): string | null {
  const match = /^(?:[01]\d|2[0-3]):[0-5]\d(?::[0-5]\d)?$/.exec(value?.trim() ?? "");
  if (!match) return null;
  return match[0].length === 5 ? `${match[0]}:00` : match[0];
}

function legacyInstant(value: string | null, clock: string | null, timeZone: string) {
  const day = parseM01LegacyDate(value, "9999-12-31");
  if (day.kind !== "valid") return null;
  const [y, m, d] = day.civilDate.split("-").map(Number) as [number, number, number];
  const time = legacyTime(clock);
  const [h, min, s] = (time ?? "00:00:00").split(":").map(Number) as [number, number, number];
  const wall = resolveLegacyWallClock(y, m, d, h, min, s, timeZone);
  // A data continua factual quando a hora da ficha falta ou não existe no fuso.
  const instantMs = wall.exists ? wall.instantMs : resolveLegacyWallClock(y, m, d, 0, 0, 0, timeZone).instantMs;
  return { at: new Date(instantMs), civilDate: day.civilDate, hasTime: time !== null && wall.exists };
}

function historicalPosition(row: HistoricalFields, window: MonthlyCustodyWindow, timeZone: string): MonthlyCustodyPosition {
  const entered = legacyInstant(row.entry_date, row.entry_time, timeZone);
  const recordedExit = legacyInstant(row.exit_date, row.exit_time, timeZone);
  const exitBeforeEntry = entered !== null && recordedExit !== null && (
    recordedExit.civilDate < entered.civilDate
    || (recordedExit.hasTime && entered.hasTime && recordedExit.at < entered.at)
  );
  const left = exitBeforeEntry ? null : recordedExit?.at ?? null;
  const entry = entered !== null && entered.at < window.toExclusive ? { at: entered.at, yardId: row.yard_id } : null;
  const exit = left !== null && left < window.toExclusive ? { at: left, yardId: row.yard_id } : null;
  const exitDate = nonBlank(row.exit_date);
  const hasNoExitDate = exitDate === null || /^0000-00-00(?:[ T]00:00:00)?$/.test(exitDate);
  const inYard = entry !== null && exit === null
    && (left !== null || (row.open_custody && hasNoExitDate));
  return {
    entry, exit, inYardId: inYard ? row.yard_id : null,
    recolhido: entry !== null && entry.at >= window.from,
    liberado: exit !== null && exit.at >= window.from,
    coverage: [],
  };
}

function projectHistory(row: HistoricalFields, request: HistoricalRead) {
  const fields = row.source_fields;
  const km = sourceText(fields.traveledKm);
  const identity: MonthlyAuthorityHistoricalIdentity = {
    tenantId: request.tenantId, recordId: row.record_id, sourceSystem: row.source_system,
    sourceTable: "veiculos", sourceKey: row.source_key, companyKey: sourceText(fields.companyKey), yardId: row.yard_id,
  };
  return {
    identity,
    promotedProcessId: row.promoted_process_id,
    authorityUnitId: row.unit_id,
    vehicleTypeId: row.vehicle_type_id,
    yardName: row.yard_name,
    authorityUnitName: row.unit_name,
    vehicleTypeName: row.vehicle_type_name,
    transferredFromPreviousAgreement: row.explicit_marker,
    position: historicalPosition(row, request.window, request.timeZone),
    vehicle: {
      plate: sourceText(fields.plate), brand: sourceText(fields.brand), model: sourceText(fields.model),
      drv: sourceText(fields.drv), chassis: sourceText(fields.chassis),
      status: legacyStatusLabels.get(sourceText(fields.status) ?? "") ?? null,
      calledTime: legacyTime(sourceText(fields.calledTime)), arrivalTime: legacyTime(sourceText(fields.arrivalTime)),
      traveledKm: km !== null && /^\d+(?:[.,]\d{1,3})?$/.test(km) ? km : null,
    },
  };
}

/** Dados internos da prestação. A projeção autorizada de pessoas, itens e DF-e usa a identidade composta. */
export type MonthlyAuthorityHistoricalRecord = ReturnType<typeof projectHistory>;

export async function readMonthlyAuthorityHistory(
  tx: Prisma.TransactionClient,
  request: HistoricalRead,
  authorizedLiveIds: readonly string[],
): Promise<MonthlyAuthorityHistoricalRecord[]> {
  const { tenantId, allowedYardIds, unitIds, filters } = request;
  if (allowedYardIds.length === 0 || unitIds?.length === 0) return [];
  const rows = await tx.$queryRaw<HistoricalFields[]>`
    WITH promotion_evidence AS (
      SELECT h.id AS record_id, m.target_id AS process_id, m.relation_type = '1:1' AS exact, FALSE AS explicit_promotion
      FROM historical_records h
      JOIN legacy_record_maps m ON m.tenant_id = h.tenant_id AND m.source_system = h.source_system
        AND m.source_table = h.source_table AND m.source_key = h.source_key
        AND m.target_model = 'ImpoundProcess'
      WHERE h.tenant_id = ${tenantId}::uuid AND h.source_table = 'veiculos'
      UNION ALL
      SELECT h.id, l.target_entity_id, l.match_confidence = 'exact', TRUE
      FROM historical_records h
      JOIN historical_links l ON l.tenant_id = h.tenant_id AND l.historical_record_id = h.id
        AND l.target_entity_type = ${PROMOTION_TARGET_ENTITY_TYPE} AND l.relation = ${PROMOTION_LINK_RELATION}
      WHERE h.tenant_id = ${tenantId}::uuid AND h.source_table = 'veiculos'
    ), promotion_targets AS (
      SELECT record_id, bool_or(explicit_promotion) AS explicit_promotion,
        CASE WHEN count(DISTINCT process_id) = 1 AND bool_or(exact) THEN (array_agg(process_id))[1] END AS process_id
      FROM promotion_evidence
      GROUP BY record_id
    ), promotion_owners AS (
      SELECT process_id FROM promotion_evidence GROUP BY process_id HAVING count(DISTINCT record_id) = 1
    )
    SELECT h.id AS record_id, h.source_system, h.source_key, y.id AS yard_id, y.name AS yard_name,
      u.id AS unit_id, u.name AS unit_name, v.id AS vehicle_type_id, v.name AS vehicle_type_name,
      p.process_id AS promoted_process_id,
      CASE h.payload->>'ve_trans_conv_ant' WHEN 'S' THEN TRUE WHEN 'N' THEN FALSE END AS explicit_marker,
      h.payload->>'ve_data_entrada' AS entry_date, h.payload->>'ve_hora_entrada' AS entry_time,
      h.payload->>'ve_data_saida' AS exit_date, h.payload->>'ve_hora_saida' AS exit_time,
      (h.period_state = 'open' AND h.record_class IN ('work', 'both')
        AND h.payload->>'ve_status' IN ('1', '5', '7', '8', '9', '12', '15', '16')
        AND h.payload->>'ve_confirmado' = 'S') IS TRUE AS open_custody,
      jsonb_build_object(
        'companyKey', h.payload->'ve_empresa', 'plate', h.payload->'ve_veic_placa',
        'brand', h.payload->'ve_veic_marca', 'model', h.payload->'ve_veic_modelo',
        'drv', h.payload->'ve_drv', 'chassis', h.payload->'ve_veic_chassi', 'status', h.payload->'ve_status',
        'calledTime', h.payload->'ve_hora_chamado', 'arrivalTime', h.payload->'ve_hora_chegada',
        'traveledKm', h.payload->'ve_km_percorrido'
      ) AS source_fields
    FROM historical_records h
    LEFT JOIN promotion_targets p ON p.record_id = h.id
    LEFT JOIN promotion_owners po ON po.process_id = p.process_id
    JOIN LATERAL (
      SELECT
        CASE WHEN count(DISTINCT m.target_id) FILTER (WHERE m.target_model = 'Yard') = 1
          AND bool_and(m.relation_type = '1:1') FILTER (WHERE m.target_model = 'Yard')
          THEN (array_agg(m.target_id) FILTER (WHERE m.target_model = 'Yard'))[1] END AS yard_id,
        CASE WHEN count(DISTINCT m.target_id) FILTER (WHERE m.target_model = 'AuthorityUnit') = 1
          AND bool_and(m.relation_type = '1:1') FILTER (WHERE m.target_model = 'AuthorityUnit')
          THEN (array_agg(m.target_id) FILTER (WHERE m.target_model = 'AuthorityUnit'))[1] END AS unit_id,
        CASE WHEN count(DISTINCT m.target_id) FILTER (WHERE m.target_model = 'VehicleType') = 1
          AND bool_and(m.relation_type = '1:1') FILTER (WHERE m.target_model = 'VehicleType')
          THEN (array_agg(m.target_id) FILTER (WHERE m.target_model = 'VehicleType'))[1] END AS vehicle_type_id
      FROM legacy_record_maps m
      JOIN (VALUES ('patios', 'Yard', 've_patio'), ('uop', 'AuthorityUnit', 've_uop'),
        ('tipo_veiculo_empresa', 'VehicleType', 've_tipo_veiculo')) AS dimension(source_table, target_model, field)
        ON m.source_table = dimension.source_table AND m.target_model = dimension.target_model
      WHERE m.tenant_id = h.tenant_id AND m.source_system = h.source_system
        AND btrim(h.payload->>dimension.field) ~ '^[0-9]+$'
        AND m.source_key_normalized = NULLIF(ltrim(btrim(h.payload->>dimension.field), '0'), '')
    ) mapped ON TRUE
    JOIN yards y ON y.tenant_id = h.tenant_id AND y.id = mapped.yard_id
    LEFT JOIN authority_units u ON u.tenant_id = h.tenant_id AND u.id = mapped.unit_id
    LEFT JOIN vehicle_types v ON v.tenant_id = h.tenant_id AND v.id = mapped.vehicle_type_id
    -- A carga M01 grava o processo encerrado sem entrada nativa nem OS.
    -- Nesse caso os fatos e a unidade pertencem à ficha histórica.
    LEFT JOIN impound_processes imported ON imported.tenant_id = h.tenant_id AND imported.id = p.process_id
      AND NOT p.explicit_promotion AND imported.status = 'CLOSED' AND imported.entered_at IS NULL
      AND imported.service_order_id IS NULL AND imported.yard_id = y.id
    WHERE h.tenant_id = ${tenantId}::uuid AND h.source_table = 'veiculos'
      AND h.record_class IN ('work', 'historical', 'both') AND h.payload->>'ve_apagado' = 'N'
      AND y.id = ANY(${allowedYardIds}::uuid[])
      AND (${unitIds === undefined} OR u.id = ANY(${unitIds ?? []}::uuid[]))
      AND (${filters.branchId ?? null}::uuid IS NULL OR COALESCE(h.branch_id, y.branch_id) = ${filters.branchId ?? null}::uuid)
      AND (${filters.vehicleTypeId ?? null}::uuid IS NULL OR v.id = ${filters.vehicleTypeId ?? null}::uuid)
      AND (p.record_id IS NULL OR (po.process_id IS NOT NULL
        AND (p.process_id = ANY(${authorizedLiveIds}::uuid[]) OR imported.id IS NOT NULL)))
      AND (${filters.origin ?? null}::text IS NULL OR p.process_id = ANY(${authorizedLiveIds}::uuid[])
        OR imported.origin_authority = ${filters.origin ?? null}::text)
  `;
  return rows.map((row) => projectHistory(row, request));
}

export function matchesPreviousAgreement(
  row: Pick<MonthlyAuthorityCustody, "transferredFromPreviousAgreement">,
  marker: boolean | undefined,
): boolean {
  return marker === undefined || row.transferredFromPreviousAgreement === marker;
}

export function composeMonthlyAuthorityCustody(
  live: readonly Omit<MonthlyAuthorityCustody, "transferredFromPreviousAgreement">[],
  history: readonly MonthlyAuthorityHistoricalRecord[],
): MonthlyAuthorityCustody[] {
  const promoted = new Map(history.flatMap((row) =>
    row.promotedProcessId === null ? [] : [[row.promotedProcessId, row] as const]));
  const ongoing = live.map((row) => ({
    ...row, transferredFromPreviousAgreement: promoted.get(row.processId)?.transferredFromPreviousAgreement ?? null,
  }));
  // Mantém a ficha no acervo autorizado para o financeiro, mesmo quando o processo vivo a representa.
  const representedByLive = new Set(live.map(({ processId }) => processId));
  const standalone = history.filter((row) => row.promotedProcessId === null || !representedByLive.has(row.promotedProcessId));
  const archived = standalone.flatMap((row) => {
    const { position, transferredFromPreviousAgreement } = row;
    if (position.entry === null && position.exit === null && position.inYardId === null) return [];
    return [{
      processId: row.promotedProcessId ?? row.identity.recordId,
      historicalRecordId: row.identity.recordId,
      position, transferredFromPreviousAgreement,
    }];
  });
  return [...ongoing, ...archived];
}
