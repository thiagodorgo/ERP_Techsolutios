// B-GRV-CARGA-EXCLUIDOS — regra pura: excluído, marca indefinida, pessoas e identificação. Só dado fictício.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import {
  compileM01StatusMap,
  decideM01VehicleRow,
  m01VehicleKeys,
  M01_STATUS_CSV_HEADER,
  parseM01Delimited,
  type M01DecisionContext,
} from "../src/modules/legacy-import/contracts/m01-load-contract.js";
import {
  applyLegacyM08People,
  type M08ProjectionTarget,
  type M08ProjectionTargetTx,
} from "../src/modules/legacy-import/importers/m08.import.js";
import type { LegacyM08Row, LegacyM08Table, PlannedParty } from "../src/modules/legacy-import/importers/m08.js";
import { buildLegacySaleDraft } from "../src/modules/legacy-import/importers/m06-legacy-sale.js";
import * as projection from "../src/modules/legacy-import/importers/m01-projection.js";
import { buildLegM0808Fixture } from "./helpers/leg-m08-08-fixture.js";

const statusMap = compileM01StatusMap(
  parseM01Delimited(readFileSync("docs/migracao-legado/m01/estados.csv", "utf8"), M01_STATUS_CSV_HEADER),
);
const context: M01DecisionContext = {
  actorTenantId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
  statusMap,
  yardMap: new Map([["P1", "patio-1"]]),
  testYardKeys: new Set(["P-TESTE"]),
  branchMap: new Map([["E1", "filial-1"]]),
  ceiling: "2026-11-18",
};

test("carga: excluido nao decide processo em nenhuma situacao", () => {
  assert.equal(statusMap.size, 23);
  for (const status of statusMap.keys()) {
    for (const exitDate of [null, "2026-04-02", "0000-00-00"]) {
      for (const confirmed of ["S", "N"]) {
        const base = { sourceKey: `V-${status}`, status, confirmed, entryDate: "2026-03-10", exitDate, yardKey: "P1", companyKey: "E1" };
        const deleted = decideM01VehicleRow({ ...base, deletionMark: "S" }, context);
        assert.equal(deleted.kind, "excluded", `situação ${status}, saída ${exitDate}`);
        for (const mark of ["", null, undefined, "X", "s", "n", " N", "S "]) {
          const undefinedMark = decideM01VehicleRow({ ...base, deletionMark: mark }, context);
          assert.equal(undefinedMark.kind, "hold", `marca ${JSON.stringify(mark)}`);
          if (undefinedMark.kind === "hold") {
            assert.equal(undefinedMark.reason, "marca_exclusao_indefinida");
            assert.equal(undefinedMark.issueCode, "AMBIGUOUS_OPEN_STATE");
          }
        }
      }
    }
  }
  const alive = decideM01VehicleRow(
    { sourceKey: "V", status: "5", deletionMark: "N", confirmed: "S", entryDate: "2026-03-10", yardKey: "P1", companyKey: "E1" },
    context,
  );
  assert.equal(alive.kind, "work", "controle: o mesmo registro com N vira trabalho");
  const testYard = decideM01VehicleRow({ sourceKey: "T", status: "5", deletionMark: "S", yardKey: "P-TESTE" }, context);
  assert.equal(testYard.kind === "hold" && testYard.reason, "registro_de_teste");

  const decisions = [alive, decideM01VehicleRow({ sourceKey: "X", status: "5", deletionMark: "S" }, context)];
  assert.deepEqual(m01VehicleKeys(["V", "X"], decisions).preservedKeys, ["V", "X"], "na reconciliação, o excluído é preservado");
});

test("carga: levantamento separa dinheiro de foto e cobre todo excluido", () => {
  const vehicle = (id: string, extra: Record<string, unknown> = {}) => ({ ve_id: id, ve_apagado: "S", ve_data_pagto: null, ...extra });
  const money = { ct_receber_pagar: "R", ct_canc: null, ct_apagado: null };
  const signals = projection.collectM01ExcludedSignals({
    vehicles: [
      vehicle("1", { ve_data_pagto: "2026-01-02" }), vehicle("2"), vehicle("3"), vehicle("4"), vehicle("5"), vehicle("6"),
      vehicle("7", { ve_qnt_foto_reparo: "2", ve_data_pagto: "0000-00-00" }), vehicle("8"), vehicle("9"), vehicle("10"),
      { ve_id: "11", ve_apagado: "N", ve_data_pagto: "2026-01-02" },
    ],
    receivables: [
      { ...money, ct_docto: "2", ct_quitado: "S" },
      { ...money, ct_docto: "3", ct_quitado: "N", ct_apagado: "N" },
      { ...money, ct_docto: "9", ct_quitado: "S", ct_canc: "S" },
      { ...money, ct_docto: "9", ct_quitado: "S", ct_apagado: "S" },
      { ...money, ct_docto: "9", ct_quitado: "S", ct_receber_pagar: "P" },
    ],
    currentAccount: [
      { cc_docto: "4", cc_pago: "S", cc_status_nome: null },
      { cc_docto: "3", cc_pago: "N", cc_status_nome: "Pagamento Pendente" },
      { cc_docto: "9", cc_pago: "N", cc_status_nome: "Cancelado" },
    ],
    fiscalDocuments: [
      { df_id_veic: "5", df_status: "Confirmada", df_apagado: "N" },
      { df_id_veic: "9", df_status: "Confirmada", df_apagado: "S" },
    ],
    // K-02: a exclusão antiga marcou também o item; o dinheiro travado nele não se perde.
    vehicleItems: [{ vei_id_veic: "6", vei_travado: "S", vei_apagado: "S" }, { vei_id_veic: "9", vei_travado: "N" }],
    inspections: [{ name: "vistoriacarro", rows: [{ vi_id_veic: "8" }, { vi_id_veic: "6" }] }],
  });
  assert.deepEqual(Object.fromEntries(signals), {
    1: ["dinheiro_recebido"], 2: ["dinheiro_recebido"], 3: ["cobranca_aberta"], 4: ["dinheiro_recebido"],
    5: ["dinheiro_recebido"], 6: ["item_travado", "foto_ou_vistoria"], 7: ["foto_ou_vistoria"], 8: ["foto_ou_vistoria"],
    9: [], 10: [],
  });
});

test("carga: linha excluida nao cria pessoa", async () => {
  const fixture = buildLegM0808Fixture({ organizations: ["EMP1"] });
  const first = (table: LegacyM08Table): LegacyM08Row => fixture.rows[table]![0]!;
  const cases: Partial<Record<LegacyM08Table, { readonly mark: string; readonly row: LegacyM08Row }>> = {
    veiculos: { mark: "ve_apagado", row: { ...first("veiculos"), ve_prop_nome: "Pessoa Ficticia" } },
    veiculos_documentos: { mark: "vd_apagado", row: { ...first("veiculos_documentos"), vd_lib_nome: "Pessoa Ficticia", vd_lib_cpfcnpj: "52998224725" } },
    pessoas: { mark: "pe_apagado", row: { ...first("pessoas"), pe_razao: "Pessoa Ficticia" } },
    motoristas: { mark: "mt_apagado", row: { ...first("motoristas"), mt_descricao: "Pessoa Ficticia" } },
    patios: { mark: "pa_apagado", row: { ...first("patios"), pa_razao: "Empresa Ficticia" } },
    autoridades: { mark: "au_apagado", row: { ...first("autoridades"), au_descricao: "Pessoa Ficticia" } },
    veiculos_autorizados: { mark: "va_apagado", row: { ...first("veiculos_autorizados"), va_prop_nome: "Pessoa Ficticia" } },
    veiculos_apresentar: { mark: "ve_apagado", row: { ...first("veiculos_apresentar"), ve_prop_nome: "Pessoa Ficticia" } },
  };
  assert.equal(Object.keys(cases).length, 8);
  for (const [table, { mark, row }] of Object.entries(cases) as [LegacyM08Table, { mark: string; row: LegacyM08Row }][]) {
    const alive = await loadPeople({ [table]: [{ ...row, [mark]: "N" }] });
    assert.equal(alive.parties.length, 1, `controle: ${table} com N cria pessoa`);
    const deleted = await loadPeople({ [table]: [{ ...row, [mark]: "S" }] });
    assert.equal(deleted.parties.length, 0, `${table} excluída não cria pessoa`);
    assert.equal(deleted.archives, alive.archives, `${table}: o arquivo continua recebendo a linha`);
    assert.deepEqual(deleted.result.reconciliation, { rowsRead: 1, accounted: 1, closed: true }, `${table}: a conta fecha`);
    assert.deepEqual(deleted.result.deletedInSource, { [table]: 1 });
  }

  // K-06: a mesma pessoa citada por um excluído e por um válido existe só pelo válido.
  const vehicle = cases.veiculos!.row;
  const both = await loadPeople({ veiculos: [
    { ...vehicle, ve_id: "1", ve_apagado: "S", ve_prop_cpfcnpj: "52998224725" },
    { ...vehicle, ve_id: "2", ve_apagado: "N", ve_prop_cpfcnpj: "52998224725" },
  ] });
  assert.deepEqual(both.parties.map((party) => party.sourceKeys), [["2"]]);

  // Pessoa vinda das tabelas filhas do veículo excluído também não nasce.
  const buyer = { ...first("veiculos_adicional"), vea_comprador_nome: "Comprador Ficticio", vea_comprador_cpfcnpj: "11144477735" };
  const children = await loadPeople({
    veiculos: [{ ...vehicle, ve_id: "1", ve_apagado: "S" }],
    veiculos_adicional: [{ ...buyer, vea_id: "91", vea_id_veic: "1" }, { ...buyer, vea_id: "92", vea_id_veic: "2" }],
    veiculos_documentos: [{ ...cases.veiculos_documentos!.row, vd_apagado: "N", vd_id_veiculo: "1" }],
  });
  assert.deepEqual(children.parties.map((party) => `${party.sourceTable}#${party.sourceKey}`), ["veiculos_adicional#92"]);
});

const EMPTY_PLATE = { plate: null, outOfFormat: false };
test("carga: identificacao segue a regra da placa", () => {
  const cases: readonly [string | null, { plate: string | null; outOfFormat: boolean }][] = [
    ["ABC1234", { plate: "ABC1234", outOfFormat: false }],
    ["ABC1D23", { plate: "ABC1D23", outOfFormat: false }],
    ["abc-1234", { plate: "ABC1234", outOfFormat: false }],
    [" bra 2e19 ", { plate: "BRA2E19", outOfFormat: false }],
    ["AAA0000", EMPTY_PLATE], ["ZZZ-9999", EMPTY_PLATE],
    ["SEM PLACA", EMPTY_PLATE], ["S/PLACA", EMPTY_PLATE], ["NÃO TEM", EMPTY_PLATE], ["sem", EMPTY_PLATE],
    ["AB12", EMPTY_PLATE], ["0000000", EMPTY_PLATE], ["-------", EMPTY_PLATE], ["", EMPTY_PLATE], [null, EMPTY_PLATE],
    ["AB123CD", { plate: "AB123CD", outOfFormat: true }],
    ["ABC123", { plate: "ABC123", outOfFormat: true }],
  ];
  for (const [raw, expected] of cases) {
    const [step] = plan([{ ve_veic_placa: raw }]);
    assert.equal(step!.identity.plate, expected.plate, `placa ${JSON.stringify(raw)}`);
    assert.deepEqual(step!.notices, expected.outOfFormat ? ["placa_fora_do_formato"] : [], `aviso ${JSON.stringify(raw)}`);
    assert.equal(step!.identity.unidentifiedReason === null, expected.plate !== null && !expected.outOfFormat, `identificado ${raw}`);
  }

  const only = (fields: Record<string, unknown>) => plan([fields])[0]!.identity;
  assert.equal(only({ ve_veic_chassi: "9bw zzz377 vt004251" }).chassis, "9BWZZZ377VT004251");
  assert.equal(only({ ve_veic_chassi: "9BWZZZ377VT004251" }).unidentifiedReason, null, "chassi de 17 identifica");
  assert.equal(only({ ve_veic_chassi: "VT004251" }).chassis, "VT004251", "chassi curto é gravado");
  assert.notEqual(only({ ve_veic_chassi: "VT004251" }).unidentifiedReason, null, "chassi curto não identifica");
  assert.equal(only({ ve_veic_renavan: "0012345678-9" }).renavam, "00123456789");
  assert.equal(only({ ve_veic_renavan: "00123456789" }).unidentifiedReason, null);
  for (const renavam of ["00000000000", "12345678", "123456789012"]) {
    assert.equal(only({ ve_veic_renavan: renavam }).unidentifiedReason, "sem placa, chassi ou RENAVAM válidos no sistema antigo");
  }
  assert.equal(only({}).unidentifiedReason, "sem placa, chassi ou RENAVAM válidos no sistema antigo");
  const full = only({ ve_veic_marca: " Marca ", ve_veic_modelo: "Modelo", ve_veic_cor: "", ve_veic_ano: "2019/2020", ve_veic_motor: "M1", ve_veic_lacre: "L1" });
  assert.deepEqual(
    [full.brand, full.model, full.color, full.year, full.engineNumber, full.sealNumber],
    ["Marca", "Modelo", null, 2019, "M1", "L1"],
  );
  assert.equal(only({ ve_veic_ano: "19" }).year, null);

  // K-08: placa repetida avisa todos os vivos e não une ninguém; encerrado e excluído não contam.
  const steps = plan([
    { ve_veic_placa: "ABC1234", ve_veic_chassi: "9BWZZZ377VT004251" },
    { ve_veic_placa: "abc-1234", ve_veic_chassi: "9BWZZZ377VT004252" },
    { ve_veic_placa: "ABC1234", ve_status: "6", ve_data_saida: "2020-01-01" },
    { ve_veic_placa: "XYZ1234" },
    { ve_veic_placa: "XYZ1234", ve_apagado: "S" },
  ]);
  assert.deepEqual(steps.map((step) => step.kind), ["process", "process", "process", "process", "excluded"]);
  assert.deepEqual(steps.slice(0, 4).map((step) => step.notices), [["placa_repetida_no_patio", "possivel_saida_registrada"], ["placa_repetida_no_patio", "possivel_saida_registrada"], [], []]);
  assert.notEqual(steps[0]!.identity.chassis, steps[1]!.identity.chassis);
  assert.equal(steps[2]!.identity.plate, "ABC1234", "o encerrado também leva a placa");
});

type ProcessStep = Extract<projection.M01ProjectionStep, { readonly kind: "process" }>;
function plan(rows: readonly Record<string, unknown>[]): readonly ProcessStep[] {
  return projection.planM01Projection(
    rows.map((row, index) => ({
      sourceKey: `V${index}`, ve_apagado: "N", ve_status: "5", ve_confirmado: "S", ve_patio: "P1", ve_empresa: "E1", ve_origem: "O1",
      ve_data_entrada: "2019-06-10", ...row,
    })),
    {
      ...context,
      profileByYardMap: new Map([["P1", "perfil-1"]]),
      originAuthorityMap: new Map([["O1", "Órgão de teste"]]),
      cutoverDate: "2026-11-18",
    },
  ) as readonly ProcessStep[];
}

async function loadPeople(rows: Partial<Record<LegacyM08Table, readonly LegacyM08Row[]>>) {
  const parties: PlannedParty[] = [];
  let archives = 0;
  const created = async () => ({ id: "id", created: true });
  const tx: M08ProjectionTargetTx = {
    async resolveMap() { return null; },
    async putMap() {},
    async archive() { archives += 1; },
    async hold() {},
    async recordCounterHold() {},
    async resolveProcessId() { return null; },
    async ensureParty(party) { parties.push(party); return { id: `party-${parties.length}`, created: true }; },
    ensurePartyDocument: created,
    ensurePartyContact: created,
    ensurePartyKind: created,
    ensureProcessPartyRole: created,
    async checkpoint() {},
  };
  const target: M08ProjectionTarget = {
    async resolveBranchId(id) { return id; },
    async resolveYardId() { return null; },
    async resolveAuthorityUnitId() { return null; },
    async runTable(_table, _context, work) { return work(tx); },
  };
  const inventory = readFileSync("docs/migracao-legado/inventario-esquema-m08.csv", "utf8")
    .trimEnd().split(/\r?\n/).slice(1).map((line) => {
      const fields = line.split(";");
      return { itemId: fields[0]!, description: fields[3]!, usage: fields[5]! };
    });
  const result = await applyLegacyM08People({
    sourceSystem: "patio_legacy", importBatchId: "lote", inventory, sourceOrganizationMap: { EMP1: "filial-1" }, rows, target,
  });
  return { parties, archives, result };
}

test("carga: restricao pertence ao veiculo referenciado e nao ao id adicional", async () => {
  const { planM01Restrictions } = await import("../src/modules/legacy-import/importers/m01-restrictions.js");
  const result = planM01Restrictions([{ vea_id: "2", vea_id_veic: "1", vea_tem_renajud: "S", vea_bloqueio: "1" }]);
  assert.deepEqual(result.get("1")?.restrictions.map((item) => item.type), ["RENAJUD"]);
  assert.equal(result.has("2"), false);
});

test("leiloado: data do antigo, valor minimo e ausencia de pagamento", () => {
  const draft = (ve_valor_pago: unknown) => buildLegacySaleDraft({ sourceKey: "V1", ve_valor_pago }, context.ceiling);
  for (const amount of [null, undefined, "", "0.00", "-1", "invalido"]) {
    assert.equal(draft(amount).soldAmount, null);
  }
  assert.equal(draft("0,01").soldAmount, "100.00");
  assert.equal(draft("123.45").soldAmount, "123.45");
  // E2.4: sem data antiga, o livro fica sem data de leilão (a trava da virada é só contábil).
  assert.equal(draft(null).auctionedOn, null);
  const dated = buildLegacySaleDraft({ sourceKey: "V1", ve_leilao_data: "2026-03-10" }, context.ceiling);
  assert.equal(dated.auctionedOn, "2026-03-10");
  assert.equal(dated.frozenAt.toISOString(), "2026-03-11T02:59:59.999Z"); // fim do dia do leilão em São Paulo
});

test("carga: cada situacao nasce no estado certo", () => {
  for (const code of ["7", "9", "12", "15", "16"]) {
    const [step] = plan([{ ve_status: code }]);
    assert.equal(step?.kind, "process", `situação ${code}`);
    assert.equal(step?.status, "ACTIVE_CUSTODY");
    assert.ok(step?.notices.length, `aviso da situação ${code}`);
  }
  const [auctioned, transit, exited] = plan([
    { ve_status: "8" }, { ve_status: "13" }, { ve_status: "5", ve_data_saida: "2020-01-01" },
  ]);
  assert.equal(auctioned?.kind, "process");
  assert.equal(auctioned?.status, "AUCTION_CLOSED");
  assert.ok(auctioned?.enteredAt);
  assert.equal(transit?.enteredAt, null);
  assert.ok(transit?.declaredEnteredAt);
  assert.equal(exited?.kind, "hold");
  assert.equal((exited as unknown as { reason: string }).reason, "saida_registrada_com_situacao_aberta");
});

test("carga: bloqueio nada consta nao deve gerar restricao", async () => {
  const { planM01Restrictions } = await import("../src/modules/legacy-import/importers/m01-restrictions.js");
  const result = planM01Restrictions([{ vea_id: "10", vea_id_veic: "4", vea_bloqueio: "1" }]);
  assert.deepEqual(result.get("4")?.restrictions ?? [], []);
  const zero = planM01Restrictions([{ vea_id: "11", vea_id_veic: "5", vea_bloqueio: "0" }]);
  assert.deepEqual(zero.get("5")?.restrictions ?? [], []);
  const empty = planM01Restrictions([{ vea_id: "12", vea_id_veic: "6", vea_bloqueio: "" }]);
  assert.deepEqual(empty.get("6")?.restrictions ?? [], []);
});

test("carga: renajud e financiamento pertencem a cada veiculo", async () => {
  const { planM01Restrictions } = await import("../src/modules/legacy-import/importers/m01-restrictions.js");
  const result = planM01Restrictions([
    { vea_id: "20", vea_id_veic: "1", vea_tem_renajud: "S" },
    { vea_id: "1", vea_id_veic: "2", vea_financiado: "S" },
  ]);
  assert.deepEqual(result.get("1")?.restrictions.map((item) => item.type), ["RENAJUD"]);
  assert.deepEqual(result.get("2")?.restrictions.map((item) => item.type), ["FINANCING"]);
});

test("carga: bloqueios judiciais e comuns seguem os codigos legados", async () => {
  const { planM01Restrictions } = await import("../src/modules/legacy-import/importers/m01-restrictions.js");
  for (const code of ["2", "3", "7"]) {
    const result = planM01Restrictions([{ vea_id: "99", vea_id_veic: "1", vea_bloqueio: code }]);
    assert.deepEqual(result.get("1")?.restrictions.map((item) => item.type), ["BLOCK"]);
  }
  for (const code of ["4", "5", "6", "8", "9", "10", "11", "12", "13", "14"]) {
    const result = planM01Restrictions([{ vea_id: "99", vea_id_veic: "1", vea_bloqueio: code }]);
    assert.deepEqual(result.get("1")?.restrictions.map((item) => item.type), ["JUDICIAL_CASE"]);
  }
});

test("carga: codigo desconhecido de bloqueio gera aviso", async () => {
  const { planM01Restrictions } = await import("../src/modules/legacy-import/importers/m01-restrictions.js");
  const result = planM01Restrictions([{ vea_id: "90", vea_id_veic: "1", vea_bloqueio: "99" }]);
  assert.equal(result.get("1")?.restrictions.length, 0);
  assert.deepEqual(result.get("1")?.notices, ["codigo_bloqueio_desconhecido:99"]);
});

test("carga: situacoes bloqueada e furto produzem restricao mesmo sem marca adicional", async () => {
  const { planM01Restrictions } = await import("../src/modules/legacy-import/importers/m01-restrictions.js");
  const result = planM01Restrictions([], [{ sourceKey: "1", ve_status: "15" }, { sourceKey: "2", ve_status: "16" }]);
  assert.deepEqual(result.get("1")?.restrictions.map((item) => item.type), ["BLOCK"]);
  assert.deepEqual(result.get("2")?.restrictions.map((item) => item.type), ["THEFT"]);
});

test("carga: furto declarado no adicional gera restricao", async () => {
  const { planM01Restrictions } = await import("../src/modules/legacy-import/importers/m01-restrictions.js");
  const result = planM01Restrictions([{ vea_id: "99", vea_id_veic: "1", vea_roubo: "S" }]);
  assert.deepEqual(result.get("1")?.restrictions.map((item) => item.type), ["THEFT"]);
});

test("carga: transito antigo e veiculo fora da lista recebem motivo proprio", () => {
  const [transit, outside] = plan([{ ve_status: "13", ve_data_entrada: "2020-01-01" }, { ve_status: "20", ve_data_saida: null }]);
  assert.ok(transit?.notices.includes("em_transito_antigo"));
  assert.equal((outside as unknown as { reason: string }).reason, "fora_da_lista_em_patio");
});

test("carga: outra ficha com saida posterior avisa possivel saida", () => {
  const [open] = plan([
    { ve_veic_placa: "ABC1234", ve_data_entrada: "2019-06-10" },
    { ve_veic_placa: "ABC1234", ve_status: "6", ve_data_saida: "2020-01-01" },
  ]);
  assert.ok(open?.notices.includes("possivel_saida_registrada"));
});

test("carga: bloqueio por situacao nao duplica restricao existente", async () => {
  const { planM01Restrictions } = await import("../src/modules/legacy-import/importers/m01-restrictions.js");
  const result = planM01Restrictions([{ vea_id: "7", vea_id_veic: "1", vea_tem_renajud: "S" }], [{ sourceKey: "1", ve_status: "15" }]);
  assert.deepEqual(result.get("1")?.restrictions.map((item) => item.type), ["RENAJUD"]);
});
