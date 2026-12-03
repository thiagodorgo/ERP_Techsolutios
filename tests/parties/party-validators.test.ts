import assert from "node:assert/strict";
import test from "node:test";
import { document, isValidCnpj, isValidCpf } from "../../src/modules/parties/party.validators.js";

test("CPF e CNPJ usam dígitos verificadores e recusam máscara/repetição",()=>{
  assert.equal(isValidCpf("52998224725"),true); assert.equal(isValidCpf("52998224724"),false); assert.equal(isValidCpf("00000000000"),false);
  assert.equal(isValidCnpj("11222333000181"),true); assert.equal(isValidCnpj("11222333000180"),false);
  assert.throws(()=>document("CPF","529.982.247-25"),/digits only/);
});
test("documento estrangeiro numérico nunca é validado como CPF",()=>{assert.deepEqual(document("FOREIGN","1234"),{type:"FOREIGN",key:"1234"});});
