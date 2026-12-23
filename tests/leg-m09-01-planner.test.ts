import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import {
  compileLegacyM09ColumnPlan,
  convertLegacyCallStatus,
  legacyBusinessDate,
  legacyCallInstant,
  normalizeLegacyPlate,
  planLegacyAuthorityCredentials,
  planLegacyAuthorityUnits,
  planLegacyProviderVehicleAuthorizations,
  planLegacyProviderVehicles,
  planLegacyRemovalCalls,
  planLegacySeguradoraRows,
  planLegacyTowDrivers,
  planLegacyVeiculoCallFields,
  providerVehicleKindFromLegacy,
  PROVIDER_VEHICLE_KIND_BY_LEGACY_LABEL,
} from "../src/modules/legacy-import/importers/m09.js";

// B-LEG-M09-01 — planners puros da fundação de remoção. Cada regra do plano §3 tem prova aqui;
// as mutações nomeadas (desfazer a regra → vermelho) estão registradas no diário do bloco.

function readInventory() {
  const lines = readFileSync(new URL("../docs/migracao-legado/inventario-esquema-m09.csv", import.meta.url), "utf8")
    .replaceAll("\r\n", "\n")
    .trimEnd()
    .split("\n");
  assert.equal(lines.shift(), "item_id;tipo;origem;descricao;status_erp;em_uso;modulo");
  return lines.map((line) => {
    const columns = line.split(";");
    return { itemId: columns[0]!, description: columns[3]!, usage: columns[5]! };
  });
}

test("C1 censo: 92 colunas M09 em 6 tabelas, 16 sempre vazias e 36 de correspondência", () => {
  const plan = compileLegacyM09ColumnPlan(readInventory());
  assert.equal(plan.length, 92);
  assert.equal(new Set(plan.map((item) => item.table)).size, 6);
  assert.equal(plan.filter((item) => item.destination === "structure_only").length, 16);
  assert.equal(plan.filter((item) => item.destination === "record_map").length, 36);
});

test("C1 mutação: retirar uma coluna do inventário deixa o censo vermelho", () => {
  assert.throws(() => compileLegacyM09ColumnPlan(readInventory().slice(1)), /legacy_m09_column_count:91/);
});

test("C2 placa: normalização operacional preserva formato antigo e Mercosul; lixo vira null", () => {
  assert.equal(normalizeLegacyPlate("abc-1234"), "ABC1234");
  assert.equal(normalizeLegacyPlate(" abc1d23 "), "ABC1D23");
  assert.equal(normalizeLegacyPlate("33333"), null);
  assert.equal(normalizeLegacyPlate("TEXTO"), null);
  assert.equal(normalizeLegacyPlate(""), null);
  assert.equal(normalizeLegacyPlate(null), null);
});

test("C3 tipo fechado: os 8 rótulos medidos do velho mapeiam; rótulo desconhecido vira null", () => {
  assert.equal(Object.keys(PROVIDER_VEHICLE_KIND_BY_LEGACY_LABEL).length, 8);
  assert.equal(providerVehicleKindFromLegacy("Plataforma Hidráulica"), "PLATAFORMA_HIDRAULICA");
  assert.equal(providerVehicleKindFromLegacy("Carro/Motos SOS"), "CARRO_MOTOS_SOS");
  assert.equal(providerVehicleKindFromLegacy("Guincho Pesado"), null);
  assert.equal(providerVehicleKindFromLegacy(""), null);
});

test("C4 estado do chamado: tabela explícita de conversão, valor fora do domínio vira null", () => {
  assert.equal(convertLegacyCallStatus({ aberto: "S", emAtendimento: "N", chegou: "N" }), "open");
  assert.equal(convertLegacyCallStatus({ aberto: "S", emAtendimento: "S", chegou: "N" }), "on_route");
  assert.equal(convertLegacyCallStatus({ aberto: "S", emAtendimento: "S", chegou: "S" }), "on_site");
  assert.equal(convertLegacyCallStatus({ aberto: "S", emAtendimento: "S", chegou: "P" }), "in_progress");
  assert.equal(convertLegacyCallStatus({ aberto: "N", emAtendimento: "S", chegou: "C" }), "completed");
  assert.equal(convertLegacyCallStatus({ aberto: "N", emAtendimento: "S", chegou: "F" }), "completed");
  assert.equal(convertLegacyCallStatus({ aberto: "N", emAtendimento: "N", chegou: "N" }), "completed");
  assert.equal(convertLegacyCallStatus({ aberto: "X", emAtendimento: "N", chegou: "N" }), null);
  assert.equal(convertLegacyCallStatus({ aberto: "S", emAtendimento: "N", chegou: "Z" }), null);
});

test("C5 instante: data+hora válidas viram UTC de São Paulo; impossíveis ficam null sem inventar", () => {
  const instant = legacyCallInstant("2026-01-15", "10:30");
  assert.equal(instant?.toISOString(), "2026-01-15T13:30:00.000Z");
  assert.equal(legacyCallInstant("2026-02-30", "10:30"), null);
  assert.equal(legacyCallInstant("2026-01-15", "25:00"), null);
  assert.equal(legacyCallInstant("2026-01-15", ""), null);
  assert.equal(legacyCallInstant("", ""), null);
  assert.equal(legacyBusinessDate("2026-02-30"), null);
  assert.equal(legacyBusinessDate("2026-01-15")?.toISOString(), "2026-01-15T00:00:00.000Z");
});

test("C6 reboques: plano válido; placa inválida, tipo desconhecido e prestador ausente vão à espera", () => {
  const plan = planLegacyProviderVehicles([
    { rb_id: 1, rb_empresa: 8, rb_placa: "abc-1234", rb_tipo: "Rampa", rb_auto_socorro: 26, rb_apagado: "N" },
    { rb_id: 2, rb_empresa: 8, rb_placa: "33333", rb_tipo: "Rampa", rb_auto_socorro: 26, rb_apagado: "N" },
    { rb_id: 3, rb_empresa: 8, rb_placa: "DEF5678", rb_tipo: "Outro", rb_auto_socorro: 26, rb_apagado: "N" },
    { rb_id: 4, rb_empresa: 8, rb_placa: "GHI9012", rb_tipo: "Lança", rb_auto_socorro: 0, rb_apagado: "S" },
  ]);
  assert.equal(plan.vehicles.length, 1);
  assert.deepEqual(plan.vehicles[0], {
    sourceKey: "1",
    plate: "ABC1234",
    plateOriginal: "abc-1234",
    kind: "RAMPA",
    supplierSourceKey: "26",
    isActive: true,
    branchCode: "8",
  });
  assert.deepEqual(plan.held.map((item) => [item.sourceKey, item.reason]), [
    ["2", "invalid_plate"],
    ["3", "unknown_type"],
    ["4", "missing_supplier"],
  ]);
});

test("C7 autorizações: validade preservada; data impossível e placa inválida vão à espera; apagado revoga", () => {
  const plan = planLegacyProviderVehicleAuthorizations([
    { va_id: 1, va_placa_reboque: "ABC1234", va_liberado_ate: "2026-02-01", va_apagado: "N" },
    { va_id: 2, va_placa_reboque: "ABC1234", va_liberado_ate: "2026-02-30", va_apagado: "N" },
    { va_id: 3, va_placa_reboque: "33333", va_liberado_ate: "2026-02-01", va_apagado: "N" },
    { va_id: 4, va_placa_reboque: "ABC1234", va_liberado_ate: "2026-02-01", va_apagado: "S" },
  ]);
  assert.equal(plan.authorizations.length, 2);
  assert.equal(plan.authorizations[0]!.authorizedUntil?.toISOString(), "2026-02-01T00:00:00.000Z");
  assert.equal(plan.authorizations[1]!.revoked, true);
  assert.deepEqual(plan.held.map((item) => [item.sourceKey, item.reason]), [
    ["2", "date_impossible"],
    ["3", "invalid_plate"],
  ]);
});

test("C8 motoristas: prestador obrigatório; viatura usual normalizada; sem conta não é erro", () => {
  const plan = planLegacyTowDrivers([
    { mt_id: 1, mt_empresa: 8, mt_auto_socorro: 26, mt_apagado: "N", mt_placa: "abc-1234" },
    { mt_id: 2, mt_empresa: 8, mt_auto_socorro: 26, mt_apagado: "N", mt_placa: "" },
    { mt_id: 3, mt_empresa: 8, mt_auto_socorro: 0, mt_apagado: "N", mt_placa: "" },
    { mt_id: 4, mt_empresa: 8, mt_auto_socorro: 26, mt_apagado: "N", mt_placa: "33333" },
  ]);
  assert.equal(plan.drivers.length, 2);
  assert.equal(plan.drivers[0]!.usualPlate, "ABC1234");
  assert.equal(plan.drivers[1]!.usualPlate, null);
  assert.deepEqual(plan.held.map((item) => [item.sourceKey, item.reason]), [
    ["3", "missing_supplier"],
    ["4", "invalid_plate"],
  ]);
});

test("C9 autoridades: username determinístico, matrícula/cartão preservados, unidade por id na ordem", () => {
  const plan = planLegacyAuthorityCredentials([
    { au_id: 8, au_empresa: 8, au_descricao: "Agente Sintetico", au_registro: "12345", au_cart_funcional: "CF-1", au_orgao: 2, au_delegacia: 7, au_uop: 5, au_setor: 6, au_apagado: "N", au_liberado: "S" },
    { au_id: 9, au_empresa: 8, au_descricao: "", au_registro: null, au_apagado: "N" },
    { au_id: 10, au_empresa: 8, au_descricao: "Outro Agente", au_apagado: "S" },
  ]);
  assert.equal(plan.credentials.length, 2);
  const first = plan.credentials[0]!;
  assert.equal(first.username, "agente-8");
  assert.equal(first.registrationNumber, "12345");
  assert.equal(first.functionalCard, "CF-1");
  assert.deepEqual(first.unitRefs, [
    { sourceTable: "orgaos", sourceKey: "2" },
    { sourceTable: "delegacias", sourceKey: "7" },
    { sourceTable: "uop", sourceKey: "5" },
    { sourceTable: "setores", sourceKey: "6" },
  ]);
  assert.equal(plan.credentials[1]!.isActive, false);
  assert.deepEqual(plan.held.map((item) => [item.sourceKey, item.reason]), [["9", "missing_name"]]);
});

test("C10 chamados: código determinístico, instante e km preservados; estado ambíguo vai à espera", () => {
  const plan = planLegacyRemovalCalls([
    { at_id: 1, at_empresa: 8, at_data: "2026-01-15", at_hora: "10:30", at_aberto: "S", at_em_atendimento: "N", chegou: "N", at_chegou: "N", at_tipo_ocorrencia: "Acidente", at_endereco: "Rua Sintetica, 100", at_autoridade: 8, at_motorista: 1, at_km_ate_entrega: 12, at_autoridade_latitude: "-23.5", at_autoridade_longitude: "-46.6", at_cidade: 1 },
    { at_id: 2, at_empresa: 8, at_data: "2026-01-15", at_hora: "10:30", at_aberto: "S", at_em_atendimento: "N", at_chegou: "Z" },
    { at_id: 3, at_empresa: 8, at_data: "2026-02-30", at_hora: "10:30", at_aberto: "S", at_em_atendimento: "N", at_chegou: "N" },
  ]);
  assert.equal(plan.calls.length, 1);
  const call = plan.calls[0]!;
  assert.equal(call.code, "LEG-CHM-1");
  assert.equal(call.status, "open");
  assert.equal(call.requestedAt?.toISOString(), "2026-01-15T13:30:00.000Z");
  assert.equal(call.kmToDelivery, "12");
  assert.equal(call.latitude, "-23.5");
  assert.equal(call.authoritySourceKey, "8");
  assert.equal(call.driverSourceKey, "1");
  assert.deepEqual(plan.held.map((item) => [item.sourceKey, item.reason]), [
    ["2", "ambiguous_state"],
    ["3", "date_impossible"],
  ]);
});

test("C11 veiculos: motivo/origem/destino/UF; UF inválida fica null sem inventar", () => {
  const plan = planLegacyVeiculoCallFields([
    { ve_id: 1, ve_motivo_chamado: "Remocao administrativa", ve_cid_origem: "Cidade A", ve_cid_destino: "Cidade B", ve_uf_origem: "sp", ve_uf_destino: "2" },
  ]);
  assert.deepEqual(plan.fields[0], {
    sourceKey: "1",
    removalReason: "Remocao administrativa",
    originCity: "Cidade A",
    destinationCity: "Cidade B",
    originState: "SP",
    destinationState: null,
  });
});

test("C12 seguradora: só histórico; data impossível vai à espera (P-M09-06=A)", () => {
  const plan = planLegacySeguradoraRows([
    { at_id: 1, at_data: "2026-01-15" },
    { at_id: 2, at_data: "2026-02-30" },
  ]);
  assert.deepEqual(plan.archivedKeys, ["1"]);
  assert.deepEqual(plan.held.map((item) => [item.sourceKey, item.reason]), [["2", "date_impossible"]]);
});

test("C13 unidades: hierarquia setor→delegacia→UOP; pai ausente vai à espera", () => {
  const plan = planLegacyAuthorityUnits({
    sectorRows: [{ st_id: 6, st_descricao: "Setor Sintetico", st_apagado: "N" }],
    delegaciaRows: [
      { de_id: 7, de_nome: "Delegacia Sintetica", de_setor: 6, de_apagado: "N" },
      { de_id: 8, de_nome: "Sem Setor", de_setor: 0, de_apagado: "N" },
    ],
    uopRows: [{ uop_id: 5, uop_nome: "UOP Sintetica", uop_delegacia: 7, uop_patio: 4, uop_apagado: "N" }],
  });
  assert.equal(plan.units.length, 3);
  assert.deepEqual(plan.units.map((unit) => [unit.kind, unit.parentSourceTable, unit.parentSourceKey]), [
    ["SETOR", null, null],
    ["DELEGACIA", "setores", "6"],
    ["UOP", "delegacias", "7"],
  ]);
  assert.equal(plan.units[2]!.yardSourceKey, "4");
  assert.deepEqual(plan.held.map((item) => [item.sourceTable, item.sourceKey, item.reason]), [["delegacias", "8", "missing_parent"]]);
});