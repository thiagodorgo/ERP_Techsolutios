import { deriveBusinessDate } from "../../config/business-time.js";
import type { ImpoundStatus } from "../impound/impound.types.js";

const STATUS_LABELS: Record<ImpoundStatus, string> = {
  IN_REMOVAL: "Em remoção",
  RECEPTION: "Em recepção no pátio",
  ACTIVE_CUSTODY: "Sob custódia no pátio",
  RELEASE_IN_PROGRESS: "Liberação em andamento",
  RELEASED_FOR_REPAIR: "Liberado para reparo",
  RELEASED: "Liberado",
  AUCTION_ELIGIBLE: "Elegível a leilão",
  AUCTION_PREP: "Em preparação de leilão",
  LOTTED: "Em leilão",
  AUCTIONED: "Arrematado em leilão",
  AUCTION_CLOSED: "Leilão encerrado",
  DIRECT_RECYCLING: "Encaminhado à reciclagem",
  JUDICIAL_HOLD: "Sob custódia no pátio",
  TRANSFERRED_OUT: "Transferido",
  RELEASED_BY_COURT: "Liberado",
  CLOSED: "Encerrado",
  CANCELLED: "Anulado",
};

export type ExternalStatusProjection = {
  found: true;
  situation: string;
  yardName: string | null;
  enteredAt: string;
};

export function projectExternalStatus(
  process: { status: ImpoundStatus; enteredAt: Date },
  yard: { name: string } | null,
): ExternalStatusProjection {
  return {
    found: true,
    situation: STATUS_LABELS[process.status],
    yardName: yard?.name ?? null,
    enteredAt: deriveBusinessDate(process.enteredAt),
  };
}
