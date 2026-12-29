import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import { applyLegacyM09Foundation, type M09ProjectionTarget } from "../src/modules/legacy-import/importers/m09.import.js";
import type { LegacyM09Row } from "../src/modules/legacy-import/importers/m09.js";
import type { LegacyImportIssueDraft } from "../src/modules/legacy-import/legacy-import-issues.types.js";
import { legacyIssueKeyRef } from "../src/modules/legacy-import/legacy-import-issues.service.js";

// B-GRV-M09-AUTORIZACAO-APAGADA — a carga grava no reboque a autorização que vale no sistema velho, ou nulo.
// O alvo em memória imita o repositório Prisma em dois pontos que mudam o resultado: `resolveMap` devolve o
// PRIMEIRO mapa da linha (created_at asc) e a espera guarda o PRIMEIRO registro por linha e código (update: {}).

const inventory = readFileSync(new URL("../docs/migracao-legado/inventario-esquema-m09.csv", import.meta.url), "utf8")
  .replaceAll("\r\n", "\n").trimEnd().split("\n").slice(1)
  .map((line) => {
    const columns = line.split(";");
    return { itemId: columns[0]!, description: columns[3]!, usage: columns[5]! };
  });

const ABC = "ABC1234";
const DEF = "DEF5678";
const TRUCK = "GHI9012";
const FILIAL_1 = "filial-1";
const FILIAL_2 = "filial-2";

class Carga {
  readonly maps = new Map<string, string[]>();
  readonly issues = new Map<string, LegacyImportIssueDraft>();
  readonly vehicles = new Map<string, { plate: string; until: Date | null }>();

  /** Uma carga: cada uma abre a própria área de espera (o lote faz parte da chave), mas os mapas continuam. */
  async rodar(
    reboques: Readonly<Record<string, string>>,
    autorizacoes: readonly LegacyM09Row[],
    dePara: Readonly<Record<string, string>> = { "8": FILIAL_1 },
    filiaisDaOrganizacao: readonly string[] = [FILIAL_1, FILIAL_2],
  ) {
    this.issues.clear();
    const naoUsado = (): never => { throw new Error("alvo não usado neste teste"); };
    const resolveMap = (table: string, key: string, model: string) => Promise.resolve(this.maps.get(`${table}|${key}|${model}`)?.[0] ?? null);
    const target: M09ProjectionTarget = {
      resolveMap,
      putMap: (map) => {
        const mapKey = `${map.sourceTable}|${map.sourceKey}|${map.targetModel}`;
        const ids = this.maps.get(mapKey) ?? [];
        if (!ids.includes(map.targetId)) this.maps.set(mapKey, [...ids, map.targetId]);
        return Promise.resolve();
      },
      archive: () => Promise.resolve(),
      hold: (issue) => {
        const issueKey = `${issue.sourceTable}|${issue.sourceKeyRef}|${issue.issueCode}`;
        if (!this.issues.has(issueKey)) this.issues.set(issueKey, issue);
        return Promise.resolve();
      },
      resolveCallYardHold: () => Promise.resolve(),
      resolveSupplierId: () => Promise.resolve("prestador"),
      resolveBranchId: (code) => Promise.resolve(filiaisDaOrganizacao.includes(dePara[code] ?? "") ? dePara[code]! : null),
      ensureProviderVehicle: async (vehicle) => {
        const id = (await resolveMap("reboques", vehicle.sourceKey, "ProviderVehicle")) ?? `reboque-${vehicle.sourceKey}`;
        this.vehicles.set(id, { plate: vehicle.plate, until: this.vehicles.get(id)?.until ?? null });
        return { id };
      },
      findProviderVehicleIdsByPlate: (plate) => Promise.resolve([...this.vehicles].filter(([, vehicle]) => vehicle.plate === plate).map(([id]) => id)),
      setProviderVehicleAuthorization: (id, until) => {
        this.vehicles.get(id)!.until = until;
        return Promise.resolve();
      },
      listProviderVehiclesAuthorizedBy: (sourceKey) => {
        const vinculos = [...this.maps].filter(([mapKey]) => mapKey.startsWith(`veiculos_autorizados|${sourceKey}|ProviderVehicle`));
        const ids = [...new Set(vinculos.flatMap(([, alvos]) => alvos))];
        return Promise.resolve(ids.map((id) => ({
          providerVehicleId: id,
          authorizedUntil: this.vehicles.get(id)!.until,
          targetModels: vinculos.filter(([, alvos]) => alvos.includes(id)).map(([mapKey]) => mapKey.split("|")[2]!),
        })));
      },
      resolveYardId: naoUsado,
      resolveCityName: naoUsado,
      resolveAuthorityUnit: naoUsado,
      ensureAuthorityUnit: naoUsado,
      resolveMotoristaUserId: naoUsado,
      resolveTowDriverYard: naoUsado,
      confirmTowDriverYard: naoUsado,
      resolveTowDriverName: naoUsado,
      ensureTowDriver: naoUsado,
      ensureAuthorityCredential: naoUsado,
      ensureRemovalCall: naoUsado,
      resolveVeiculoWorkOrderId: naoUsado,
      applyVeiculoCallFields: naoUsado,
    };
    return applyLegacyM09Foundation({
      sourceSystem: "patio_legacy",
      importBatchId: "lote",
      inventory,
      reboqueRows: Object.entries(reboques).map(([id, placa]) => ({
        rb_id: Number(id), rb_empresa: 8, rb_placa: placa, rb_tipo: "Rampa", rb_auto_socorro: 26, rb_apagado: "N",
      })),
      veiculoAutorizadoRows: autorizacoes,
      sourceOrganizationMap: dePara,
      target,
    });
  }

  data(rebId: string): string | null {
    const vehicle = this.vehicles.get(`reboque-${rebId}`);
    assert.ok(vehicle, `reboque ${rebId} existe`);
    return vehicle.until?.toISOString().slice(0, 10) ?? null;
  }

  esperas(vaId: number): string[] {
    const ref = legacyIssueKeyRef("patio_legacy", "veiculos_autorizados", String(vaId));
    return [...this.issues.values()].filter((issue) => issue.sourceKeyRef === ref).map((issue) => `${issue.issueCode}/${issue.severity}`).sort();
  }

  motivos(vaId: number): string {
    const ref = legacyIssueKeyRef("patio_legacy", "veiculos_autorizados", String(vaId));
    return [...this.issues.values()].filter((issue) => issue.sourceKeyRef === ref).map((issue) => issue.reason).join(" ");
  }
}

function linha(id: number, ate: string | null, extra: LegacyM09Row = {}): LegacyM09Row {
  return { va_id: id, va_empresa: 8, va_placa_reboque: ABC, va_placa: "", va_liberado_ate: ate, va_apagado: "N", ...extra };
}

function nasDuasOrdens(linhas: readonly LegacyM09Row[]): readonly (readonly LegacyM09Row[])[] {
  return [linhas, [...linhas].reverse()];
}

test("T-01 a ordem das linhas da mesma placa não decide a autorização", async () => {
  const casos: ReadonlyArray<{ nome: string; linhas: LegacyM09Row[]; esperado: string | null }> = [
    { nome: "válida e apagada", linhas: [linha(1, "2026-12-28"), linha(2, "2026-12-20", { va_apagado: "S" })], esperado: "2026-12-28" },
    { nome: "válida e apagada com data mais longa", linhas: [linha(1, "2026-12-28"), linha(2, "2027-06-30", { va_apagado: "S" })], esperado: "2026-12-28" },
    { nome: "válida e vencida", linhas: [linha(1, "2026-12-28"), linha(2, "2020-01-10")], esperado: "2026-12-28" },
    { nome: "duas válidas", linhas: [linha(1, "2026-12-28"), linha(2, "2027-01-15")], esperado: "2027-01-15" },
    { nome: "só apagadas com data futura", linhas: [linha(1, "2026-12-28", { va_apagado: "S" }), linha(2, "2027-06-30", { va_apagado: "S" })], esperado: null },
  ];
  for (const caso of casos) {
    for (const linhas of nasDuasOrdens(caso.linhas)) {
      const carga = new Carga();
      const resultado = await carga.rodar({ "1": ABC }, linhas);
      assert.equal(carga.data("1"), caso.esperado, `${caso.nome}, começando pela linha ${String(linhas[0]!.va_id)}`);
      assert.equal(resultado.authorizations, 2, `${caso.nome}: as duas linhas ficam ligadas ao reboque`);
      assert.equal(resultado.held, 0, `${caso.nome}: nada vai à espera`);
    }
  }
});

test("T-02 dúvida não autoriza: marca diferente de N, sem data e data impossível", async () => {
  for (const marca of ["", " ", null, undefined, "S", "s", "X"]) {
    const carga = new Carga();
    await carga.rodar({ "1": ABC }, [linha(1, "2026-12-28", { va_apagado: marca })]);
    assert.equal(carga.data("1"), null, `va_apagado ${JSON.stringify(marca)} conta como apagada`);
    assert.deepEqual(carga.esperas(1), [], `va_apagado ${JSON.stringify(marca)} não gera aviso`);
  }
  for (const marca of ["N", "n", " N "]) {
    const carga = new Carga();
    await carga.rodar({ "1": ABC }, [linha(1, "2026-12-28", { va_apagado: marca })]);
    assert.equal(carga.data("1"), "2026-12-28", `va_apagado ${JSON.stringify(marca)} é linha ativa`);
  }

  const semData = new Carga();
  await semData.rodar({ "1": ABC }, [linha(1, null)]);
  assert.equal(semData.data("1"), null);
  assert.deepEqual(semData.esperas(1), ["UNKNOWN_CODE/review"]);
  assert.match(semData.motivos(1), /ativa sem data/);

  const impossivel = new Carga();
  await impossivel.rodar({ "1": ABC }, [linha(1, "2026-02-31")]);
  assert.equal(impossivel.data("1"), null);
  assert.deepEqual(impossivel.esperas(1), ["DATE_IMPOSSIBLE/review"]);

  // Outra linha com data resolve a placa: a que não tem data deixa de ser dúvida.
  const comOutra = new Carga();
  await comOutra.rodar({ "1": ABC }, [linha(1, null), linha(2, "2026-12-28")]);
  assert.equal(comOutra.data("1"), "2026-12-28");
  assert.deepEqual(comOutra.esperas(1), []);
});

test("T-03 recarga não deixa autorização antiga no reboque", async () => {
  const antes = { "1": ABC, "2": DEF };
  const doisComAMesma = { "1": ABC, "2": ABC };
  const casos: ReadonlyArray<{ nome: string; linha: LegacyM09Row; reboques?: Record<string, string>; datas: [string | null, string | null]; esperas: string[] }> = [
    { nome: "apagada", linha: linha(1, "2026-12-28", { va_apagado: "S" }), datas: [null, null], esperas: [] },
    { nome: "data impossível", linha: linha(1, "2026-02-31"), datas: [null, null], esperas: ["DATE_IMPOSSIBLE/review"] },
    { nome: "placa inválida", linha: linha(1, "2026-12-28", { va_placa_reboque: "??" }), datas: [null, null], esperas: ["UNKNOWN_CODE/blocking"] },
    { nome: "outra placa", linha: linha(1, "2026-12-28", { va_placa_reboque: DEF }), datas: [null, "2026-12-28"], esperas: [] },
    { nome: "empresa sem de-para", linha: linha(1, "2026-12-28", { va_empresa: 99 }), datas: [null, null], esperas: ["ORPHAN_PARENT/blocking"] },
    { nome: "dois reboques, linha apagada", linha: linha(1, "2026-12-28", { va_apagado: "S" }), reboques: doisComAMesma, datas: [null, null], esperas: ["ORPHAN_PARENT/blocking"] },
    { nome: "dois reboques, data encurtada", linha: linha(1, "2026-12-20"), reboques: doisComAMesma, datas: [null, null], esperas: ["ORPHAN_PARENT/blocking"] },
    { nome: "dois reboques, linha ainda válida", linha: linha(1, "2026-12-28"), reboques: doisComAMesma, datas: [null, null], esperas: ["ORPHAN_PARENT/blocking"] },
  ];
  for (const caso of casos) {
    const carga = new Carga();
    await carga.rodar(antes, [linha(1, "2026-12-28")]);
    assert.equal(carga.data("1"), "2026-12-28", `${caso.nome}: a primeira carga autoriza`);
    await carga.rodar(caso.reboques ?? antes, [caso.linha]);
    assert.deepEqual([carga.data("1"), carga.data("2")], caso.datas, caso.nome);
    assert.deepEqual(carga.esperas(1), caso.esperas, caso.nome);
  }

  // A linha cede lugar a outra que autoriza o mesmo reboque: vale a dela, nas duas ordens.
  for (const linhas of nasDuasOrdens([linha(1, "2026-12-28", { va_apagado: "S" }), linha(2, "2026-12-24")])) {
    const carga = new Carga();
    await carga.rodar(antes, [linha(1, "2026-12-28")]);
    await carga.rodar(antes, linhas);
    assert.equal(carga.data("1"), "2026-12-24");
  }

  // Reboque sem linha nenhuma no velho mantém a data posta no ERP.
  const doErp = new Carga();
  await doErp.rodar(antes, [linha(1, "2026-12-28")]);
  doErp.vehicles.get("reboque-2")!.until = new Date("2027-03-01T00:00:00.000Z");
  await doErp.rodar(antes, [linha(1, "2026-12-28")]);
  assert.deepEqual([doErp.data("1"), doErp.data("2")], ["2026-12-28", "2027-03-01"]);
});

test("T-05 só a empresa com de-para autoriza, e filiais diferentes não autorizam", async () => {
  const outra = { va_empresa: 26 };

  const semDePara = new Carga();
  await semDePara.rodar({ "1": ABC }, [linha(1, "2026-12-28", { va_empresa: 99 })]);
  assert.equal(semDePara.data("1"), null);
  assert.deepEqual(semDePara.esperas(1), ["ORPHAN_PARENT/blocking"]);

  for (const empresa of [null, 0, ""]) {
    const semEmpresa = new Carga();
    await semEmpresa.rodar({ "1": ABC }, [linha(1, "2026-12-28", { va_empresa: empresa })]);
    assert.equal(semEmpresa.data("1"), null, `empresa ${JSON.stringify(empresa)}`);
    assert.deepEqual(semEmpresa.esperas(1), ["ORPHAN_PARENT/blocking"]);
    assert.match(semEmpresa.motivos(1), /sem empresa antiga/);
  }

  const filialAlheia = new Carga();
  await filialAlheia.rodar({ "1": ABC }, [linha(1, "2026-12-28", outra)], { "8": FILIAL_1, "26": FILIAL_2 }, [FILIAL_1]);
  assert.equal(filialAlheia.data("1"), null, "filial de outra organização não autoriza");
  assert.deepEqual(filialAlheia.esperas(1), ["ORPHAN_PARENT/blocking"]);

  for (const linhas of nasDuasOrdens([linha(1, "2020-01-10"), linha(2, "2026-12-28", { va_empresa: 99 })])) {
    const carga = new Carga();
    await carga.rodar({ "1": ABC }, linhas);
    assert.equal(carga.data("1"), "2020-01-10", "vale a da empresa certa, mesmo vencida");
    assert.deepEqual(carga.esperas(1), []);
    assert.deepEqual(carga.esperas(2), ["ORPHAN_PARENT/blocking"]);
  }

  for (const linhas of nasDuasOrdens([linha(1, "2026-12-24"), linha(2, "2026-12-28", outra)])) {
    const mesmaFilial = new Carga();
    await mesmaFilial.rodar({ "1": ABC }, linhas, { "8": FILIAL_1, "26": FILIAL_1 });
    assert.equal(mesmaFilial.data("1"), "2026-12-28");
    for (const id of [1, 2]) {
      assert.deepEqual(mesmaFilial.esperas(id), ["UNKNOWN_CODE/review"]);
      assert.match(mesmaFilial.motivos(id), /mais de uma empresa antiga/);
    }

    const filiaisDiferentes = new Carga();
    await filiaisDiferentes.rodar({ "1": ABC }, linhas, { "8": FILIAL_1, "26": FILIAL_2 });
    assert.equal(filiaisDiferentes.data("1"), null);
    for (const id of [1, 2]) {
      assert.deepEqual(filiaisDiferentes.esperas(id), ["ORPHAN_PARENT/blocking", "UNKNOWN_CODE/review"]);
      assert.match(filiaisDiferentes.motivos(id), /filiais diferentes/);
    }
  }

  // Linha de empresa sem de-para não apaga a data posta no ERP.
  const doErp = new Carga();
  await doErp.rodar({ "1": ABC }, []);
  doErp.vehicles.get("reboque-1")!.until = new Date("2027-03-01T00:00:00.000Z");
  await doErp.rodar({ "1": ABC }, [linha(1, "2026-12-28", { va_empresa: 99 })]);
  assert.equal(doErp.data("1"), "2027-03-01");
});

test("T-06 autorização pela placa do caminhão abre aviso", async () => {
  const comCaminhao = new Carga();
  await comCaminhao.rodar({ "1": ABC }, [linha(1, "2026-12-28", { va_placa: TRUCK })]);
  assert.equal(comCaminhao.data("1"), "2026-12-28", "o aviso não muda a data");
  assert.deepEqual(comCaminhao.esperas(1), ["UNKNOWN_CODE/review"]);
  assert.match(comCaminhao.motivos(1), /placa do caminhão/);

  // O aviso do caminhão não se perde quando a linha tem outro, e placa nenhuma vai no texto.
  const comOutroAviso = new Carga();
  await comOutroAviso.rodar({ "1": ABC }, [linha(1, "2026-12-24", { va_placa: TRUCK }), linha(2, "2026-12-28", { va_empresa: 26 })], { "8": FILIAL_1, "26": FILIAL_1 });
  assert.match(comOutroAviso.motivos(1), /mais de uma empresa antiga.*placa do caminhão/);
  for (const texto of [comCaminhao.motivos(1), comOutroAviso.motivos(1), comOutroAviso.motivos(2)]) {
    assert.equal(texto.includes(ABC) || texto.includes(TRUCK), false);
  }

  for (const [nome, extra] of [
    ["placa igual", { va_placa: "abc-1234" }],
    ["placa vazia", { va_placa: "" }],
    ["linha apagada", { va_placa: TRUCK, va_apagado: "S" }],
  ] as const) {
    const carga = new Carga();
    await carga.rodar({ "1": ABC }, [linha(1, "2026-12-28", extra)]);
    assert.deepEqual(carga.esperas(1), [], nome);
  }
});

// G1 da revisão do PR: a linha pode ter autorizado vários reboques ao longo das cargas.
const QUATRO = { "1": "AAA1111", "2": "BBB2222", "3": "CCC3333", "4": "DDD4444" };
const PLACAS = Object.values(QUATRO);
const pessoa = (carga: Carga, rebId: string, data: string) => {
  carga.vehicles.get(`reboque-${rebId}`)!.until = new Date(`${data}T00:00:00.000Z`);
};

for (const trocas of [1, 2, 3]) {
  test(`T-07 linha que trocou de placa ${trocas} vez(es) e deixa de valer não deixa nenhum reboque autorizado`, async () => {
    const fins: ReadonlyArray<[string, LegacyM09Row]> = [
      ["data impossível", { va_liberado_ate: "2026-02-31" }],
      ["empresa sem de-para", { va_empresa: 99 }],
      ["placa inválida", { va_placa_reboque: "??" }],
      ["apagada", { va_apagado: "S" }],
    ];
    for (const [nome, fim] of fins) {
      const carga = new Carga();
      for (let i = 0; i <= trocas; i += 1) await carga.rodar(QUATRO, [linha(1, `2027-01-1${i}`, { va_placa_reboque: PLACAS[i] })]);
      const autorizado = String(trocas + 1);
      assert.deepEqual(["1", "2", "3", "4"].filter((id) => carga.data(id)), [autorizado], `${nome}: só o último reboque está autorizado`);
      await carga.rodar(QUATRO, [linha(1, `2027-01-1${trocas}`, { va_placa_reboque: PLACAS[trocas], ...fim })]);
      assert.deepEqual(["1", "2", "3", "4"].map((id) => carga.data(id)), [null, null, null, null], nome);
    }
  });
}

test("T-08 a limpeza não tira a data dada por outra linha de origem", async () => {
  const antes = { "1": ABC, "2": DEF };
  for (const fim of [{ va_liberado_ate: "2026-02-31" }, { va_empresa: 99 }, { va_apagado: "S", va_placa_reboque: ABC }]) {
    const carga = new Carga();
    await carga.rodar(antes, [linha(1, "2027-01-10")]);
    await carga.rodar(antes, [linha(1, "2027-02-10", { va_placa_reboque: DEF }), linha(2, "2027-03-10")]);
    assert.deepEqual([carga.data("1"), carga.data("2")], ["2027-03-10", "2027-02-10"]);
    // Lote só com a linha 1: a data do reboque 1 é da linha 2 e fica.
    await carga.rodar(antes, [linha(1, "2027-02-10", { va_placa_reboque: DEF, ...fim })]);
    assert.deepEqual([carga.data("1"), carga.data("2")], ["2027-03-10", null], JSON.stringify(fim));
  }
});

test("T-09 a limpeza não tira a data posta por pessoa no ERP", async () => {
  const antes = { "1": ABC, "2": DEF };
  for (const fim of [{}, { va_liberado_ate: "2026-02-31" }, { va_empresa: 99 }, { va_apagado: "S" }]) {
    const carga = new Carga();
    await carga.rodar(antes, [linha(1, "2027-01-10")]);
    await carga.rodar(antes, [linha(1, "2027-02-10", { va_placa_reboque: DEF })]);
    pessoa(carga, "1", "2027-05-01");
    await carga.rodar(antes, [linha(1, "2027-02-10", { va_placa_reboque: DEF, ...fim })]);
    assert.equal(carga.data("1"), "2027-05-01", JSON.stringify(fim));
  }

  // Linha que só existe apagada não decide nada: a data da pessoa fica, também na repetição.
  const soApagada = new Carga();
  await soApagada.rodar(antes, [linha(1, "2027-01-10", { va_apagado: "S" })]);
  pessoa(soApagada, "1", "2027-05-01");
  for (let i = 0; i < 2; i += 1) await soApagada.rodar(antes, [linha(1, "2027-01-10", { va_apagado: "S" })]);
  assert.equal(soApagada.data("1"), "2027-05-01");
});

test("T-10 vínculo de carga antiga, sem registro da data dada, perde a data", async () => {
  const carga = new Carga();
  await carga.rodar({ "1": ABC }, []);
  carga.maps.set("veiculos_autorizados|1|ProviderVehicle", ["reboque-1"]);
  pessoa(carga, "1", "2027-05-01");
  await carga.rodar({ "1": ABC }, [linha(1, "2026-02-31")]);
  assert.equal(carga.data("1"), null, "na dúvida sobre quem deu a data, não autoriza");
});
