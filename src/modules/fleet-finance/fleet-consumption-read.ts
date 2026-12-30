import type { Prisma } from "@prisma/client";
import { deriveBusinessDate, parseBusinessDate } from "../../config/business-time.js";
import { env } from "../../config/env.js";
import { withTenantRls } from "../../database/rls.js";
import { readEffectiveReachInTx } from "../core-saas/access-scope/effective-reach.js";
import { canSeeFinancialRow, UUID_RE } from "../financial-entries/financial-yard-scope.js";
import { FuelLogError } from "../fuel-logs/fuel-log.types.js";
import { fleetCostDetails, groupFleetCost, summarizeFleetConsumption, type FleetConsumptionSource } from "./fleet-consumption.js";

type DriverRecovery = Extract<FleetConsumptionSource, { sourceType: "driver_recovery" }>;

function cents(value: { mul(n: number): { toDecimalPlaces(n: number): { toNumber(): number } } } | null): number {
  return value?.mul(100).toDecimalPlaces(0).toNumber() ?? 0;
}

export async function readFleetConsumption(
  actor: { tenantId: string; userId: string },
  query: Record<string, unknown>,
  workOrder?: {
    readonly id: string;
    readonly yardId: string | null;
    readonly expenseLinks: "all" | "own" | "none";
  },
) {
  if (env.CORE_SAAS_PERSISTENCE !== "prisma") {
    throw new FuelLogError(503, "FUEL_LOG_INVALID", "fleet_consumption_unavailable", "A leitura de consumo requer dados persistidos da Frota.");
  }
  const { prisma } = await import("../../database/prisma.js");
  const { tenantId, userId } = actor;
  const today = deriveBusinessDate(new Date());
  const window = workOrder ? undefined : consumptionPeriod(query, today);
  const period = window?.instant;
  const civilDayPeriod = window?.civilDay;

  return withTenantRls(prisma, tenantId, async (tx) => {
    const scope = UUID_RE.test(userId) ? await readEffectiveReachInTx(tx, { tenantId, userId }) : undefined;
    if (!workOrder && !scope) throw new FuelLogError(403, "FUEL_LOG_INVALID", "fleet_scope_required", "O consumo da frota exige um usuário da organização.");
    const damageIds = workOrder
      ? (await tx.damage.findMany({
          where: { tenant_id: tenantId, work_order_id: workOrder.id, is_active: true }, select: { id: true },
        })).map(({ id }) => id)
      : undefined;
    const fuel = await tx.fuelLog.findMany({
      where: { tenant_id: tenantId, is_active: true, fueled_at: period, work_order_id: workOrder?.id },
      select: { id: true, fueled_at: true, payment_mode: true, station_type: true, total_value: true, vehicle_id: true },
    });
    const maintenance = await tx.maintenanceOrder.findMany({
      where: {
        tenant_id: tenantId, is_active: true, status: "concluida", completed_at: period, expense_item_id: null,
        ...(damageIds ? { damage_id: { in: damageIds } } : {}),
      },
      select: {
        id: true, completed_at: true, vehicle_id: true, cost: true, damage_id: true,
        items: { where: { tenant_id: tenantId, is_active: true, deleted_at: null }, select: { item_type: true, unit_value: true, quantity: true } },
      },
    });
    const approvedReport = { tenant_id: tenantId, status: { in: ["approved_manager", "approved_finance", "scheduled_for_payment", "paid"] } };
    const expenses = await tx.expenseItem.findMany({
      where: {
        tenant_id: tenantId, withdrawn_at: null, vehicle_id: { not: null }, spent_at: period,
        OR: [
          { report: approvedReport, ...(damageIds ? { fleet_effect_kind: "damage", fleet_effect_id: { in: damageIds } } : {}) },
          { fleet_effect_kind: "maintenance_order", report: { tenant_id: tenantId, work_order_id: workOrder?.id } },
        ],
      },
      select: {
        id: true, spent_at: true, amount: true, vehicle_id: true, category_key: true, fleet_effect_kind: true, fleet_effect_id: true,
        report_id: true, report: { select: { employee_user_id: true, work_order: { select: { yard_id: true } } } },
      },
    });
    const repairedDamageIds = maintenance.flatMap((row) => row.damage_id ? [row.damage_id] : []);
    const damagesFromExpenses = repairedDamageIds.length === 0 ? [] : await tx.expenseItem.findMany({
      where: {
        tenant_id: tenantId, withdrawn_at: null, fleet_effect_kind: "damage", fleet_effect_id: { in: repairedDamageIds }, report: approvedReport,
      },
      select: { fleet_effect_id: true },
    });
    const damageCostsInExpenses = new Set(damagesFromExpenses.map((row) => row.fleet_effect_id));
    const recoveries = period ? await readRecoveries(tx, tenantId, period) : [];
    const fines = civilDayPeriod ? await tx.fine.findMany({
      where: { tenant_id: tenantId, is_active: true, status: { notIn: ["cancelada", "deferida"] }, data_infracao: civilDayPeriod },
      select: { id: true, vehicle_id: true, data_infracao: true, valor: true },
    }) : [];
    const policies = civilDayPeriod ? await tx.insurancePolicy.findMany({
      where: { tenant_id: tenantId, is_active: true, status: { not: "cancelada" }, vigencia_inicio: civilDayPeriod },
      select: { id: true, vehicle_id: true, vigencia_inicio: true, valor: true },
    }) : [];
    const titles = await tx.financialTitle.findMany({
      where: {
        tenant_id: tenantId, direction: "payable", deleted_at: null,
        OR: [
          { source_type: "fuel_log", source_id: { in: fuel.map(({ id }) => id) } },
          { source_type: "maintenance_order", source_id: { in: maintenance.map(({ id }) => id) } },
          { source_type: "fine", source_id: { in: fines.map(({ id }) => id) } },
          { source_type: "insurance_policy", source_id: { in: policies.map(({ id }) => id) } },
        ],
      },
      select: { source_type: true, source_id: true, yard_id: true },
    });
    // Só o pátio gravado no título documenta o gasto. Divergência entre títulos deixa a origem sem pátio definido.
    const yards = new Map<string, string | null>();
    for (const title of titles) {
      const key = `${title.source_type}/${title.source_id}`;
      yards.set(key, !yards.has(key) || yards.get(key) === title.yard_id ? title.yard_id : null);
    }
    const canCount = (yardId: string | null) => Boolean(workOrder) || canSeeFinancialRow(scope, yardId);
    const exits = await tx.stockMovement.findMany({
      where: { tenant_id: tenantId, source_type: "fuel_log", source_id: { in: fuel.filter((row) => row.station_type === "internal").map(({ id }) => id) }, type: "saida" },
      select: { source_id: true, quantidade_sinalizada: true, unit_cost: true },
    });
    const stockCosts = new Map(exits.flatMap((exit) => exit.unit_cost === null || exit.source_id === null
      ? [] : [[exit.source_id, cents(exit.unit_cost.mul(exit.quantidade_sinalizada.abs()))] as const]));
    const sources: FleetConsumptionSource[] = [];
    const unpricedFuel: { readonly id: string; readonly yardId: string | null }[] = [];
    for (const row of fuel) {
      const yardId = yards.get(`fuel_log/${row.id}`) ?? null;
      if (!canCount(yardId)) continue;
      const amountCents = row.station_type === "internal" ? stockCosts.get(row.id) : cents(row.total_value);
      if (amountCents === undefined) {
        unpricedFuel.push({ id: row.id, yardId });
        continue;
      }
      sources.push({
        sourceType: "fuel_log", sourceId: row.id, vehicleId: row.vehicle_id, yardId, incurredAt: row.fueled_at,
        fuelOrigin: row.payment_mode === "expense_report" ? "expense_report" : row.station_type === "internal" ? "own_tank" : "external_station",
        amountCents,
      });
    }
    for (const row of maintenance) {
      const yardId = yards.get(`maintenance_order/${row.id}`) ?? null;
      if (row.completed_at === null || damageCostsInExpenses.has(row.damage_id) || !canCount(yardId)) continue;
      const totals = { service: 0, product: 0, stock: 0 };
      for (const item of row.items) {
        const type = item.item_type;
        if (type === "service" || type === "product" || type === "stock") {
          totals[type] += cents(item.unit_value.mul(item.quantity));
        }
      }
      sources.push({
        sourceType: "maintenance_order", sourceId: row.id, vehicleId: row.vehicle_id, yardId, incurredAt: row.completed_at,
        serviceCents: row.items.length === 0 ? cents(row.cost) : totals.service,
        purchasedPartsCents: totals.product, stockPartsUsedCents: totals.stock,
      });
    }
    for (const row of expenses) {
      const yardId = row.fleet_effect_kind === "maintenance_order" ? row.report.work_order?.yard_id ?? null : null;
      if (row.vehicle_id === null || !canCount(yardId)) continue;
      sources.push({
        sourceType: "expense_report_item", sourceId: row.id, vehicleId: row.vehicle_id, yardId, incurredAt: row.spent_at,
        amountCents: cents(row.amount), toll: row.category_key === "toll",
        fuelLogId: row.fleet_effect_kind === "fuel_log" ? row.fleet_effect_id ?? undefined : undefined,
      });
    }
    for (const row of fines) {
      const yardId = yards.get(`fine/${row.id}`) ?? null;
      if (canCount(yardId)) sources.push({
        sourceType: "fine", sourceId: row.id, vehicleId: row.vehicle_id, yardId,
        incurredAt: asBusinessCivilDay(row.data_infracao), amountCents: cents(row.valor),
      });
    }
    for (const row of policies) {
      const yardId = yards.get(`insurance_policy/${row.id}`) ?? null;
      if (canCount(yardId)) sources.push({
        sourceType: "insurance_policy", sourceId: row.id, vehicleId: row.vehicle_id, yardId,
        incurredAt: asBusinessCivilDay(row.vigencia_inicio), amountCents: cents(row.valor),
      });
    }
    for (const recovery of recoveries) {
      if (canCount(recovery.yardId)) sources.push(recovery);
    }
    const summary = summarizeFleetConsumption(sources);
    if (workOrder) {
      const total = { costCents: summary.costCents };
      if (!scope) return { workOrder: { ...total, byType: [], lines: [], unpricedFuelCount: 0 } };
      const atOrderYard = (yardId: string | null) => canSeeFinancialRow(scope, yardId ?? workOrder.yardId);
      const detail = fleetCostDetails(sources.filter((source) => "yardId" in source && atOrderYard(source.yardId)));
      const unpricedFuelCount = unpricedFuel.filter((item) => atOrderYard(item.yardId)).length;
      const reports = new Map(expenses.flatMap((row) =>
        workOrder.expenseLinks === "all" || (workOrder.expenseLinks === "own" && row.report.employee_user_id === userId)
          ? [[row.id, row.report_id] as const] : []));
      return { workOrder: {
        ...total, byType: detail.byType, unpricedFuelCount,
        lines: detail.lines.map(({ sourceType, sourceId, label, amountCents }) => ({
          sourceType, sourceId, label, amountCents,
          ...(sourceType === "expense_report_item" && reports.has(sourceId) ? { reportId: reports.get(sourceId) } : {}),
        })),
      } };
    }

    const yardIds = [...new Set(summary.groups.flatMap(({ yardId }) => yardId ? [yardId] : []))];
    const vehicleIds = [...new Set(summary.groups.map(({ vehicleId }) => vehicleId))];
    const [vehicleLabels, yardLabels] = await Promise.all([
      vehicleIds.length ? tx.vehicle.findMany({
        where: { tenant_id: tenantId, id: { in: vehicleIds } }, select: { id: true, plate: true },
      }) : [],
      yardIds.length ? tx.yard.findMany({
        where: { tenant_id: tenantId, id: { in: yardIds } }, select: { id: true, name: true },
      }) : [],
    ]);
    return { portfolio: {
      ...summary,
      byType: fleetCostDetails(sources).byType,
      byVehicle: groupFleetCost(summary.groups, "vehicleId", new Map(vehicleLabels.map((vehicle) => [vehicle.id, vehicle.plate]))),
      byYard: groupFleetCost(summary.groups, "yardId", new Map(yardLabels.map((yard) => [yard.id, yard.name]))),
      unpricedFuelCount: unpricedFuel.length,
      unpricedFuelIds: unpricedFuel.map(({ id }) => id),
    } };
  }, { isolationLevel: "RepeatableRead" });
}

async function readRecoveries(tx: Prisma.TransactionClient, tenantId: string, period: { gte: Date; lt: Date }) {
  const entries = await tx.professionalStatementEntry.findMany({
    where: {
      tenant_id: tenantId, status: "settled", direction: "debit", source_type: { in: ["damage", "fine"] },
      deleted_at: null, settled_at: period,
    },
    select: { id: true, source_id: true, source_type: true, settled_at: true, amount: true },
  });
  if (entries.length === 0) return [];
  const ids = (type: string) => entries.flatMap((entry) => entry.source_type === type && entry.source_id ? [entry.source_id] : []);
  const fineIds = ids("fine");
  const fines = await tx.fine.findMany({ where: { tenant_id: tenantId, id: { in: fineIds } }, select: { id: true, vehicle_id: true } });
  const damages = await tx.damage.findMany({ where: { tenant_id: tenantId, id: { in: ids("damage") } }, select: { id: true, vehicle_id: true } });
  const fineTitles = await tx.financialTitle.findMany({
    where: { tenant_id: tenantId, direction: "payable", deleted_at: null, source_type: "fine", source_id: { in: fineIds } },
    select: { source_id: true, yard_id: true },
  });
  const fineYards = new Map(fineTitles.map((title) => [title.source_id, title.yard_id]));
  const vehicles = new Map<string, string>([
    ...fines.map(({ id, vehicle_id }) => [`fine/${id}`, vehicle_id] as const),
    ...damages.map(({ id, vehicle_id }) => [`damage/${id}`, vehicle_id] as const),
  ]);
  return entries.flatMap((entry): DriverRecovery[] => {
    const vehicleId = vehicles.get(`${entry.source_type}/${entry.source_id}`);
    if (!vehicleId || !entry.settled_at) return [];
    return [{
      sourceType: "driver_recovery", sourceId: entry.id, vehicleId, incurredAt: entry.settled_at,
      yardId: entry.source_type === "fine" ? fineYards.get(entry.source_id) ?? null : null,
      amountCents: cents(entry.amount),
    }];
  });
}

export type ConsumptionWindow = { readonly gte: Date; readonly lt: Date };

// Recorte do consumo em DOIS alinhamentos. Campos com hora (fueled_at, completed_at, spent_at,
// settled_at) usam `instant`: a borda ancorada no fuso de negócio. Campos SÓ-DATA (data_infracao,
// vigencia_inicio) usam `civilDay`: a data sem hora vale como dia civil de São Paulo — a borda
// alinhada à meia-noite UTC do dia, para a virada de mês (01/07 às 00:00Z não cair em 30/06 21:00
// de São Paulo e entrar em junho). Vale nos DOIS limites do recorte.
export function consumptionPeriod(query: Record<string, unknown>, today: string): {
  readonly instant: ConsumptionWindow;
  readonly civilDay: ConsumptionWindow;
} {
  const from = consumptionDate(query.from ?? today.slice(0, 7) + "-01");
  const through = consumptionDate(query.through ?? today);
  if (through < from) throw invalidPeriod();
  const throughCivil = new Date(`${deriveBusinessDate(through)}T00:00:00Z`);
  return {
    instant: { gte: from, lt: new Date(through.getTime() + 86_400_000) },
    civilDay: {
      gte: new Date(`${deriveBusinessDate(from)}T00:00:00Z`),
      lt: new Date(throughCivil.getTime() + 86_400_000),
    },
  };
}

// Data SÓ-DATA (data_infracao, vigencia_inicio) gravada sem hora chega como meia-noite UTC.
// Reancora esse instante no dia civil de São Paulo para deriveCompetencia não deslocar o dia 01
// para o mês anterior. Instante com hora é preservado como veio.
export function asBusinessCivilDay(dateOnly: Date): Date {
  return dateOnly.getTime() % 86_400_000 === 0 ? parseBusinessDate(dateOnly.toISOString().slice(0, 10)) : dateOnly;
}

function consumptionDate(value: unknown): Date {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) throw invalidPeriod();
  const date = parseBusinessDate(value);
  if (Number.isNaN(date.getTime())) throw invalidPeriod();
  return date;
}

function invalidPeriod() {
  return new FuelLogError(400, "FUEL_LOG_INVALID", "invalid_consumption_period", "Informe um período válido para o consumo da frota.");
}
