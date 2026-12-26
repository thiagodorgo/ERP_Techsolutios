import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { verificarCobertura } from "../scripts/creation-requirements.mjs";

const registro = JSON.parse(readFileSync(new URL("../config/requisitos-de-criacao.json", import.meta.url), "utf8"));
const criterios: Record<string, string[]> = {
  role: ["key", "name", "scope"],
  referenceDocument: ["title", "version", "archive_ref"],
  paymentConnection: ["provider", "scope", "methods"],
  financialCategoryGlobal: ["name"],
  trackerDevice: ["instance_key", "external_device_key"],
  organizationInternal: ["name"],
};

test("registros internos têm porta e critérios futuros explícitos", () => {
  for (const [model, fields] of Object.entries(criterios)) {
    const entry = registro.internos[model];
    assert.ok(entry, `${model} ausente`);
    assert.equal(entry.door, "internal", model);
    for (const field of fields) assert.ok(entry.exige.includes(field), `${model}.${field} ausente`);
  }
});

test("uma rota POST nova sem entrada é detectada pela guarda F1", () => {
  const rota = "POST /api/v1/porta-interna-inedita";
  const result = verificarCobertura({ rotas: [rota], modelos: [], tabelas: [], registro });
  assert.ok(result.faltando.includes(`ROTA ${rota}`));
});
