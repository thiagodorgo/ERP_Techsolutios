import type { Prisma } from "@prisma/client";

import { endOfBusinessDay } from "../../config/business-time.js";

/**
 * B-FROTA-INTERLIGADA F3 — o pátio de base que a viatura tinha NAQUELE dia: a última base em vigor até o fim do dia civil
 * de São Paulo. Sem registro até lá, a base do dia é desconhecida e a conta nasce sem pátio. O histórico é gravado por
 * gatilho em `vehicles`; aqui só se lê, dentro da transação de quem cria a conta.
 */
export async function readVehicleBaseYardOnTx(
  tx: Prisma.TransactionClient,
  tenantId: string,
  vehicleId: string,
  day: Date,
): Promise<string | undefined> {
  const row = await tx.vehicleBaseYardHistory.findFirst({
    where: { tenant_id: tenantId, vehicle_id: vehicleId, effective_at: { lt: startOfNextBusinessDay(day) } },
    orderBy: [{ effective_at: "desc" }, { id: "desc" }],
    select: { base_yard_id: true },
  });
  return row?.base_yard_id ?? undefined;
}

export function startOfNextBusinessDay(day: Date): Date {
  return new Date(endOfBusinessDay(day).getTime() + 1);
}
