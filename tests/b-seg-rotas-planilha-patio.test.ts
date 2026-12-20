// B-SEG-ROTAS-ESCOPO-PATIO (F1) — as duas propriedades da planilha de custos do pátio que se provam sem banco:
//   T-P08  · o repositório em memória respeita `allowedYardIds` (o recorte da lista por pátio; D-2 da ERRATAS: o
//            serviço sem leitor de escopo segue organizacional, e nenhum teste afirma isso como propriedade);
//   T-P09m · o valor do item tem no máximo 2 casas medidas sobre o TEXTO do número (D-1, dinheiro): 0.290000001
//            recusa em vez de virar 0,29; zeros à direita e o teto da coluna seguem aceitos.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";

import { InMemoryYardPriceSheetRepository } from "../src/modules/price-tables/yard-price-sheet.repository.js";
import { YardPriceSheetError } from "../src/modules/price-tables/yard-price-sheet.types.js";
import { parseSheetItemValue } from "../src/modules/price-tables/yard-price-sheet.validators.js";

test("SEG-ROTAS P08 · memória: o repositório em memória respeita allowedYardIds", async () => {
  const repository = new InMemoryYardPriceSheetRepository(async () => true);
  const tenantId = randomUUID();
  const yardA = randomUUID();
  const yardB = randomUUID();
  const sheetA = await repository.createSheet({ tenantId, yardId: yardA, vehicleCategory: "CAR" });
  const sheetB = await repository.createSheet({ tenantId, yardId: yardB, vehicleCategory: "CAR" });

  const recortada = await repository.listSheets({ tenantId, allowedYardIds: [yardA], limit: 50, offset: 0 });
  assert.deepEqual(recortada.items.map((sheet) => sheet.id), [sheetA.id], "ids da lista com allowedYardIds = [A] iguais a [planilha A]");
  assert.equal(recortada.total, 1);

  const vazia = await repository.listSheets({ tenantId, allowedYardIds: [], limit: 50, offset: 0 });
  assert.equal(vazia.total, 0, "lista de pátios vazia não devolve planilha nenhuma");

  const comFiltroAlheio = await repository.listSheets({ tenantId, yardId: yardB, allowedYardIds: [yardA], limit: 50, offset: 0 });
  assert.equal(comFiltroAlheio.total, 0, "yard_id de pátio fora do recorte devolve total 0");

  const semRecorte = await repository.listSheets({ tenantId, limit: 50, offset: 0 });
  assert.deepEqual(new Set(semRecorte.items.map((sheet) => sheet.id)), new Set([sheetA.id, sheetB.id]), "sem allowedYardIds a lista é a da organização");
});

function invalidValueReason(error: unknown): boolean {
  return error instanceof YardPriceSheetError && error.statusCode === 400 && error.reason === "invalid_value";
}

test("SEG-ROTAS P09m · memória: 0.290000001 e \"0.290000001\" recusados; \"10.50\", \"10.500\", \"120.5\" e 9999999999.99 aceitos", () => {
  assert.throws(() => parseSheetItemValue(0.290000001), invalidValueReason, "parseSheetItemValue(0.290000001) lança invalid_value");
  assert.throws(() => parseSheetItemValue("0.290000001"), invalidValueReason, "parseSheetItemValue(\"0.290000001\") lança invalid_value");
  assert.throws(() => parseSheetItemValue("1.005"), invalidValueReason, "1.005 segue recusado");
  assert.throws(() => parseSheetItemValue(0.1 + 0.2), invalidValueReason, "0.30000000000000004 não vira 0,30 em silêncio");

  assert.equal(parseSheetItemValue("10.50"), 10.5);
  assert.equal(parseSheetItemValue("10.500"), 10.5);
  assert.equal(parseSheetItemValue("120.5"), 120.5);
  assert.equal(parseSheetItemValue(1.5), 1.5);
  assert.equal(parseSheetItemValue(9999999999.99), 9999999999.99);
  assert.equal(parseSheetItemValue("0.29"), 0.29);
  assert.equal(parseSheetItemValue("7"), 7);
  assert.equal(parseSheetItemValue("7."), 7);
  assert.equal(parseSheetItemValue(".5"), 0.5);
});
