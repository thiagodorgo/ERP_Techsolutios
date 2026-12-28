export type AuctionLotNoticeEvent =
  | "withdrawal"
  | "owner_settled"
  | "judicial_block"
  | "judicial_block_ended"
  | "theft"
  | "block"
  | "judicial_process";

export type AuctionLotNoticeInput = {
  readonly event: AuctionLotNoticeEvent;
  readonly plate: string | null;
  readonly lotNumber: string | null;
};

/** Conteúdo para o remetente; a integração decide quando e como registrar o aviso. */
export function buildAuctionLotWithdrawalNotice({ event, plate, lotNumber }: AuctionLotNoticeInput): { title: string; message: string } {
  const vehicle = plate ? `de placa ${plate}` : "sem placa identificada";
  const lot = lotNumber ? `do lote ${lotNumber}` : "do lote sem número cadastrado";
  switch (event) {
    case "withdrawal":
    case "owner_settled":
      return { title: "Veículo retirado do lote", message: `O veículo ${vehicle} foi retirado ${lot}. Avise o leiloeiro.` };
    case "judicial_block_ended":
      return { title: "Veículo de volta ao lote", message: `O veículo ${vehicle} voltou ao leilão ${lot}. Avise o leiloeiro.` };
    case "judicial_block":
    case "theft":
    case "block":
    case "judicial_process":
      return { title: "Veículo suspenso do lote", message: `O veículo ${vehicle} deve ser suspenso ${lot}. Avise o leiloeiro.` };
  }
}
