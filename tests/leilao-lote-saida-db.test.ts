import assert from "node:assert/strict";
import test from "node:test";
import { buildAuctionLotWithdrawalNotice, type AuctionLotNoticeEvent } from "../src/modules/auction/auction-lot-withdrawal-notice.js";

test("saída: conteúdo mínimo para retirada e quitação", () => {
  for (const event of ["withdrawal", "owner_settled"] as const) {
    assert.deepEqual(buildAuctionLotWithdrawalNotice({ event, plate: "ABC1D23", lotNumber: "42" }), {
      title: "Veículo retirado do lote",
      message: "O veículo de placa ABC1D23 foi retirado do lote 42. Avise o leiloeiro.",
    });
  }
});

test("saída: restrições pedem suspensão sem divulgar o motivo", () => {
  for (const event of ["judicial_block", "theft", "block", "judicial_process"] as const) {
    assert.deepEqual(buildAuctionLotWithdrawalNotice({ event, plate: "ABC1D23", lotNumber: "42" }), {
      title: "Veículo suspenso do lote",
      message: "O veículo de placa ABC1D23 deve ser suspenso do lote 42. Avise o leiloeiro.",
    });
  }
});

test("saída: fim do bloqueio judicial comunica a volta", () => {
  assert.deepEqual(buildAuctionLotWithdrawalNotice({ event: "judicial_block_ended", plate: "ABC1D23", lotNumber: "42" }), {
    title: "Veículo de volta ao lote",
    message: "O veículo de placa ABC1D23 voltou ao leilão do lote 42. Avise o leiloeiro.",
  });
});

test("saída: campos adicionais não entram no aviso e identificadores ausentes são explícitos", () => {
  const input = { event: "withdrawal" as AuctionLotNoticeEvent, plate: null, lotNumber: null, reason: "segredo", name: "segredo", document: "segredo", billing: "segredo", freeText: "segredo" };
  assert.deepEqual(buildAuctionLotWithdrawalNotice(input), {
    title: "Veículo retirado do lote",
    message: "O veículo sem placa identificada foi retirado do lote sem número cadastrado. Avise o leiloeiro.",
  });
});
