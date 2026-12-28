import test from "node:test";
import assert from "node:assert/strict";
import { decodeChecktudoOwnerResponse } from "../../src/modules/parties/external-lookup/checktudo-owner-response.js";

const response = (owner: Record<string, unknown>) => ({ body: { error: null, data: { proprietarioAtual: owner } } });

test("proprietário sintético com CPF formatado e data vazia", () => {
  const raw = response({ nomeProprietario: " Pessoa Sintética ", docProprietario: "529.982.247-25", dataUltimaAtualizacao: "", municipioEmplacamento: "Cidade fictícia", ufJurisdicao: "PR" });
  const result = decodeChecktudoOwnerResponse(raw);
  assert.equal(result.status, "FOUND");
  if (result.status !== "FOUND") throw new Error("expected owner");
  assert.equal(result.owner.displayName, "Pessoa Sintética");
  assert.equal(result.owner.documentType, "CPF");
  assert.equal(result.owner.documentKey, "52998224725");
  assert.equal(result.owner.address, undefined);
  assert.equal(result.opaqueResult, raw);
});

test("proprietário sintético com CNPJ formatado", () => {
  const result = decodeChecktudoOwnerResponse(response({ nomeProprietario: "Empresa Sintética", docProprietario: "11.222.333/0001-81" }));
  assert.equal(result.status, "FOUND");
  if (result.status !== "FOUND") throw new Error("expected owner");
  assert.equal(result.owner.documentType, "CNPJ");
  assert.equal(result.owner.documentKey, "11222333000181");
});

test("resposta não vazia sem nome falha explicitamente", () => {
  assert.throws(() => decodeChecktudoOwnerResponse(response({ docProprietario: "529.982.247-25" })), /checktudo_owner_invalid_response/);
});

test("data vazia significa não encontrado; erro explícito nunca é não encontrado", () => {
  const raw = { body: { error: null, data: {} } };
  assert.deepEqual(decodeChecktudoOwnerResponse(raw), { status: "NOT_FOUND", opaqueResult: raw });
  assert.throws(() => decodeChecktudoOwnerResponse({ body: { error: { type: "QUERY_EXECUTION_ERROR" }, data: {} } }), /checktudo_owner_provider_error/);
  assert.throws(() => decodeChecktudoOwnerResponse({ body: { data: {} } }), /checktudo_owner_invalid_response/);
});
