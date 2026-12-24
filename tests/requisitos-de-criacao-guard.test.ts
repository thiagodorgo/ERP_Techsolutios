// B-CADASTROS-COMPLETOS F1 (R0) — T-01: a guarda do registro ÚNICO de critérios.
//
// Enumera TODAS as portas de criação (rotas POST montadas em `src/app.ts`, modelos com `create` pelo Prisma
// em `src/**` e tabelas com `INSERT INTO` direto) e cruza com `config/requisitos-de-criacao.json`. Vermelho quando:
//   - nasce porta de criação sem linha no registro E sem estar em `semCriterio` (a lista `semCriterio` SÓ ENCOLHE —
//     âncora `semCriterioSomenteEncolhe` no gerador);
//   - `conferidoEm` aponta arquivo que não existe.
import assert from "node:assert/strict";
import test, { before } from "node:test";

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

test("T-01 #1180: âncoras do congelamento e do motivo estão ligadas", () => {
  assert.equal(semCriterioCongelado, true);
  assert.equal(motivoInternoObrigatorio, true);
  assert.equal(motivoInternoEhValido(""), false);
  assert.equal(motivoInternoEhValido("acao"), false);
  assert.equal(motivoInternoEhValido("registro de auditoria gravado pelo sistema"), true);
});