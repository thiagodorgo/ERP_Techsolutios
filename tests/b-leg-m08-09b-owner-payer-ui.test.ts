// M08-09b — formulário do pagador no portal do proprietário: o que envia, o que recusa e como cada resposta é dita.
import assert from "node:assert/strict";
import test from "node:test";

import { submitPayer, type OwnerPayerInput } from "../portals/owner-portal/src/api.js";
import { parsePayerRequest } from "../src/modules/owner-portal/owner-portal.validators.js";
import { PAYER_FIELDS, payerFailureMessage, payerProblem } from "../portals/owner-portal/src/payer-view-model.js";

const valid: OwnerPayerInput = {
  payerName: "Pessoa de Exemplo", payerDocument: "529.982.247-25", phone: "(11) 90000-0000", postalCode: "01001-000",
  street: "Rua de Exemplo", number: "10", complement: "", neighborhood: "Centro", city: "São Paulo", state: "SP",
};

test("o que o formulário libera o servidor aceita", () => {
  assert.equal(payerProblem(valid), null);
  assert.doesNotThrow(() => parsePayerRequest(valid));
  assert.equal(PAYER_FIELDS.length, 10);
});

test("cada campo obrigatório vazio ou fora do formato aponta o próprio campo", () => {
  for (const field of PAYER_FIELDS.filter((item) => !item.optional)) {
    assert.equal(payerProblem({ ...valid, [field.name]: "  " })?.field, field.name);
  }
  for (const [name, value] of [["payerName", "Ab"], ["payerDocument", "123"], ["phone", "9999"], ["postalCode", "1234"], ["state", "ZZ"]] as const) {
    assert.equal(payerProblem({ ...valid, [name]: value })?.field, name, name);
  }
});

test("400, 401, 409, 429 e falha viram desfechos próprios", async (t) => {
  const original = globalThis.fetch;
  t.after(() => void (globalThis.fetch = original));
  for (const [status, kind] of [[400, "invalid"], [401, "session_invalid"], [409, "error"], [429, "rate_limited"], [500, "error"]] as const) {
    globalThis.fetch = (async () => new Response("{}", { status })) as typeof fetch;
    assert.equal((await submitPayer("sessao", valid)).kind, kind);
  }
  globalThis.fetch = (async () => new Response(JSON.stringify({ data: { received: true } }), { status: 200 })) as typeof fetch;
  assert.equal((await submitPayer("sessao", valid)).kind, "ok");
  let conflicts = 0;
  globalThis.fetch = (async () => new Response("{}", { status: 409 })) as typeof fetch;
  await submitPayer("sessao", valid, () => { conflicts += 1; });
  assert.equal(conflicts, 1);
  assert.doesNotMatch(payerFailureMessage("conflict", true), /outro pagador/);
  assert.match(payerFailureMessage("conflict", true), /atendimento do pátio/);
  assert.match(payerFailureMessage("error", false), /Sem conexão/);
});
