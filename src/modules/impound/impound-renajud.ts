import type { Prisma } from "@prisma/client";

import { ImpoundError, type ImpoundStatus, type ProcessLegalRestriction } from "./impound.types.js";
import type { YardTransferReader } from "./impound-yard-transfer.js";

// B-FECHA-PATIO-RENAJUD — com Renajud ativo o veículo não sai do pátio, salvo por ordem judicial ou já leiloado.
// Quem garante a regra é o banco (gatilhos de 20261222210000_renajud_guarda_saida). As chamadas daqui recusam antes, com
// o motivo certo para a tela: esquecer uma delas dá mensagem ruim, não veículo na rua.

/** "trava" = o veículo deixa o pátio. Situação nova sem linha aqui não compila; o banco trava a que não conhece. */
export const SAIDA_POR_STATUS: Readonly<Record<ImpoundStatus, "trava" | "livre">> = {
  RELEASED: "trava",
  RELEASED_FOR_REPAIR: "trava",
  TRANSFERRED_OUT: "trava",
  DIRECT_RECYCLING: "trava",
  CLOSED: "trava",
  CANCELLED: "trava", // anular e abrir outro cadastro sem o Renajud seria uma saída disfarçada
  IN_REMOVAL: "trava", // a chegada parte daqui, não vem para cá; dali a troca de pátio é livre
  RELEASED_BY_COURT: "trava", // só sai com o ato judicial registrado; quem confere o ato é o banco
  RECEPTION: "livre",
  ACTIVE_CUSTODY: "livre",
  RELEASE_IN_PROGRESS: "livre",
  JUDICIAL_HOLD: "livre",
  AUCTION_ELIGIBLE: "livre", // pode ir a leilão, com aviso
  AUCTION_PREP: "livre",
  LOTTED: "livre",
  AUCTIONED: "livre",
  AUCTION_CLOSED: "livre",
};

export type MudancaDoProcesso = {
  readonly tenantId: string;
  readonly processId: string;
  readonly from: { readonly status: ImpoundStatus; readonly yardId?: string | null };
  readonly to: { readonly status?: ImpoundStatus; readonly yardId?: string | null };
};

/** O veículo deixa o pátio de duas formas: a situação passa a dizer que saiu, ou o pátio muda depois da chegada. */
export function isPhysicalExit({ from, to }: Pick<MudancaDoProcesso, "from" | "to">): boolean {
  if (to.status !== undefined && to.status !== from.status && SAIDA_POR_STATUS[to.status] === "trava") return true;
  return from.status !== "IN_REMOVAL" && from.yardId != null && to.yardId !== undefined && to.yardId !== from.yardId;
}

/** Mesma regra de "ativa" do relatório e do banco: já começou e não terminou. */
export function isActiveRenajud(restriction: Pick<ProcessLegalRestriction, "type" | "validFrom" | "validTo">, at: Date): boolean {
  return restriction.type === "RENAJUD" && restriction.validFrom <= at && (!restriction.validTo || restriction.validTo > at);
}

/** Sem o contexto da organização o banco dá erro (`renajud_processo_invisivel`): nunca responde que está livre. */
export async function hasActiveRenajudTx(client: Prisma.TransactionClient, tenantId: string, processId: string): Promise<boolean> {
  const rows = await client.$queryRaw<Array<{ active: boolean }>>`SELECT public.renajud_ativo(${tenantId}::uuid, ${processId}::uuid) AS active`;
  return rows[0]?.active !== false;
}

/** Chame com a linha do processo travada e antes de escrever. Mudança que não é saída não custa consulta. */
export async function assertPhysicalExitAllowedTx(
  client: Prisma.TransactionClient,
  change: MudancaDoProcesso,
  transfers: Pick<YardTransferReader, "assertNoOpen">,
): Promise<void> {
  if (!isPhysicalExit(change)) return;
  await transfers.assertNoOpen(change.tenantId, change.processId); // em trajeto entre pátios
  const rows = await client.$queryRaw<Array<{ blocked: boolean }>>`
    SELECT public.renajud_bloqueia(${change.tenantId}::uuid, ${change.processId}::uuid, ${change.from.status}, ${change.to.status ?? change.from.status}) AS blocked`;
  if (rows[0]?.blocked !== false) throw physicalExitBlockedError(change.to.status);
}

export function physicalExitBlockedError(to?: ImpoundStatus): ImpoundError {
  switch (to) {
    case "RELEASED":
    case "RELEASED_FOR_REPAIR":
      return new ImpoundError(409, "RELEASE_GUARD_FAILED", "release_renajud_active", "An active Renajud restriction blocks the release of this vehicle.");
    case "DIRECT_RECYCLING":
      return new ImpoundError(409, "AUCTION_GUARD_FAILED", "recycling_blocked_by_renajud", "Veículo com Renajud ativo não pode ir para reciclagem.");
    case "CANCELLED":
      return new ImpoundError(409, "IMPOUND_CONFLICT", "void_blocked_by_renajud", "Cadastro com Renajud ativo não pode ser anulado. Dê baixa na restrição antes.");
    default:
      return new ImpoundError(409, "IMPOUND_CONFLICT", "exit_blocked_by_renajud", "Saída bloqueada: veículo com Renajud ativo.");
  }
}

/** Na troca de vaga quem recusa é o gatilho, dentro do módulo de pátio: aqui a recusa do banco vira o 409 da tela. */
export function rethrowPhysicalExit(error: unknown): never {
  const detail = error as { readonly message?: unknown; readonly meta?: unknown } | null;
  if (`${String(detail?.message)} ${JSON.stringify(detail?.meta)}`.includes("renajud_saida_bloqueada")) throw physicalExitBlockedError();
  throw error;
}
