import assert from "node:assert/strict";
import test from "node:test";

import { buildOwnerSnapshot, normalizeExternalOwner } from "../../src/modules/parties/external-lookup/external-lookup.normalize.js";
import type { ExternalOwner } from "../../src/modules/parties/external-lookup/external-lookup.types.js";

// -----------------------------------------------------------------------------------------------
// B-LEG-M08-10C · T-N1 — a tabela do §3.1 do plano, linha a linha (entrada sintética → saída), e a forma do
// retrato do §3.2 (PartyRoleSnapshot, que o dossiê do #708 lê). Dados SÓ sintéticos: CPF/CNPJ gerados por
// função com dígito verificador; e-mail em example.invalid; nenhum nome, endereço ou documento real.
// Mutações que este arquivo prende: M15 (documento como veio) e M16 (CEP e UF como vieram).
// -----------------------------------------------------------------------------------------------

/** CPF sintético: 9 dígitos de base + os 2 dígitos verificadores calculados. */
function syntheticCpf(base9: string): string {
  const digits = base9.split("").map(Number);
  for (const length of [9, 10]) {
    const sum = digits.slice(0, length).reduce((total, digit, index) => total + digit * (length + 1 - index), 0);
    const rest = (sum * 10) % 11;
    digits.push(rest === 10 ? 0 : rest);
  }
  return digits.join("");
}

/** CNPJ sintético: 12 dígitos de base + os 2 dígitos verificadores calculados. */
function syntheticCnpj(base12: string): string {
  const digits = base12.split("").map(Number);
  for (const weights of [[5, 4, 3, 2, 9, 8, 7, 6, 5, 4, 3, 2], [6, 5, 4, 3, 2, 9, 8, 7, 6, 5, 4, 3, 2]]) {
    const sum = weights.reduce((total, weight, index) => total + digits[index]! * weight, 0);
    const rest = sum % 11;
    digits.push(rest < 2 ? 0 : 11 - rest);
  }
  return digits.join("");
}

const CPF = syntheticCpf("900000001");
const CPF_PONTUADO = `${CPF.slice(0, 3)}.${CPF.slice(3, 6)}.${CPF.slice(6, 9)}-${CPF.slice(9)}`;
const CPF_DV_ERRADO = `${CPF.slice(0, 10)}${(Number(CPF[10]) + 1) % 10}`;
const CNPJ = syntheticCnpj("900000000001");
const CNPJ_PONTUADO = `${CNPJ.slice(0, 2)}.${CNPJ.slice(2, 5)}.${CNPJ.slice(5, 8)}/${CNPJ.slice(8, 12)}-${CNPJ.slice(12)}`;

const base: ExternalOwner = { displayName: "Pessoa Sintética", documentType: "NONE" };

test("T-N1 · nome: trim; nome vazio devolve undefined (resultado não aplicado)", () => {
  assert.equal(normalizeExternalOwner({ ...base, displayName: "  Pessoa Sintética  " })?.displayName, "Pessoa Sintética");
  assert.equal(normalizeExternalOwner({ ...base, displayName: "" }), undefined);
  assert.equal(normalizeExternalOwner({ ...base, displayName: "   " }), undefined);
});

test("T-N1 · CPF e CNPJ: só dígitos; dígito verificador inválido vira NONE sem chave", () => {
  const cpf = normalizeExternalOwner({ ...base, documentType: "CPF", documentKey: CPF_PONTUADO })!;
  assert.deepEqual([cpf.documentType, cpf.documentKey], ["CPF", CPF], "CPF pontuado entra só com dígitos");
  const cnpj = normalizeExternalOwner({ ...base, documentType: "CNPJ", documentKey: CNPJ_PONTUADO })!;
  assert.deepEqual([cnpj.documentType, cnpj.documentKey], ["CNPJ", CNPJ], "CNPJ pontuado entra só com dígitos");
  const invalido = normalizeExternalOwner({ ...base, documentType: "CPF", documentKey: CPF_DV_ERRADO })!;
  assert.deepEqual([invalido.documentType, invalido.documentKey], ["NONE", undefined], "documento inválido não é identidade");
  const cnpjInvalido = normalizeExternalOwner({ ...base, documentType: "CNPJ", documentKey: "11111111111111" })!;
  assert.deepEqual([cnpjInvalido.documentType, cnpjInvalido.documentKey], ["NONE", undefined]);
  const semChave = normalizeExternalOwner({ ...base, documentType: "CPF", documentKey: "  " })!;
  assert.deepEqual([semChave.documentType, semChave.documentKey], ["NONE", undefined]);
});

test("T-N1 · FOREIGN: trim + maiúsculas no país; sem país vira NONE; país só com documento estrangeiro", () => {
  const estrangeiro = normalizeExternalOwner({ ...base, documentType: "FOREIGN", documentKey: " AB123 ", documentCountry: " py " })!;
  assert.deepEqual([estrangeiro.documentType, estrangeiro.documentKey, estrangeiro.documentCountry], ["FOREIGN", "AB123", "PY"]);
  const semPais = normalizeExternalOwner({ ...base, documentType: "FOREIGN", documentKey: "AB123" })!;
  assert.deepEqual([semPais.documentType, semPais.documentKey, semPais.documentCountry], ["NONE", undefined, undefined]);
  const paisSobrando = normalizeExternalOwner({ ...base, documentType: "CPF", documentKey: CPF, documentCountry: "BR" })!;
  assert.equal(paisSobrando.documentCountry, undefined, "país só acompanha documento estrangeiro");
});

test("T-N1 · endereço: CEP só dígitos com 8; UF ^[A-Z]{2}$ depois de maiúsculas; rua/cidade/UF inválidas tiram o endereço", () => {
  const ok = normalizeExternalOwner({ ...base, address: { street: " Via Sintética ", city: " Cidade Sintética ", state: "sp", postalCode: "01001-000" } })!;
  assert.deepEqual([ok.address?.street, ok.address?.city, ok.address?.state, ok.address?.postalCode], ["Via Sintética", "Cidade Sintética", "SP", "01001000"]);
  const cepRuim = normalizeExternalOwner({ ...base, address: { street: "Via", city: "Cidade", state: "SP", postalCode: "0100-100" } })!;
  assert.ok(cepRuim.address, "CEP inválido tira só o CEP");
  assert.equal(cepRuim.address.postalCode, undefined);
  assert.equal(normalizeExternalOwner({ ...base, address: { street: "Via", city: "Cidade", state: "S P" } })!.address, undefined, "UF inválida");
  assert.equal(normalizeExternalOwner({ ...base, address: { street: "Via", city: "Cidade", state: "SPX" } })!.address, undefined, "UF com 3 letras");
  assert.equal(normalizeExternalOwner({ ...base, address: { street: " ", city: "Cidade", state: "SP" } })!.address, undefined, "rua vazia");
  assert.equal(normalizeExternalOwner({ ...base, address: { street: "Via", city: "", state: "SP" } })!.address, undefined, "cidade vazia");
});

test("T-N1 · telefone e e-mail: trim; vazio some", () => {
  const owner = normalizeExternalOwner({ ...base, phone: " 00000000000 ", email: " pessoa@example.invalid " })!;
  assert.deepEqual([owner.phone, owner.email], ["00000000000", "pessoa@example.invalid"]);
  const vazio = normalizeExternalOwner({ ...base, phone: "   ", email: "" })!;
  assert.deepEqual([vazio.phone, vazio.email], [undefined, undefined]);
});

test("§3.2 · retrato na forma do #708: documents [], contatos com source external_lookup, recordedAt ISO", () => {
  const owner = normalizeExternalOwner({ ...base, documentType: "CPF", documentKey: CPF_PONTUADO, address: { street: "Via Sintética", city: "Cidade Sintética", state: "sp", postalCode: "01001-000" }, phone: "00000000000", email: "pessoa@example.invalid" })!;
  const snapshot = buildOwnerSnapshot(owner, new Date("2026-12-04T12:00:00Z"));
  assert.deepEqual(snapshot.documents, []);
  assert.equal(snapshot.recordedAt, "2026-12-04T12:00:00.000Z");
  assert.equal(snapshot.documentKey, CPF);
  assert.deepEqual(snapshot.contacts.map((contact) => [contact.kind, contact.source]), [["ADDRESS", "external_lookup"], ["PHONE", "external_lookup"], ["EMAIL", "external_lookup"]]);
  assert.equal(snapshot.contacts[0]?.postalCode, "01001000");
  assert.equal(snapshot.contacts[0]?.state, "SP");
});
