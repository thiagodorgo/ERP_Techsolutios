import assert from "node:assert/strict";
import { z } from "zod";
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
