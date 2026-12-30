// B-CADASTROS-COMPLETOS F1 (R0) — T-01: a guarda do registro ÚNICO de critérios.
//
// Enumera TODAS as portas de criação (rotas POST montadas em `src/app.ts`, modelos com `create` pelo Prisma
// em `src/**` e tabelas com `INSERT INTO` direto) e cruza com `config/requisitos-de-criacao.json`. Vermelho quando:
//   - nasce porta de criação sem linha no registro E sem estar em `semCriterio` (a lista `semCriterio` SÓ ENCOLHE —
//     âncora `semCriterioSomenteEncolhe` no gerador);
//   - `conferidoEm` aponta arquivo que não existe.
import assert from "node:assert/strict";
import test, { before } from "node:test";
import { fileURLToPath } from "node:url";
import { readCreationRequirements } from "../src/modules/creation-requirements/creation-requirements.js";

import {
  enumerarModelosComCreate,
  enumerarRotasDeCriacaoPost,
  enumerarTabelasComInsert,
  lerRegistro,
  lerSemCriterioCongelado,
  motivoInternoEhValido,
  motivoInternoObrigatorio,
  semCriterioCongelado,
  semCriterioSomenteEncolhe,
  verificarCobertura,
} from "../scripts/creation-requirements.mjs";

let censo: { rotas: string[]; modelos: string[]; tabelas: string[] };

before(async () => {
  process.env.LOG_LEVEL = "silent";
  process.env.CORE_SAAS_PERSISTENCE = "memory";
  delete process.env.DATABASE_URL;
  delete process.env.REDIS_URL;
  censo = {
    rotas: await enumerarRotasDeCriacaoPost(),
    modelos: enumerarModelosComCreate(),
    tabelas: enumerarTabelasComInsert(),
  };
});

test("T-01 guarda verde no head: toda porta, modelo e tabela têm linha no registro", () => {
  assert.doesNotThrow(() => readCreationRequirements(), "o servidor precisa aceitar o formato do registro");
  const resultado = verificarCobertura({ ...censo, registro: lerRegistro() });
  assert.deepEqual(resultado.violacoes, [], `violações: ${resultado.violacoes.join(" | ")}`);
});

test("T-01 ratchet: porta nova sem linha faria o `semCriterio` crescer — a guarda acusa", () => {
  const original = lerRegistro();
  assert.ok(original.semCriterio.length > 0, "o registro precisa ter entries em semCriterio");
  const modificado = JSON.parse(JSON.stringify(original));
  modificado.semCriterio.shift(); // tira UMA declaração — aquele porto passa a "não declarado" (crescimento)
  const resultado = verificarCobertura({ ...censo, registro: modificado });
  assert.ok(
    resultado.violacoes.some((v) => v.startsWith("semCriterio cresceria")),
    `esperava violação de crescimento; veio: ${resultado.violacoes.join(" | ")}`,
  );
});

test("T-01 conferidoEm apontando arquivo que não existe acusa", () => {
  const modificado = JSON.parse(JSON.stringify(lerRegistro()));
  const chave = Object.keys(modificado.cadastros)[0];
  modificado.cadastros[chave].conferidoEm = { arquivo: "src/modulos/inexistente/nada.ts", funcao: "x" };
  const resultado = verificarCobertura({ ...censo, registro: modificado });
  assert.ok(
    resultado.violacoes.some((v) => v.startsWith("conferidoEm inexistente")),
    `esperava violação de conferidoEm; veio: ${resultado.violacoes.join(" | ")}`,
  );
});

test("T-01 âncora da mutação M-02 está ligada", () => {
  assert.equal(semCriterioSomenteEncolhe, true);
});

// --- F1 #1180 — a trava dos critérios trava de verdade ---------------------------------------------

test("T-01 #1180: a lista congelada contém todo o semCriterio atual (semCriterio é subconjunto)", () => {
  const congelado = new Set(lerSemCriterioCongelado());
  const atual = new Set(lerRegistro().semCriterio ?? []);
  const fora = [...atual].filter((x) => !congelado.has(x));
  assert.deepEqual(fora, [], `semCriterio não é subconjunto da lista congelada: ${fora.join(" | ")}`);
});

test("T-01 #1180: porta nova escrita em semCriterio reprova (congelamento)", () => {
  const modificado = JSON.parse(JSON.stringify(lerRegistro()));
  modificado.semCriterio.push("MODELO portaNovaIneditaXyz");
  const resultado = verificarCobertura({ ...censo, registro: modificado });
  assert.ok(
    resultado.violacoes.some((v) => v.startsWith("semCriterio cresceu")),
    `esperava violação de congelamento (porta nova fora da lista); veio: ${resultado.violacoes.join(" | ")}`,
  );
});

test("T-01 #1180: troca (tira uma, põe outra) reprova", () => {
  const modificado = JSON.parse(JSON.stringify(lerRegistro()));
  const removida = modificado.semCriterio.shift(); // tira UMA existente
  modificado.semCriterio.push("ROTA POST /api/v1/porta-nova-inedita");
  const resultado = verificarCobertura({ ...censo, registro: modificado });
  assert.ok(
    resultado.violacoes.some((v) => v.startsWith("semCriterio cresceu")),
    `esperava o congelamento acusando a porta nova; veio: ${resultado.violacoes.join(" | ")}`,
  );
  // a porta tirada de semCriterio sem virar critério também é acusada pelo ratchet antigo
  assert.ok(
    resultado.violacoes.some((v) => v.startsWith("semCriterio cresceria")),
    `esperava também o ratchet antigo acusando a porta removida (${removida}); veio: ${resultado.violacoes.join(" | ")}`,
  );
});

test("T-01 #1180: interno com motivo vazio reprova", () => {
  const modificado = JSON.parse(JSON.stringify(lerRegistro()));
  const chave = Object.keys(modificado.internos)[0];
  modificado.internos[chave].motivo = "   ";
  const resultado = verificarCobertura({ ...censo, registro: modificado });
  assert.ok(
    resultado.violacoes.some((v) => v.startsWith("internos sem motivo escrito")),
    `esperava violação de motivo vazio; veio: ${resultado.violacoes.join(" | ")}`,
  );
});

test("T-01 #1180: interno com motivo genérico reprova", () => {
  const modificado = JSON.parse(JSON.stringify(lerRegistro()));
  const chave = Object.keys(modificado.internos)[0];
  modificado.internos[chave].motivo = "acao";
  const resultado = verificarCobertura({ ...censo, registro: modificado });
  assert.ok(
    resultado.violacoes.some((v) => v.startsWith("internos sem motivo escrito")),
    `esperava violação de motivo genérico; veio: ${resultado.violacoes.join(" | ")}`,
  );
});

test("T-01 scripts: INSERT em SQL e create em script entram no censo e a porta inédita reprova", () => {
  const raiz = fileURLToPath(new URL("./fixtures/creation-requirements-censo/", import.meta.url));
  const modelos = enumerarModelosComCreate(raiz);
  const tabelas = enumerarTabelasComInsert(raiz);
  assert.deepEqual(modelos, ["thirdPartyVehicleIdentity"], "censo do fixture deve ler o create do script e nada fora da raiz");
  assert.ok(modelos.includes("thirdPartyVehicleIdentity"), "create do script não foi censado");
  assert.deepEqual(tabelas, ["inventario_teste_guard"], "censo do fixture deve ler o SQL e nada fora da raiz");
  assert.ok(tabelas.includes("inventario_teste_guard"), "INSERT do SQL não foi censado");
  const resultado = verificarCobertura({ rotas: [], modelos, tabelas, registro: lerRegistro() });
  assert.ok(resultado.faltando.includes("TABELA inventario_teste_guard"));
  assert.ok(resultado.violacoes.some((v: string) => v.includes("TABELA inventario_teste_guard")));
});

const AMOSTRA_NAO_COBRADA: Record<string, string[]> = {
  thirdPartyVehicleIdentity: ["plate"],
};

test("T-01 amostra: critérios ainda não cobrados são identificados com falta e fatia", () => {
  const registro = lerRegistro();
  for (const [modelo, campos] of Object.entries(AMOSTRA_NAO_COBRADA)) {
    const entrada = registro.cadastros[modelo];
    assert.deepEqual(entrada.naoCobrados, campos, `${modelo}: divergências medidas`);
    assert.ok(entrada.falta?.bloco?.trim(), `${modelo}: falta fatia`);
    assert.ok(entrada.falta?.nota?.trim(), `${modelo}: falta explicação`);
  }
});

test("T-01 F13: organização, leiloeiro e signatário têm critérios cobrados", () => {
  const { cadastros } = lerRegistro();
  const comprovados = {
    tenant: ["admin_name", "admin_email"],
    officialAuctioneer: ["branch_id", "registration_number"],
    officialSignatory: ["authority_unit_id"],
  };
  for (const [modelo, exige] of Object.entries(comprovados)) {
    assert.deepEqual(cadastros[modelo].exige, exige, modelo);
    assert.equal(cadastros[modelo].naoCobrados, undefined, modelo);
    assert.equal(cadastros[modelo].falta, undefined, modelo);
    assert.ok(cadastros[modelo].teste, modelo);
  }
});

test("T-01 F16: o pátio não tem mais critério por cobrar", () => {
  const { exige, naoCobrados } = lerRegistro().cadastros.yard;
  assert.deepEqual(naoCobrados, []);
  assert.deepEqual(exige, ["branch_id", "yard_group_id", "financial_account_id", "city_ibge_code", "zip_code", "timezone"]);
});

test("T-01 critério não cobrado sem falta reprova a guarda", () => {
  const registro = JSON.parse(JSON.stringify(lerRegistro()));
  registro.cadastros.thirdPartyVehicleIdentity.falta = null;
  const resultado = verificarCobertura({ ...censo, registro });
  assert.ok(resultado.violacoes.some((v: string) => v.includes("thirdPartyVehicleIdentity") && v.includes("não cobrados")), resultado.violacoes.join(" | "));
});


test("T-01 backfill sem placa: divergência de identidade é declarada para a F15", () => {
  const entrada = lerRegistro().cadastros.thirdPartyVehicleIdentity;
  assert.deepEqual(entrada.naoCobrados, ["plate"]);
  assert.equal(entrada.falta.bloco, "F15");
  assert.match(entrada.falta.nota, /backfill.*sem placa/i);
});

test("T-01 #1180: âncoras do congelamento e do motivo estão ligadas", () => {
  assert.equal(semCriterioCongelado, true);
  assert.equal(motivoInternoObrigatorio, true);
  assert.equal(motivoInternoEhValido(""), false);
  assert.equal(motivoInternoEhValido("acao"), false);
  assert.equal(motivoInternoEhValido("registro de auditoria gravado pelo sistema"), true);
});