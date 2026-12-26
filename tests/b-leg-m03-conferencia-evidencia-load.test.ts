import assert from "node:assert/strict";
import test from "node:test";
import { loadLegacySnapshot } from "../scripts/legacy-import/load.mjs";

test("evidencia: carregador copia recibo fisico e nunca aceita prova fornecida pelo chamador", async () => {
  let observed: any;
  const service = { run: async (_actor: unknown, input: unknown) => { observed = input; return input; } };
  const input = { m03ConferenceProjection: { sources: ["veiculos_itens", "contas", "conta_corrente", "documentos_fiscais"].map((source) => ({ source, rows: source === "veiculos_itens" ? [{}] : [], completeness: { source, packageSha256: "forjado" } })) } };
  await loadLegacySnapshot(service, {}, input, "tests/fixtures/conference-evidence/receipt.json");
  const sources = observed.m03ConferenceProjection.sources;
  assert.deepEqual(sources[0].completeness, { source: "veiculos_itens", packageSha256: "a".repeat(64), fileSha256: "b".repeat(64), declaredRows: 1 });
  assert.deepEqual(sources[1].completeness, { source: "contas", packageSha256: "a".repeat(64), fileSha256: "c".repeat(64), declaredRows: 0 });
  await loadLegacySnapshot(service, {}, input);
  assert.ok(observed.m03ConferenceProjection.sources.every((source: { completeness?: unknown }) => source.completeness === undefined));
});
