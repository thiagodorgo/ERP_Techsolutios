import assert from "node:assert/strict";
import test from "node:test";

import * as nfseSituation from "../src/modules/fiscal/nfse-situation.js";

test("oculta CPF, CNPJ, CEP e e-mail em todas as ocorrências do motivo", () => {
  const text = "Rejeição: CPF 123.456.789-00 e 00000000001, CNPJ 12.345.678/0001-00 e 00000000000002, "
    + "CEP 12345-000 e 00000003, e-mails A.teste+nfse@example.invalid e b@example.invalid.";
  const expected = "Rejeição: CPF [redigido] e [redigido], CNPJ [redigido] e [redigido], "
    + "CEP [redigido] e [redigido], e-mails [redigido] e [redigido].";

  assert.equal(nfseSituation.redactPersonalData(text), expected);
  assert.equal(nfseSituation.publicRejectionReason(text), expected);
});

test("preserva motivo ausente como nulo", () => {
  assert.equal(nfseSituation.publicRejectionReason(null), null);
});

test("limita a 200 caracteres depois de redigir um documento que cruza o corte", () => {
  const prefix = "x".repeat(188);
  const reason = nfseSituation.publicRejectionReason(prefix + "123.456.789-00 fim");

  assert.equal(reason, prefix + "[redigido] f");
  assert.equal(reason?.length, 200);
});
