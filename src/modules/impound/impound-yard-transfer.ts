import { Prisma } from "@prisma/client";

import type { ExitDebt } from "./impound-exit-authorization.js";
import type { CanonicalValue, ExitAuthorization, ImpoundStatus } from "./impound.types.js";
import { ImpoundError } from "./impound.types.js";
import { parseRequiredUuid } from "./impound.validators.js";

// Troca de pátio com recebimento no destino. O processo é o mesmo do começo ao fim: situação, entrada e cobranças não
// mudam; durante o trajeto a custódia é do pátio de saída, e `yard_id` só muda na chegada.

export type YardTransferStatus = "IN_TRANSIT" | "RECEIVED" | "CANCELLED";

export type YardTransfer = {
  readonly id: string;
  readonly tenantId: string;
  readonly processId: string;
  readonly fromYardId: string;
  readonly toYardId: string;
  readonly fromSpotId?: string;
  readonly toSpotId: string;
  readonly status: YardTransferStatus;
  readonly authorization: ExitAuthorization;
  readonly reason?: string;
  readonly debtOpenAmount?: string;
  readonly debtSnapshot?: CanonicalValue | null;
  readonly createdBy: string;
  readonly createdAt: Date;
  readonly closedAt?: Date;
  readonly closedBy?: string;
  readonly divergenceNote?: string;
  readonly cancelReason?: string;
};

/** O que a lista e a ficha mostram da troca aberta. Sem valor de dívida. */
export type YardTransferView = {
  readonly id: string;
  readonly processId: string;
  readonly vehiclePlate?: string;
  readonly vehicleBrand?: string;
  readonly vehicleModel?: string;
  readonly fromYardId: string;
  readonly fromYardName: string;
  readonly toYardId: string;
  readonly toYardName: string;
  readonly toSpotId: string;
  readonly toSpotCode: string;
  readonly authorizedBy: string;
  readonly authorizedByName?: string;
  readonly startedAt: Date;
};

export type YardTransferDestination = {
  readonly tenantId: string;
  readonly processId: string;
  readonly destinationYardId: string;
  readonly destinationSpotId: string;
};

/** Pátios da organização para onde o veículo pode ir, só com as vagas livres. Sem endereço, contagem, veículo ou valor. */
export type YardTransferOption = {
  readonly id: string;
  readonly name: string;
  readonly spots: ReadonlyArray<{ readonly id: string; readonly code: string; readonly vehicleClass: string; readonly covered: boolean }>;
};

export type YardTransferOptionsQuery = { readonly tenantId: string; readonly processId: string; readonly fromYardId: string };

export type StartYardTransferInput = YardTransferDestination & {
  readonly reason: string;
  readonly authorization: ExitAuthorization;
  /** Valor que a pessoa viu e confirmou; se o apurado for outro, nada muda. */
  readonly confirmedDebtAmount?: string;
  readonly actorId: string;
  readonly recordedAt: Date;
};

type CloseYardTransferInput = {
  readonly tenantId: string;
  readonly processId: string;
  readonly transferId: string;
  readonly actorId: string;
  readonly occurredAt: Date;
};
type ArrivalConfirmation = {
  readonly confirmedPlate: string | null;
  readonly confirmedSpotId: string;
  readonly confirmedSpotCode: string;
  readonly clientActionId: string;
  readonly divergenceNote?: string;
};
export type ReceiveYardTransferInput = CloseYardTransferInput & ArrivalConfirmation;
export type CancelYardTransferInput = CloseYardTransferInput & { readonly reason: string };

/** `removalCallIds`: chamados abertos do órgão que passaram ao pátio de destino. */
export type ReceivedYardTransfer = { readonly transfer: YardTransfer; readonly removalCallIds: readonly string[]; readonly replayed?: true };

/** Resposta de quem inicia: a troca não é saída e não traz ato de saída. */
export type YardTransferStarted = { readonly yardTransfer: YardTransfer };

export type YardTransferInTransitQuery = {
  readonly tenantId: string;
  /** Ausente = a organização inteira. Presente = só trocas que saem de um destes pátios ou chegam a um deles. */
  readonly yardIds?: readonly string[];
  readonly processId?: string;
};

// O chamado que ainda está em aberto acompanha o veículo (a mesma regra da troca de pátio da OS).
export const OPEN_REMOVAL_CALL_STATUSES = ["OPEN", "RECEIVED"] as const;

export const YARD_TRANSFER_ORIGINS: readonly ImpoundStatus[] = ["ACTIVE_CUSTODY", "JUDICIAL_HOLD"];

// Fragmento correlacionado: o processo chamador precisa usar o alias ip.
// Somente uma troca recebida comprova a entrada em outro pátio; reservas e cancelamentos não contam.
export const ENTRY_YARD_ID_SQL = Prisma.sql`COALESCE((
  SELECT yt.from_yard_id FROM yard_transfers yt
  WHERE yt.tenant_id = ip.tenant_id AND yt.process_id = ip.id AND yt.status = 'RECEIVED'
  ORDER BY yt.closed_at ASC, yt.id ASC LIMIT 1
), ip.yard_id)`;

/** Leituras da troca na MESMA transação de quem chama. */
export class YardTransferReader {
  constructor(private readonly client: Prisma.TransactionClient) {}

  /** O chamador já travou o processo: quem inicia uma troca trava a mesma linha. */
  async assertNoOpen(tenantId: string, processId: string): Promise<void> {
    const open = await this.client.yardTransfer.findFirst({
      where: { tenant_id: tenantId, process_id: processId, status: "IN_TRANSIT" },
      select: { id: true },
    });
    if (open) throw yardTransferInTransit();
  }

  /** Fuso do pátio de ENTRADA: é por ele que se contam os dias, mesmo depois de o veículo mudar de pátio. */
  async entryTimezone(tenantId: string, processId: string): Promise<string | null> {
    const rows = await this.client.$queryRaw<Array<{ timezone: string | null }>>`
      SELECT entry_y.timezone FROM impound_processes ip
      JOIN yards entry_y ON entry_y.tenant_id = ip.tenant_id AND entry_y.id = ${ENTRY_YARD_ID_SQL}
      WHERE ip.tenant_id = ${tenantId}::uuid AND ip.id = ${processId}::uuid`;
    return rows[0]?.timezone ?? null;
  }
}

const conflict = (reason: string, message: string) => new ImpoundError(409, "IMPOUND_CONFLICT", reason, message);

export const yardTransferInTransit = () =>
  conflict("yard_transfer_in_transit", "O veículo está em remoção entre pátios; confirme a chegada ou cancele a troca.");
export const yardTransferClosed = () =>
  conflict("yard_transfer_closed", "Esta troca de pátio já foi encerrada.");
export const yardTransferLotActive = () =>
  conflict("yard_transfer_lot_active", "O veículo está em um lote de leilão. Retire o lote antes de trocar de pátio.");
export const destinationYardNotFound = () =>
  new ImpoundError(404, "IMPOUND_NOT_FOUND", "destination_yard_not_found", "O pátio de destino não foi encontrado.");
export const destinationSpotNotFound = () =>
  new ImpoundError(404, "IMPOUND_NOT_FOUND", "destination_spot_not_found", "A vaga de destino não foi encontrada.");

export function assertYardTransferOrigin(status: ImpoundStatus): void {
  if (!YARD_TRANSFER_ORIGINS.includes(status)) {
    throw conflict("exit_origin_not_allowed", "Só um veículo que está no pátio, sem liberação nem leilão em curso, pode trocar de pátio.");
  }
}

/** Retrato da dívida no início: a troca não quita nem lança guincho. */
export function transferDebtSnapshot(debt: ExitDebt, computedAt: Date): CanonicalValue {
  return { debtsSettled: debt.isSettled, openCount: debt.openCount, computedAt: computedAt.toISOString() };
}

/** Destino da mesma organização, ativo e diferente do atual, com a vaga dele e livre. */
export function assertYardTransferDestination(facts: {
  readonly fromYardId: string | null;
  readonly destinationYardId: string;
  readonly yard: { readonly active: boolean } | null | undefined;
  readonly spot: { readonly yardId: string; readonly free: boolean } | null | undefined;
}): void {
  if (!facts.yard?.active) throw destinationYardNotFound(); // TRANSFER_DESTINATION_ACTIVE
  if (facts.destinationYardId === facts.fromYardId) { // TRANSFER_DESTINATION_DIFFERENT
    throw new ImpoundError(422, "IMPOUND_INVALID", "destination_yard_invalid", "Escolha um pátio diferente do atual.", "destination_yard_id");
  }
  if (!facts.spot) throw destinationSpotNotFound();
  if (facts.spot.yardId !== facts.destinationYardId) {
    throw new ImpoundError(400, "IMPOUND_INVALID", "destination_spot_yard_mismatch", "A vaga escolhida não é do pátio de destino.");
  }
  if (!facts.spot.free) throw conflict("spot_not_free", "A vaga de destino não está livre.");
}

export function assertYardTransferArrival(input: ArrivalConfirmation, current: {
  readonly vehiclePlate: string | null;
  readonly toSpotId: string;
  readonly toSpotCode: string | null;
  readonly available: boolean;
}, spotLocked = true): void {
  if (spotLocked && current.available && current.vehiclePlate === input.confirmedPlate &&
      current.toSpotId === input.confirmedSpotId && current.toSpotCode === input.confirmedSpotCode) return;
  throw new ImpoundError(409, "IMPOUND_CONFLICT", "yard_transfer_arrival_changed",
    "Os dados da chegada mudaram. Confira os dados atuais.", undefined, { current });
}

export function parseReceiveYardTransferBody(body: Record<string, unknown>): ArrivalConfirmation {
  if ((body.plate_confirmed ?? body.plateConfirmed) !== true) {
    throw new ImpoundError(422, "IMPOUND_INVALID", "plate_confirmation_required", "Confira a placa do veículo antes de confirmar a chegada.", "plate_confirmed");
  }
  const plate = body.confirmed_plate;
  if (plate !== null && (typeof plate !== "string" || !plate.trim() || plate.length > 16)) {
    throw new ImpoundError(422, "IMPOUND_INVALID", "arrival_confirmation_required", "Informe a placa conferida ou confirme que o veículo está sem placa.", "confirmed_plate");
  }
  const spotCode = body.confirmed_spot_code;
  if (typeof spotCode !== "string" || !spotCode.trim() || spotCode.length > 120) {
    throw new ImpoundError(422, "IMPOUND_INVALID", "arrival_confirmation_required", "Informe o código da vaga conferida.", "confirmed_spot_code");
  }
  const note = body.divergence_note ?? body.divergenceNote;
  const text = typeof note === "string" ? note.trim() : undefined;
  if ((note != null && text === undefined) || (text !== undefined && text.length > 500)) {
    throw new ImpoundError(400, "IMPOUND_INVALID", "invalid_field", "A divergência tem no máximo 500 caracteres.", "divergence_note");
  }
  return {
    confirmedPlate: plate,
    confirmedSpotId: parseRequiredUuid(body.confirmed_spot_id, "confirmed_spot_id").toLowerCase(),
    confirmedSpotCode: spotCode,
    clientActionId: parseRequiredUuid(body.client_action_id, "client_action_id").toLowerCase(),
    ...(text ? { divergenceNote: text } : {}),
  };
}

export function parseCancelYardTransferBody(body: Record<string, unknown>): { readonly reason: string } {
  const reason = typeof body.reason === "string" ? body.reason.trim() : "";
  if (reason.length < 5 || reason.length > 500) {
    throw new ImpoundError(422, "IMPOUND_INVALID", "cancel_reason_required", "Escreva o motivo do cancelamento, de 5 a 500 caracteres.", "reason");
  }
  return { reason };
}
