import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import * as registry from "../src/modules/creation-requirements/creation-requirements.js";

const asset = "config/requisitos-de-criacao.json";

test("runtime copia os requisitos para o diretório lido pelo servidor", () => {
  const runtime = readFileSync("Dockerfile", "utf8").split(/ AS runtime\r?\n/)[1];
  assert.ok(runtime.replaceAll("\r", "").split("\n").includes("COPY --chown=node:node " + asset + " ./" + asset));
  assert.equal(registry.readCreationRequirements().schemaVersion, 1);
});

test("boot valida o registro antes de acessar o banco", () => {
  const server = readFileSync("src/server.ts", "utf8");
  assert.match(server, /async function main\(\): Promise<void> \{\s*readCreationRequirements\(\);/);
  const valid = registry.readCreationRequirements();
  for (const value of ["{", "{}", JSON.stringify({ ...valid, cadastros: { X: { exige: [42] } } })]) {
    assert.throws(() => registry.parseCreationRequirements(value), /requisitos-de-criacao.json/);
  }
});

test("registro mantém as validações e a normalização dos campos", () => {
  const row = {
    classe: "CADASTRO", exige: [" nome "], conferidoEm: null, tela: null, teste: null, rotas: [],
  };
  const input = { schemaVersion: 1, rotulos: { nome: " Nome " }, cadastros: { X: row }, internos: {}, semCriterio: [] };
  const parse = (value: unknown) => registry.parseCreationRequirements(JSON.stringify(value));
  assert.deepEqual(parse(input).cadastros.X, { ...row, exige: ["nome"], falta: null });
  assert.equal(parse(input).rotulos.nome, "Nome");

  for (const value of [
    { ...input, schemaVersion: 2 },
    { ...input, rotulos: { nome: " " } },
    { ...input, cadastros: {} },
    { ...input, internos: [] },
    { ...input, semCriterio: [null] },
  ]) {
    assert.throws(() => parse(value), /config\/requisitos-de-criacao\.json inválido:/);
  }

  for (const fields of [
    { classe: "DESCONHECIDA" }, { exige: [" "] }, { conferidoEm: { arquivo: "x" } },
    { tela: undefined }, { teste: 1 }, { rotas: [42] }, { falta: { bloco: "B" } },
    { naoCobrados: null }, { motivo: false },
  ]) {
    assert.throws(() => parse({ ...input, cadastros: { X: { ...row, ...fields } } }), /config\/requisitos-de-criacao\.json inválido:/);
  }
  assert.throws(() => parse({ ...input, rotulos: {} }), /X: campo sem rótulo nome/);
});
