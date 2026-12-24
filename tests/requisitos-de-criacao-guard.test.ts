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