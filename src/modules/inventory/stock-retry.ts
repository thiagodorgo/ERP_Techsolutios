import type { Prisma, PrismaClient } from "@prisma/client";
import { setTimeout } from "node:timers/promises";

import { setTenantRlsContext } from "../../database/rls.js";
import { mapTransientDbFailure } from "./inventory-prisma.repository.js";
import { stockBusyError } from "./inventory.types.js";

const MAX_ATTEMPTS = 4;
const BUDGET_MS = 8_000;
const MAX_CONNECTION_WAIT_MS = 2_000;
const INITIAL_BACKOFF_MS = 20;

export type StockRetryClock = {
  readonly now: () => number;
  readonly random: () => number;
  readonly sleep: (delayMs: number) => Promise<void>;
};

const realClock: StockRetryClock = {
  now: () => performance.now(),
  random: Math.random,
  sleep: (delayMs) => setTimeout(delayMs),
};

/** O callback só pode produzir efeitos na transação recebida: ele pode rodar novamente após rollback. */
export async function runStockTransaction<T>(
  prisma: PrismaClient,
  tenantId: string,
  work: (tx: Prisma.TransactionClient) => Promise<T>,
  clock: StockRetryClock = realClock,
): Promise<T> {
  const deadline = clock.now() + BUDGET_MS;
  let lastBusy: unknown;

  for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
    const remaining = Math.floor(deadline - clock.now());
    if (remaining < 2) break;

    // Reserva parte do orçamento para obter conexão e deixa o restante para o trabalho e o commit.
    const maxWait = Math.min(MAX_CONNECTION_WAIT_MS, Math.max(1, Math.floor(remaining / 3)));
    try {
      return await prisma.$transaction(async (tx) => {
        await setTenantRlsContext(tx, tenantId);
        return work(tx);
      }, { maxWait, timeout: remaining - maxWait });
    } catch (error) {
      const mapped = mapTransientDbFailure(error, () =>
        Object.defineProperty(stockBusyError(), "cause", { value: error, configurable: true, writable: true }),
      );
      if (mapped === error) throw error;
      lastBusy = mapped;
      if (attempt === MAX_ATTEMPTS) break;

      const backoff = INITIAL_BACKOFF_MS * 2 ** (attempt - 1);
      const delay = backoff + Math.floor(clock.random() * backoff);
      if (deadline - clock.now() < delay + 2) break;
      await clock.sleep(delay);
    }
  }

  throw lastBusy ?? stockBusyError();
}
