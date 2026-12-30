import type { Prisma } from "@prisma/client";

import { readEffectiveReachInTx } from "../core-saas/access-scope/effective-reach.js";
import { NO_FINANCIAL_REACH, UUID_RE } from "../financial-entries/financial-yard-scope.js";

type OfVehicle = { vehicle: { is: { base_yard_id: null | { in: string[] } } } } | { created_by: string };

/**
 * B-VIATURA-PATIO-BASE — recorte do que pertence a uma viatura (multa, avaria): a pessoa vê o das viaturas do alcance dela, o
 * das que ainda não têm base e o que ela mesma registrou. O alcance é lido no `client` da consulta, na mesma transação.
 * `undefined` = sem recorte: quem vê a empresa inteira, ou uma leitura interna, que não informa a pessoa.
 */
export async function vehicleReachFilter(
  client: unknown,
  tenantId: string,
  visibleTo: string | undefined,
): Promise<{ OR: OfVehicle[] } | undefined> {
  if (visibleTo === undefined) return undefined;
  const person = UUID_RE.test(visibleTo);
  const reach = person ? await readEffectiveReachInTx(client as Prisma.TransactionClient, { tenantId, userId: visibleTo }) : NO_FINANCIAL_REACH;
  if (reach.organizationWide) return undefined;
  return { OR: [
    { vehicle: { is: { base_yard_id: null } } },
    { vehicle: { is: { base_yard_id: { in: [...reach.yardIds] } } } },
    ...(person ? [{ created_by: visibleTo }] : []),
  ] };
}
