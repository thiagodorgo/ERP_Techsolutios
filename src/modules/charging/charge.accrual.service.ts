import { createLogger } from "../../infra/logging/logger.js";

import { env } from "../../config/env.js";
import { createDefaultChargeService } from "./charge.service.js";
import type { Prisma, PrismaClient } from "@prisma/client";
import type { ConsumeReleaseInput } from "../release/release.types.js";
import type { AccrueProcessResult } from "./charge.types.js";
import type { ReconcileRemovalExitInput, ReconcileRemovalExitResult } from "./charge.repository.js";

export async function closeDailiesInReleaseTransaction(
  input: Pick<ConsumeReleaseInput, "tenantId" | "processId" | "occurredAt" | "actorId">,
  client: Prisma.TransactionClient | PrismaClient,
): Promise<AccrueProcessResult> {
  const [
    { PrismaChargeRepository },
    { ChargeService },
    { PrismaTariffRepository },
    { PrismaPriceTableRepository },
    { resolveTariff },
    { resolvePublishedPriceTableIdsScoped },
  ] = await Promise.all([
    import("./charge-prisma.repository.js"),
    import("./charge.service.js"),
    import("../tariffs/tariff-prisma.repository.js"),
    import("../price-tables/price-table-prisma.repository.js"),
    import("../tariffs/tariff-resolution.js"),
    import("../price-tables/price-table-resolution.js"),
  ]);
  const tariffs = new PrismaTariffRepository(client);
  const priceTables = new PrismaPriceTableRepository(client);
  const charges = new ChargeService(new PrismaChargeRepository(client), (tariffInput) =>
    resolveTariff(
      tariffs,
      (scoped) => resolvePublishedPriceTableIdsScoped(priceTables, scoped),
      tariffInput,
    ),
  );
  return charges.accrueProcess(
    input.tenantId,
    input.processId,
    input.occurredAt,
    input.actorId,
  );
}

export async function reconcileRemovalToExitInReleaseTransaction(
  input: ReconcileRemovalExitInput,
  client: Prisma.TransactionClient | PrismaClient,
  options: { readonly readOnly?: boolean } = {},
): Promise<ReconcileRemovalExitResult> {
  const [
    { PrismaChargeRepository },
    { ChargeService },
    { PrismaTariffRepository },
    { PrismaPriceTableRepository },
    { resolveTariff },
    { resolvePublishedPriceTableIdsScoped },
  ] = await Promise.all([
    import("./charge-prisma.repository.js"),
    import("./charge.service.js"),
    import("../tariffs/tariff-prisma.repository.js"),
    import("../price-tables/price-table-prisma.repository.js"),
    import("../tariffs/tariff-resolution.js"),
    import("../price-tables/price-table-resolution.js"),
  ]);
  const tariffs = new PrismaTariffRepository(client);
  const priceTables = new PrismaPriceTableRepository(client);
  const charges = new ChargeService(new PrismaChargeRepository(client), (tariffInput) =>
    resolveTariff(
      tariffs,
      (scoped) => resolvePublishedPriceTableIdsScoped(priceTables, scoped),
      tariffInput,
    ),
  );
  return charges.reconcileRemovalToExit({ ...input, readOnly: options.readOnly === true });
}

export async function reconcileRemovalToExit(
  input: ReconcileRemovalExitInput,
  client: PrismaClient,
): Promise<ReconcileRemovalExitResult> {
  const { withTenantRls } = await import("../../database/rls.js");
  return withTenantRls(client, input.tenantId, (tx) =>
    reconcileRemovalToExitInReleaseTransaction(input, tx),
  );
}

// Ω5P PR-07 — SWEEP de acumulação de diárias (I4). Espelha runImpoundReconcileScan: reenfileiramento pelo worker
// in-process (SEM node-cron). Correção INDEPENDE da cadência (backfill/catch-up pelo period_seq): worker caído não
// PULA diária — latência ≠ correção. Intervalo 1h (a diária vence 1×/dia; 1h dá margem sem custo). Ator = SISTEMA.
export const CHARGING_ACCRUAL_SCAN_INTERVAL_MS = 3_600_000;

const logger = createLogger();

// Varredura recorrente: por tenant ATIVO, acumula as diárias faltantes. Só roda em modo prisma (o worker é gated
// por flag + persistence=prisma). O(tenants) v1. F-4: cada tenant isolado por try/catch — um tenant que lance NÃO
// derruba a varredura dos demais.
export async function runDailyAccrualScan(now: Date = new Date()): Promise<number> {
  if (env.CORE_SAAS_PERSISTENCE !== "prisma") return 0;
  const { prisma } = await import("../../database/prisma.js");
  const tenants = await prisma.tenant.findMany({ where: { status: "active" }, select: { id: true } });
  const service = await createDefaultChargeService();
  let accrued = 0;
  for (const tenant of tenants) {
    try {
      const result = await service.accrueTenantScan(tenant.id, now);
      accrued += result.accrued;
    } catch (error) {
      logger.warn({ tenantId: tenant.id, err: errorReason(error) }, "charging.accrue-daily: tenant sweep failed; skipping");
    }
  }
  return accrued;
}

function errorReason(error: unknown): string {
  if (error && typeof error === "object" && "reason" in error) {
    return String((error as { reason?: unknown }).reason ?? "error");
  }
  if (error instanceof Error) return error.name;
  return "error";
}
