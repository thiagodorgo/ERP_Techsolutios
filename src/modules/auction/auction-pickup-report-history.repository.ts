import type { Prisma } from "@prisma/client";

import type { EffectiveUserAccessScope } from "../core-saas/access-scope/user-access-scope.js";
import type { LegacyArchivePayloadFor } from "../legacy-archive/legacy-archive.types.js";
import {
  composeM01SourceInstant, m01LegacyWallTimeExists, parseM01LegacyDate, parseM01LegacyTime,
} from "../legacy-import/contracts/m01-load-contract.js";
import { maskName } from "../parties/party.dto.js";
import { projectHistoricalDfe } from "./auction-pickup-report-history-dfe.js";
import { classifyHistoricalPickup } from "./auction-pickup-report-history-eligibility.js";
import type { AuctionPickupReportFilters, AuctionPickupReportRow } from "./auction-pickup-report.types.js";
import { normalizePickupPlate } from "./auction-pickup-report.validators.js";
import { AuctionError } from "./auction.types.js";

type Vehicle = LegacyArchivePayloadFor<"veiculos">;
type HistoricalPickup = {
  id: string;
  sourceTable: string;
  periodState: string;
  vehicle: Vehicle;
  held: boolean;
  amountPendingReview: boolean;
  yardId: string | null;
  yardName: string | null;
  branchId: string | null;
  branchName: string | null;
};
type ScopedHistoricalPickup = { allowed: boolean } & (HistoricalPickup | { id: null });

export async function listHistoricalPickups(
  tx: Prisma.TransactionClient,
  tenantId: string,
  scope: EffectiveUserAccessScope,
  filters: AuctionPickupReportFilters,
  cutoverDate: string | undefined,
) {
  const candidates = await tx.$queryRaw<ScopedHistoricalPickup[]>`
    WITH scope AS (
      SELECT ${scope.organizationWide}::boolean AS organization_wide,
             ${[...scope.yardIds]}::uuid[] AS yard_ids,
             ${[...scope.branchIds]}::uuid[] AS branch_ids
    ),
    requested_reach AS (
      SELECT (
        (${filters.yardId ?? null}::uuid IS NULL OR EXISTS (
          SELECT 1 FROM yards y
          WHERE y.tenant_id = ${tenantId}::uuid AND y.id = ${filters.yardId ?? null}::uuid
            AND (s.organization_wide OR y.id = ANY(s.yard_ids) OR y.branch_id = ANY(s.branch_ids))
        ))
        AND (${filters.branchId ?? null}::uuid IS NULL OR EXISTS (
          SELECT 1 FROM branches b
          WHERE b.tenant_id = ${tenantId}::uuid AND b.id = ${filters.branchId ?? null}::uuid
            AND (s.organization_wide OR b.id = ANY(s.branch_ids) OR EXISTS (
              SELECT 1 FROM yards y
              WHERE y.tenant_id = b.tenant_id AND y.branch_id = b.id AND y.id = ANY(s.yard_ids)
            ))
        ))
      ) AS allowed FROM scope s
    ),
    pickup_rows AS (
      SELECT h.id, h.source_table AS "sourceTable", h.period_state AS "periodState",
             y.id AS "yardId", y.name AS "yardName", f.id AS "branchId", f.name AS "branchName",
             jsonb_build_object(
               've_status', h.payload->'ve_status', 've_leilao_lote', h.payload->'ve_leilao_lote',
               've_veic_lacre', h.payload->'ve_veic_lacre', 've_veic_placa', h.payload->'ve_veic_placa',
               've_veic_marca', h.payload->'ve_veic_marca', 've_veic_modelo', h.payload->'ve_veic_modelo',
               've_veic_cor', h.payload->'ve_veic_cor', 've_data_entrada', h.payload->'ve_data_entrada',
               've_hora_entrada', h.payload->'ve_hora_entrada', 've_data_saida', h.payload->'ve_data_saida',
               've_hora_saida', h.payload->'ve_hora_saida', 've_prop_nome', h.payload->'ve_prop_nome',
               've_num_dfe', h.payload->'ve_num_dfe',
               've_tipo_dfe', h.payload->'ve_tipo_dfe', 've_data_dfe', h.payload->'ve_data_dfe'
             ) AS vehicle,
             (NULLIF(btrim(h.payload->>'ve_valor'), '') IS NOT NULL OR
              NULLIF(btrim(h.payload->>'ve_valor_pago'), '') IS NOT NULL) AS "amountPendingReview",
             EXISTS (
               SELECT 1 FROM legacy_import_issues i
               WHERE i.tenant_id = h.tenant_id AND i.import_batch_id = h.import_batch_id
                 AND i.source_table = h.source_table AND i.state = 'open' AND i.severity <> 'info'
                 AND i.source_key_ref = encode(sha256(convert_to(
                   concat_ws(chr(10), h.source_system, h.source_table, h.source_key), 'UTF8'
                 )), 'hex')
             ) AS held
      FROM historical_records h
      JOIN legacy_import_batches b ON b.tenant_id = h.tenant_id AND b.id = h.import_batch_id
      CROSS JOIN scope s
      LEFT JOIN LATERAL (
        SELECT (array_agg(DISTINCT m.target_id))[1] AS mapped_yard_id
        FROM legacy_record_maps m
        WHERE m.tenant_id = h.tenant_id AND m.source_system = h.source_system
          AND m.source_table = 'patios' AND m.target_model = 'Yard'
          AND m.source_key_normalized = CASE
            WHEN btrim(h.payload->>'ve_patio') ~ '^[0-9]+$'
            THEN regexp_replace(btrim(h.payload->>'ve_patio'), '^0+(?=[0-9])', '')
          END
        HAVING count(DISTINCT m.target_id) = 1
      ) hy ON TRUE
      LEFT JOIN yards y ON y.tenant_id = h.tenant_id AND y.id = hy.mapped_yard_id
      LEFT JOIN branches f ON f.tenant_id = h.tenant_id AND f.id = h.branch_id
      WHERE h.tenant_id = ${tenantId}::uuid AND h.source_table = 'veiculos' AND b.state = 'done'
        AND h.record_class NOT IN ('test', 'structure_only') AND h.payload->>'ve_apagado' = 'N'
        AND h.payload->>'ve_status' = '11'
        AND (s.organization_wide OR f.id = ANY(s.branch_ids) OR y.id = ANY(s.yard_ids))
        AND (${filters.yardId ?? null}::uuid IS NULL OR y.id = ${filters.yardId ?? null}::uuid)
        AND (${filters.branchId ?? null}::uuid IS NULL OR h.branch_id = ${filters.branchId ?? null}::uuid)
    )
    SELECT r.allowed, p.* FROM requested_reach r LEFT JOIN pickup_rows p ON r.allowed
  `;

  if (!candidates[0].allowed) throw new AuctionError(404, "NOT_FOUND", "not_found", "Recurso não encontrado.");
  const rows: AuctionPickupReportRow[] = [];
  let pendingReviewCount = 0;
  for (const candidate of candidates) {
    if (candidate.id === null) continue;
    if (!cutoverDate) {
      throw new AuctionError(503, "SERVICE_UNAVAILABLE", "legacy_m14_cutover_date_missing", "Data de corte do acervo indisponível.");
    }
    const { vehicle } = candidate;
    const releasedAt = historicalInstant(vehicle.ve_data_saida, vehicle.ve_hora_saida, cutoverDate);
    const status = vehicle.ve_status;
    const eligibility = classifyHistoricalPickup({
      sourceTable: candidate.sourceTable,
      batchStatus: "done", // Garantido pelo filtro do lote na consulta.
      vehicleStatus: typeof status === "string" || typeof status === "number" ? status : null,
      releasedAt,
      periodBlocked: candidate.periodState !== "closed" && candidate.periodState !== "historical",
      issues: candidate.held ? [{ state: "open", severity: "review" }] : [],
    }, filters);
    if (eligibility === "outside" || !releasedAt) continue;

    const plate = label(vehicle.ve_veic_placa);
    if (filters.plate && normalizePickupPlate(plate ?? "") !== filters.plate) continue;
    const dfe = projectHistoricalDfe(vehicle, cutoverDate);
    if (filters.dfe && dfe?.number !== filters.dfe) continue;
    if (filters.status === "dfe_missing" && dfe?.number != null) continue;
    if (eligibility === "pending_review") {
      pendingReviewCount++;
      continue;
    }

    rows.push({
      id: candidate.id, processId: null, eventId: null, lotNumber: label(vehicle.ve_leilao_lote),
      seal: label(vehicle.ve_veic_lacre), plate, brand: label(vehicle.ve_veic_marca),
      model: label(vehicle.ve_veic_modelo), color: label(vehicle.ve_veic_cor),
      vehicleType: null, removalDocument: null, chassis: null,
      processStatus: null, ownerName: null, uopName: null,
      yardId: candidate.yardId, yardName: candidate.yardName,
      branchId: candidate.branchId, branchName: candidate.branchName,
      enteredAt: historicalInstant(vehicle.ve_data_entrada, vehicle.ve_hora_entrada, cutoverDate),
      releasedAt, dfe, transportModality: null, soldAmount: null,
      historical: {
        // Na situação 11, o nome cadastrado na ficha é o do arrematante.
        buyer: maskName(typeof vehicle.ve_prop_nome === "string" ? vehicle.ve_prop_nome.trim() : undefined),
        amountPendingReview: candidate.amountPendingReview,
      },
    });
  }
  return { rows, pendingReviewCount };
}

function historicalInstant(date: unknown, time: unknown, cutoverDate: string): Date | null {
  const day = parseM01LegacyDate(date, cutoverDate);
  if (day.kind !== "valid") return null;
  const hour = parseM01LegacyTime(time);
  if (!m01LegacyWallTimeExists(day.civilDate, hour)) return null;
  return new Date(composeM01SourceInstant(day.civilDate, hour).instantUtc);
}

function label(value: unknown): string | null {
  if (typeof value === "number" && Number.isSafeInteger(value)) return String(value);
  return typeof value === "string" ? value.trim() || null : null;
}
