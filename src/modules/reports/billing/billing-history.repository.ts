import { Prisma, type PrismaClient } from "@prisma/client";
import { withTenantRls } from "../../../database/rls.js";

import { canAccessRequiredYard, type EffectiveUserAccessScope } from "../../core-saas/access-scope/user-access-scope.js";
import {
  historicalPayload,
  legacyCivilDate,
  projectHistoricalBillingRecord,
} from "./billing-history.adapter.js";
import {
  historicalServiceMapOrigin,
  historicalServiceReferences,
  resolveHistoricalServiceMap,
  type HistoricalServiceOrigin,
  type HistoricalServiceResolution,
} from "./billing-service-history-map.js";
import type { BillingVehiclesQuery } from "./billing.validators.js";
import type { HistoricalBillingRows } from "./billing.types.js";

interface HistoryPair {
  source_system: string;
  item_payload: Prisma.JsonValue;
  item_version: string;
  item_class: string;
  item_period: string;
  vehicle_id: string | null;
  vehicle_payload: Prisma.JsonValue | null;
  vehicle_version: string | null;
  vehicle_class: string | null;
  vehicle_period: string | null;
  branch_id: string | null;
  branch_name: string | null;
  yard_id: string | null;
  yard_name: string | null;
}

export async function listHistoricalVehicleBilling(
  client: PrismaClient,
  tenantId: string,
  scope: EffectiveUserAccessScope,
  query: BillingVehiclesQuery,
  cutoverDate: string | undefined,
  options?: { readonly reviewOnly: true },
): Promise<HistoricalBillingRows> {
  const result: HistoricalBillingRows = { rows: [], pendingReviewCount: 0 };
  if (cutoverDate && query.from >= cutoverDate && (!query.orderBy || query.orderBy === "payment")) return result;
  if (!scope.organizationWide && !scope.yardIds.size) return result;
  const dateField = query.orderBy === "entry" ? "ve_data_entrada"
    : query.orderBy === "exit" ? "ve_data_saida" : "ve_data_pagto";
  const yardScope = query.yardId
    ? Prisma.sql`AND yard.id = ${query.yardId}::uuid`
    : scope.organizationWide
      ? Prisma.empty
      : Prisma.sql`AND yard.id IN (${Prisma.join([...scope.yardIds].map((id) => Prisma.sql`${id}::uuid`))})`;
  const branchScope = query.branchId ? Prisma.sql`AND branch.id = ${query.branchId}::uuid` : Prisma.empty;

  // The archive origin key is unique per tenant/table. Use it to locate the vehicle, then
  // validate company and both payload versions before the projection can emit any money.
  const pairs = await withTenantRls(client, tenantId, (tx) => tx.$queryRaw<HistoryPair[]>`
    SELECT item.source_system,
           jsonb_build_object(
             'vei_id_veic', item.payload->'vei_id_veic', 'vei_empresa', item.payload->'vei_empresa',
             'vei_valunit', item.payload->'vei_valunit', 'vei_valtotal', item.payload->'vei_valtotal',
             'vei_quant_cobrada', item.payload->'vei_quant_cobrada', 'vei_descricao', item.payload->'vei_descricao',
             'vei_tipo_cobranca', item.payload->'vei_tipo_cobranca', 'vei_apagado', item.payload->'vei_apagado',
             'vei_selecionado', item.payload->'vei_selecionado'
           ) AS item_payload,
           item.payload_schema_version AS item_version, item.record_class AS item_class, item.period_state AS item_period,
           vehicle.id AS vehicle_id,
           jsonb_build_object(
             've_id', vehicle.payload->'ve_id', 've_empresa', vehicle.payload->'ve_empresa',
             've_apagado', vehicle.payload->'ve_apagado', 've_data_pagto', vehicle.payload->'ve_data_pagto',
             've_data_entrada', vehicle.payload->'ve_data_entrada', 've_data_saida', vehicle.payload->'ve_data_saida',
             've_veic_placa', vehicle.payload->'ve_veic_placa', 've_veic_marca', vehicle.payload->'ve_veic_marca',
             've_veic_modelo', vehicle.payload->'ve_veic_modelo',
             've_drv', vehicle.payload->'ve_drv', 've_prop_nome', vehicle.payload->'ve_prop_nome'
           ) AS vehicle_payload,
           vehicle.payload_schema_version AS vehicle_version,
           vehicle.record_class AS vehicle_class, vehicle.period_state AS vehicle_period,
           yard.id AS yard_id, yard.name AS yard_name,
           branch.id AS branch_id, branch.name AS branch_name
    FROM historical_records item
    LEFT JOIN historical_records vehicle
      ON vehicle.tenant_id = item.tenant_id AND vehicle.source_table = 'veiculos'
     AND vehicle.source_system = item.source_system AND vehicle.source_key = item.payload->>'vei_id_veic'
     AND (vehicle.payload->>'ve_empresa') = (item.payload->>'vei_empresa')
    LEFT JOIN LATERAL (
      SELECT (array_agg(DISTINCT map.target_id))[1] AS yard_id
      FROM legacy_record_maps map
      WHERE map.tenant_id = item.tenant_id AND map.source_system = item.source_system
        AND map.source_table = 'patios' AND map.target_model = 'Yard'
        AND map.source_key_normalized = vehicle.payload->>'ve_patio'
      HAVING count(DISTINCT map.target_id) = 1
    ) mapped ON true
    LEFT JOIN yards yard ON yard.tenant_id = item.tenant_id AND yard.id = mapped.yard_id
    LEFT JOIN branches branch ON branch.tenant_id = item.tenant_id
      AND branch.id = COALESCE(vehicle.branch_id, yard.branch_id)
    WHERE item.tenant_id = ${tenantId}::uuid AND item.source_table = 'veiculos_itens'
      AND item.payload->>'vei_apagado' IS DISTINCT FROM 'S'
      AND (
        (vehicle.payload->>${dateField}) IS NULL
        OR LEFT(vehicle.payload->>${dateField}, 10) !~ '^[1-9][0-9]{3}-(0[1-9]|1[0-2])-(0[1-9]|[12][0-9]|3[01])$'
        OR LEFT(vehicle.payload->>${dateField}, 10) BETWEEN ${query.from} AND ${query.to}
      )
      ${yardScope} ${branchScope}
    ORDER BY item.source_key
  `);
  for (const pair of pairs) {
    if (!canAccessRequiredYard(scope, pair.yard_id)) continue;
    const car = historicalPayload(pair.vehicle_payload);
    const date = legacyCivilDate(car[dateField]);
    const paidDate = legacyCivilDate(car.ve_data_pagto);
    if (cutoverDate && paidDate && paidDate >= cutoverDate) continue;
    if (date && (date < query.from || date > query.to)) continue;

    const projection = projectHistoricalBillingRecord({
      sourceSystem: pair.source_system, sourceTable: "veiculos_itens", schemaVersion: pair.item_version,
      recordClass: pair.item_class, periodState: pair.item_period, payload: pair.item_payload,
    }, pair.vehicle_id && pair.vehicle_version && pair.vehicle_class && pair.vehicle_period ? {
      sourceSystem: pair.source_system, sourceTable: "veiculos", schemaVersion: pair.vehicle_version,
      recordClass: pair.vehicle_class, periodState: pair.vehicle_period, payload: pair.vehicle_payload,
    } : undefined);

    if (projection.kind === "excluded") continue;
    if (options?.reviewOnly) {
      // A data legada permite localizar a ficha para conferência. A base de
      // Serviços só aceita fatos de caixa atribuíveis. Nenhum UUID é inferido.
      if (pair.item_class !== "test" && pair.vehicle_class !== "test"
        && pair.item_class !== "structure_only" && pair.vehicle_class !== "structure_only") {
        result.pendingReviewCount++;
      }
      continue;
    }
    if (projection.kind === "pending_review" || !date || !cutoverDate) {
      result.pendingReviewCount++;
      continue;
    }
    // The archived item records neither a live debt balance nor an adjustment/reversal act.
    if (query.situation || query.withAdjustment !== undefined) {
      result.pendingReviewCount++;
      continue;
    }
    result.rows.push({
      processId: `legacy:${pair.vehicle_id}`, source: "historical", amount: projection.amount, currency: "BRL",
      yardId: pair.yard_id, yardName: pair.yard_name, branchId: pair.branch_id, branchName: pair.branch_name,
      plate: archiveLabel(car.ve_veic_placa), brand: archiveLabel(car.ve_veic_marca), model: archiveLabel(car.ve_veic_modelo),
      removalDocumentNumber: archiveLabel(car.ve_drv), ownerName: archiveLabel(car.ve_prop_nome),
      enteredAt: legacyCivilDate(car.ve_data_entrada) ?? undefined, exitedAt: legacyCivilDate(car.ve_data_saida) ?? undefined,
      date, paymentDate: projection.paymentDate, description: projection.description, chargeType: projection.chargeType,
      quantity: projection.quantity, unitAmount: projection.unitAmount, selected: projection.selected,
    });
  }
  return result;
}

function archiveLabel(value: unknown): string | null {
  return typeof value === "string" ? value : null;
}

const serviceArchiveSelect = {
  source_table: true, source_key: true, payload_schema_version: true, payload: true,
} satisfies Prisma.HistoricalRecordSelect;

/** Nominal lookup for an already selected historical vehicle item. */
export async function readHistoricalServiceMap(
  client: PrismaClient,
  origin: HistoricalServiceOrigin,
  archivedVehicleItemKey: string,
): Promise<HistoricalServiceResolution> {
  return withTenantRls<HistoricalServiceResolution>(client, origin.tenant_id, async (tx) => {
    const item = await tx.historicalRecord.findFirst({
      where: { ...origin, source_table: "veiculos_itens", source_key: archivedVehicleItemKey },
      select: serviceArchiveSelect,
    });
    if (!item) return { kind: "pending_review", reason: "item_missing" };
    const refs = historicalServiceReferences(item);
    if (!refs) return { kind: "pending_review", reason: "item_mismatch" };

    const sources = await tx.historicalRecord.findMany({
      where: {
        ...origin,
        OR: [
          { source_table: "itens_planilha_setor", source_key: refs.sector.archivedKey },
          { source_table: "itens_planilha", source_key: refs.catalog.archivedKey },
        ],
      },
      select: serviceArchiveSelect,
    });
    const maps = await tx.legacyRecordMap.findMany({
      where: historicalServiceMapOrigin(origin, refs.catalog.key),
      select: {
        tenant_id: true, source_system: true, source_table: true, source_key: true,
        target_model: true, target_id: true, relation_type: true,
      },
      take: 2,
    });
    const result = resolveHistoricalServiceMap(origin, {
      item,
      sectors: sources.filter(({ source_table }) => source_table === "itens_planilha_setor"),
      catalogs: sources.filter(({ source_table }) => source_table === "itens_planilha"),
    }, maps);
    if (result.kind === "pending_review") return result;
    const target = await tx.serviceCatalog.findFirst({
      where: { tenant_id: origin.tenant_id, id: result.serviceId },
      select: { id: true },
    });
    return target ? result : { kind: "pending_review", reason: "target_missing" };
  });
}
