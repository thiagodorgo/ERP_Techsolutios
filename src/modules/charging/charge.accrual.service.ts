import { runCutoverWork } from "../legacy-import/cutover-work.js";
import { createLogger } from "../../infra/logging/logger.js";

import { loadDailyTariffBook } from "../tariffs/daily-tariff-book.js";
import type { ResolveTariffInput } from "../tariffs/tariff-resolution.js";
import { env } from "../../config/env.js";
import { createDefaultChargeService, type TenantAccrualSliceResult } from "./charge.service.js";
import type { Prisma, PrismaClient } from "@prisma/client";
import type { ConsumeReleaseInput } from "../release/release.types.js";
import type { AccrueProcessResult } from "./charge.types.js";
import type { ReconcileRemovalExitInput, ReconcileRemovalExitResult } from "./charge.repository.js";

export async function closeDailiesInReleaseTransaction(
  input: Pick<ConsumeReleaseInput, "tenantId" | "processId" | "occurredAt" | "actorId">
    // Passagem encerrada que reabre: a data presa valia para a cobrança e já foi solta pelo chamador nesta transação.
    & { readonly reopenedEntry?: { readonly previousEnteredAt?: Date } },
  client: Prisma.TransactionClient | PrismaClient,
  excludedDailyIds?: ReadonlySet<string>,
  batchInSettlement = false,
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
  const repository = new PrismaChargeRepository(client);
  const charges = new ChargeService(repository, Object.assign((tariffInput: ResolveTariffInput) =>
    resolveTariff(
      tariffs,
      (scoped) => resolvePublishedPriceTableIdsScoped(priceTables, scoped),
      tariffInput,
    ), {
      dailyBook: // LEIDIA:livro
        (tenantId: string, services: readonly string[], timezone: string) => loadDailyTariffBook(client, tenantId, services, timezone),
    }),
  );
  if (input.reopenedEntry) {
    await charges.reconcileDailyAccrual(input.tenantId, input.processId, input.actorId, input.occurredAt, input.reopenedEntry.previousEnteredAt);
  }
  return charges.accrueProcess(
    input.tenantId,
    input.processId,
    input.occurredAt,
    input.actorId,
    undefined,
    excludedDailyIds,
    batchInSettlement ? (days) => repository.accrueDailyChargesInTransaction(days) : undefined,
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
  const charges = new ChargeService(new PrismaChargeRepository(client), Object.assign((tariffInput: ResolveTariffInput) =>
    resolveTariff(
      tariffs,
      (scoped) => resolvePublishedPriceTableIdsScoped(priceTables, scoped),
      tariffInput,
    ), {
      dailyBook: // LEIDIA:livro
        (tenantId: string, services: readonly string[], timezone: string) => loadDailyTariffBook(client, tenantId, services, timezone),
    }),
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
// B-GRV-VARREDURA-DIARIA-500 — sobrou processo por visitar: a passada volta em 1 minuto, do ponto gravado.
export const CHARGING_ACCRUAL_RESUME_MS = 60_000;

const PASS_BUDGET_MS = 45 * 60_000;
const SLICE_MAX_PROCESSES = 200;
const SLICE_MAX_MS = 60_000;
// Cada reinício do servidor acrescenta uma cadeia de tarefas: volta completa há menos de 50 min não se repete.
const LAP_MIN_INTERVAL_MS = 50 * 60_000;

const logger = createLogger();

export type AccrualRoundsInput = {
  readonly tenantIds: readonly string[];
  readonly slice: (tenantId: string) => Promise<Pick<TenantAccrualSliceResult, "outcome" | "accrued">>;
  readonly clock: () => number;
  readonly budgetMs: number;
};

export type AccrualPassResult = { readonly accrued: number; readonly unfinished: number };

// Rodízio: cada organização recebe uma fatia e, se sobrou processo, vai para o FIM da fila — a pequena não espera a
// grande terminar. `unfinished` = quem ainda está na fila quando o tempo da passada acaba (parcial ou não atendida).
// "Ocupada", "recente" e a que falhou não voltam para a fila: esperam a passada de hora em hora, senão cada cadeia de
// tarefas duplicada voltaria a cada minuto.
export async function runAccrualRounds({ tenantIds, slice, clock, budgetMs }: AccrualRoundsInput): Promise<AccrualPassResult> {
  const queue = [...tenantIds];
  const deadline = clock() + budgetMs;
  let accrued = 0;
  while (queue.length > 0 && clock() < deadline) {
    const tenantId = queue.shift() as string;
    try {
      const { outcome, accrued: created } = await slice(tenantId);
      accrued += created;
      if (outcome === "partial") queue.push(tenantId);
    } catch (error) {
      logger.warn({ tenantId, err: errorReason(error) }, "charging.accrue-daily: tenant sweep failed; skipping");
    }
  }
  return { accrued, unfinished: queue.length };
}

// Quem nunca avançou vai primeiro; depois, quem está há mais tempo parado. Leitura que falha não tira ninguém da fila.
export async function orderByOldestProgress(
  tenantIds: readonly string[],
  lastProgressAt: (tenantId: string) => Promise<Date | undefined>,
): Promise<string[]> {
  const entries: Array<{ readonly tenantId: string; readonly at: number }> = [];
  for (const tenantId of tenantIds) {
    const at = await lastProgressAt(tenantId).catch(() => undefined);
    entries.push({ tenantId, at: at?.getTime() ?? 0 });
  }
  return entries.sort((left, right) => left.at - right.at).map((entry) => entry.tenantId);
}

// Varredura recorrente: acumula as diárias faltantes de cada tenant ATIVO. Só roda em modo prisma (o worker é gated por
// flag + persistence=prisma). F-4: um tenant que lance NÃO derruba a varredura dos demais.
export async function runDailyAccrualScan(clock: () => number = Date.now): Promise<AccrualPassResult> {
  if (env.CORE_SAAS_PERSISTENCE !== "prisma") return { accrued: 0, unfinished: 0 };
  const { prisma } = await import("../../database/prisma.js");
  const tenants = await prisma.tenant.findMany({ where: { status: "active" }, select: { id: true } });
  const service = await createDefaultChargeService();
  const tenantIds = await orderByOldestProgress(
    tenants.map((tenant) => tenant.id),
    (tenantId) => service.lastAccrualProgressAt(tenantId),
  );
  const result = await runAccrualRounds({
    tenantIds,
    slice: (tenantId) =>
      runCutoverWork(tenantId, "job", () => service.accrueTenantSlice(tenantId, {
        clock,
        maxProcesses: SLICE_MAX_PROCESSES,
        maxMs: SLICE_MAX_MS,
        minIntervalMs: LAP_MIN_INTERVAL_MS,
      }), () => true),
    clock,
    budgetMs: PASS_BUDGET_MS,
  });
  logger.info({ organizations: tenantIds.length, ...result }, "charging.accrue-daily: passada encerrada");
  return result;
}

function errorReason(error: unknown): string {
  if (error && typeof error === "object" && "reason" in error) {
    return String((error as { reason?: unknown }).reason ?? "error");
  }
  if (error instanceof Error) return error.name;
  return "error";
}
