import assert from "node:assert/strict";
import test from "node:test";
import { aplicarIsencoes, avaliarTela } from "../scripts/padrao-telas-census.mjs";
const states = ["sem-acesso", "desatualizado", "vazio", "erro", "carregando", "header-ausente"];
test("catraca: dispensas nominais preservam os demais critérios", () => {
  assert.deepEqual(aplicarIsencoes("/work-orders/new", states), ["sem-acesso", "erro", "carregando", "header-ausente"]);
  assert.deepEqual(aplicarIsencoes("/patios/processos/qr/:code", states), ["sem-acesso", "erro", "carregando", "header-ausente"]);
  assert.deepEqual(aplicarIsencoes("/legacy-import/batches/:batchId/reconciliation", states), states.filter((code) => code !== "desatualizado"));
  assert.deepEqual(aplicarIsencoes("/nova-tela-nao-aprovada", states), states);
});
const localStyle = 'const frame = { padding: 12 }; export function Paper() { return <div style={frame}>Documento</div>; }';
test("catraca: estilo da impressão nomeada não vira dívida da tela", () => {
  assert.equal(avaliarTela([localStyle], "frontend/src/modules/fleet/fines/components/PrintFineModal.tsx").includes("estilo-local"), false);
  assert.equal(avaliarTela([localStyle], "frontend/src/modules/patios/processes/components/documents/ExitDocumentPrint.tsx").includes("estilo-local"), false);
});
test("catraca: arquivo novo e formulário de documentos continuam cobrados", () => {
  for (const file of ["frontend/src/modules/fleet/fines/components/PrintNovo.tsx", "frontend/src/modules/patios/release/components/DocumentoDaLiberacao.tsx", "frontend/src/pages/NovaTela.tsx"]) {
    assert.equal(avaliarTela([localStyle], file).includes("estilo-local"), true, file);
  }
  assert.ok(avaliarTela(['export function Nova() { return <div>Nova tela</div>; }']).includes("header-ausente"));
});
