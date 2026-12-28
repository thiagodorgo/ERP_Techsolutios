import assert from "node:assert/strict";
import test from "node:test";
import { decodeChecktudoVehicleResponse } from "../../src/modules/parties/external-lookup/checktudo-vehicle-response.js";

function envelope() {
  return { status: { cod: 200, msg: "ok" }, body: { headerInfos: { date: "2026-01-01T12:00:00.000Z" }, data: { chassi: "9BWSINTETICO00001", marcaModelo: "MARCA/MODELO TESTE", anoFabricacao: "2020", anoModelo: "2021", baseEstadual: { renavam: "00000000001", cor: "PRATA", comunicacaoVenda: "NADA CONSTA", outrasRestricoes1: "", outrasRestricoes2: "", outrasRestricoes3: "", outrasRestricoes4: "", restricaoAdminisrativa: "" } }, error: null } };
}

test("projeta veículo sintético e data observada", () => {
  const result = decodeChecktudoVehicleResponse(envelope());
  assert.deepEqual(result, { status: "FOUND", vehicle: { brand: "MARCA", model: "MODELO TESTE", color: "PRATA", year: 2021, chassis: "9BWSINTETICO00001", renavam: "00000000001" }, restrictions: [], observedAt: new Date("2026-01-01T12:00:00.000Z") });
});

test("preserva restrições e comunicação de venda explícitas", () => {
  const value = envelope();
  value.body.data.baseEstadual.outrasRestricoes1 = "ROUBO/FURTO";
  value.body.data.baseEstadual.comunicacaoVenda = "CONSTA COMUNICACAO DE VENDAS";
  const result = decodeChecktudoVehicleResponse(value);
  assert.equal(result.status, "FOUND");
  if (result.status !== "FOUND") throw new Error("esperado FOUND");
  assert.deepEqual(result.restrictions.map(r => [r.code, r.description, r.observedAt?.toISOString()]), [["comunicacaoVenda", "CONSTA COMUNICACAO DE VENDAS", "2026-01-01T12:00:00.000Z"], ["outrasRestricoes1", "ROUBO/FURTO", "2026-01-01T12:00:00.000Z"]]);
});

test("ausência de dados é provisoriamente NOT_FOUND", () => {
  assert.deepEqual(decodeChecktudoVehicleResponse({ status: { cod: 200 }, body: { error: null, data: {} } }), { status: "NOT_FOUND" });
  assert.deepEqual(decodeChecktudoVehicleResponse({ status: { cod: 200 }, body: { error: null } }), { status: "NOT_FOUND" });
});

test("erro do provedor nunca vira ausência", () => {
  assert.throws(() => decodeChecktudoVehicleResponse({ status: { cod: 200 }, body: { error: { type: "QUERY_EXECUTION_ERROR", msg: "indisponível", querycode: 4 }, data: null } }));
});

test("resposta incompleta ou inválida falha fechada", () => {
  const missingRestriction = envelope();
  delete (missingRestriction.body.data.baseEstadual as Partial<typeof missingRestriction.body.data.baseEstadual>).outrasRestricoes4;
  const missingDate = envelope();
  missingDate.body.headerInfos.date = "inválida";
  for (const value of [null, {}, { status: { cod: 500 }, body: { error: null, data: {} } }, { status: { cod: 200 }, body: { data: {} } }, { status: { cod: 200 }, body: { error: null, data: null } }, missingRestriction, missingDate]) {
    assert.throws(() => decodeChecktudoVehicleResponse(value));
  }
});
