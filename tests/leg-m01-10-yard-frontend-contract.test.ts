import assert from "node:assert/strict";
import test from "node:test";

// -----------------------------------------------------------------------------------------------
// B-LEG-M01-10 — contrato do frontend de Pátios (A2 e A3), sem DOM nem React: exercita as funções
// puras de `yards.adapter.ts` que o conserto introduziu.
//   A2 (GRAVE, perde dado): editar só o NOME não pode mandar os demais campos (CNPJ, IBGE, banco,
//   coordenadas, CPF) — o PATCH leva SÓ os campos alterados.
//   A3: o KPI "sem dado fiscal" usa o total do FILTRO DO SERVIDOR (missing_fiscal), não a checagem
//   client-side sobre os itens da lista (que não carregam os campos fiscais).
// -----------------------------------------------------------------------------------------------

import { buildYardUpdatePatch, computeYardKpis } from "../frontend/src/modules/patios/yards/yards.adapter.js";
import type { YardFormDraft, YardItem } from "../frontend/src/modules/patios/yards/yards.types.js";

function makeYard(overrides: Partial<YardItem> = {}): YardItem {
  return {
    id: "yard-1",
    name: "Pátio Central",
    address: "Rua Um, 100",
    capacityHint: 120,
    timezone: "America/Sao_Paulo",
    active: true,
    createdAt: "2026-11-01T00:00:00.000Z",
    updatedAt: "2026-11-01T00:00:00.000Z",
    document: "11222333000181",
    legalName: "Pátio Central Ltda",
    tradeName: null,
    cityIbgeCode: "3550308",
    street: "Rua Um",
    addressNumber: "100",
    addressComplement: null,
    addressNeighborhood: "Centro",
    addressCity: "São Paulo",
    addressState: "SP",
    zipCode: "01001000",
    phone: "1133334444",
    email: "patio@example.com",
    managerName: "Responsável",
    managerDocument: "52998224725",
    policeStationId: null,
    financialAccountId: null,
    bankCode: "237",
    bankAgency: "1234",
    bankAgencyDigit: "5",
    bankAccount: "123456",
    bankAccountDigit: "7",
    bankAccountType: "CONTA_CORRENTE",
    latitude: -23.5505,
    longitude: -46.6333,
    ...overrides,
  };
}

function makeDraft(yard: YardItem, overrides: Partial<YardFormDraft> = {}): YardFormDraft {
  return {
    name: yard.name,
    address: yard.address,
    timezone: yard.timezone,
    capacityHint: yard.capacityHint != null ? String(yard.capacityHint) : "",
    active: yard.active,
    document: yard.document ?? "",
    legalName: yard.legalName ?? "",
    tradeName: yard.tradeName ?? "",
    cityIbgeCode: yard.cityIbgeCode ?? "",
    street: yard.street ?? "",
    addressNumber: yard.addressNumber ?? "",
    addressComplement: yard.addressComplement ?? "",
    addressNeighborhood: yard.addressNeighborhood ?? "",
    addressCity: yard.addressCity ?? "",
    addressState: yard.addressState ?? "",
    zipCode: yard.zipCode ?? "",
    phone: yard.phone ?? "",
    email: yard.email ?? "",
    managerName: yard.managerName ?? "",
    managerDocument: yard.managerDocument ?? "",
    bankCode: yard.bankCode ?? "",
    bankAgency: yard.bankAgency ?? "",
    bankAgencyDigit: yard.bankAgencyDigit ?? "",
    bankAccount: yard.bankAccount ?? "",
    bankAccountDigit: yard.bankAccountDigit ?? "",
    bankAccountType: yard.bankAccountType ?? "",
    latitude: yard.latitude != null ? String(yard.latitude) : "",
    longitude: yard.longitude != null ? String(yard.longitude) : "",
    ...overrides,
  };
}

test("B-LEG-M01-10 · A2: editar só o nome preserva CNPJ, IBGE, banco, CPF e coordenadas", () => {
  const initial = makeYard();
  const draft = makeDraft(initial, { name: "Pátio Central (novo)" });

  const patch = buildYardUpdatePatch(initial, draft) as Record<string, unknown>;

  assert.equal(patch.name, "Pátio Central (novo)");
  for (const key of ["document", "cityIbgeCode", "bankCode", "bankAgency", "bankAgencyDigit", "bankAccount", "bankAccountDigit", "bankAccountType", "managerDocument", "latitude", "longitude", "capacityHint"]) {
    assert.ok(!(key in patch), `editar só o nome NÃO pode enviar o campo ${key}`);
  }
});

test("B-LEG-M01-10 · A2: limpar um campo explicitamente manda null (sem limpar os vizinhos)", () => {
  const initial = makeYard();
  const draft = makeDraft(initial, { bankAccount: "" });

  const patch = buildYardUpdatePatch(initial, draft) as Record<string, unknown>;

  assert.equal(patch.bankAccount, null);
  assert.ok(!("bankCode" in patch), "campos intocados não entram no PATCH");
  assert.ok(!("document" in patch), "campos intocados não entram no PATCH");
});

test("B-LEG-M01-10 · A3: semDadoFiscal usa o total do filtro do servidor, não a lista", () => {
  const itemSemFiscal = makeYard({ id: "yard-2", document: null, cityIbgeCode: null, bankCode: null, bankAgency: null, bankAccount: null });

  // A lista de cadastro NÃO carrega os campos fiscais (item com fiscal nulo aqui só para provar o ponto):
  // mesmo assim, o KPI respeita o total que o servidor devolveu para ?missing_fiscal=true.
  const kpis = computeYardKpis([itemSemFiscal], 7);
  assert.equal(kpis.semDadoFiscal, 7);
  assert.equal(computeYardKpis([itemSemFiscal]).semDadoFiscal, 0);
});

// -----------------------------------------------------------------------------------------------
// B-LEG-M01-10 (volta-pr666-cl-16) — valor da planilha no formato brasileiro (achado 1), máscaras de
// exibição (V3) e vínculos no PATCH (só quando o formulário os mostrou e mudaram).
// -----------------------------------------------------------------------------------------------

test("achado 1 · parseDecimalBr converte o formato brasileiro e recusa lixo", async () => {
  const { parseDecimalBr, validateSheetItemValue } = await import("../frontend/src/modules/patios/yards/yards.adapter.js");
  assert.equal(parseDecimalBr("120,50"), 120.5);
  assert.equal(parseDecimalBr("1.234,56"), 1234.56);
  assert.equal(parseDecimalBr("1.234"), 1234);
  assert.equal(parseDecimalBr("120.5"), 120.5);
  assert.equal(parseDecimalBr(" 7 "), 7);
  assert.equal(parseDecimalBr("12a"), null);
  assert.equal(parseDecimalBr("1,2,3"), null);
  assert.equal(parseDecimalBr(""), null);
  assert.equal(validateSheetItemValue("120,50", "VALUE"), null);
  assert.match(validateSheetItemValue("-1", "VALUE") ?? "", /negativo/);
  assert.match(validateSheetItemValue("1,005", "VALUE") ?? "", /2 casas/);
  assert.match(validateSheetItemValue("150", "PERCENT") ?? "", /0 a 100/);
  assert.equal(validateSheetItemValue("100", "PERCENT"), null);
  assert.match(validateSheetItemValue("10.000.000.000,00", "VALUE") ?? "", /limite/);
});

test("V3 · máscaras de CNPJ, CPF, CEP e telefone", async () => {
  const { formatDocumentBr, formatPhoneBr, formatZipCodeBr } = await import("../frontend/src/modules/patios/yards/yards.adapter.js");
  assert.equal(formatDocumentBr("11222333000181"), "11.222.333/0001-81");
  assert.equal(formatDocumentBr("52998224725"), "529.982.247-25");
  assert.equal(formatZipCodeBr("01001000"), "01001-000");
  assert.equal(formatPhoneBr("1933331200"), "(19) 3333-1200");
  assert.equal(formatPhoneBr("19933331200"), "(19) 93333-1200");
});

test("vínculos · delegacia e caixa só entram no PATCH quando mudaram", () => {
  const yard = makeYard({ policeStationId: "poi-1", financialAccountId: null });
  assert.deepEqual(buildYardUpdatePatch(yard, makeDraft(yard, { policeStationId: "poi-1", financialAccountId: "" })), {});
  assert.deepEqual(buildYardUpdatePatch(yard, makeDraft(yard, { policeStationId: "", financialAccountId: "acc-1" })), { policeStationId: null, financialAccountId: "acc-1" });
  assert.deepEqual(buildYardUpdatePatch(yard, makeDraft(yard)), {}, "rascunho sem os vínculos não mexe neles");
});
