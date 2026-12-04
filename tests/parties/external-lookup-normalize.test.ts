import assert from "node:assert/strict";
import test from "node:test";
import { buildOwnerSnapshot, normalizeExternalOwner } from "../../src/modules/parties/external-lookup/external-lookup.normalize.js";

test("normaliza proprietário externo e produz snapshot legível pelo dossiê", () => {
  const owner = normalizeExternalOwner({ displayName:"  Pessoa Sintética  ",documentType:"CPF",documentKey:"529.982.247-25",address:{street:" Rua A ",city:" Cidade ",state:"sp",postalCode:"01.001-000"},phone:" 00000000000 " });
  assert.ok(owner); assert.equal(owner.documentKey,"52998224725"); assert.equal(owner.address?.state,"SP"); assert.equal(owner.address?.postalCode,"01001000");
  const snapshot=buildOwnerSnapshot(owner,new Date("2026-12-04T12:00:00Z"));
  assert.deepEqual(snapshot.documents,[]); assert.equal(snapshot.contacts.length,2); assert.equal(snapshot.recordedAt,"2026-12-04T12:00:00.000Z");
});

test("descarta nome vazio, rebaixa documento inválido e omite endereço inválido", () => {
  assert.equal(normalizeExternalOwner({displayName:" ",documentType:"NONE"}),undefined);
  const owner=normalizeExternalOwner({displayName:"Pessoa",documentType:"CPF",documentKey:"11122233344",address:{street:"Rua",city:"Cidade",state:"XYZ"}})!;
  assert.equal(owner.documentType,"NONE"); assert.equal(owner.documentKey,undefined); assert.equal(owner.address,undefined);
});
