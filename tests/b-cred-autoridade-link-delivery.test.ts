import assert from "node:assert/strict";
import test from "node:test";
import {
  buildAuthorityAccessLinkMessage,
  createDefaultAuthorityAccessLinkDelivery,
} from "../src/modules/authority/authority-access-link.delivery.js";

test("CRED-LINK mensagem informa usuário, órgão, prazo e uso único sem senha", () => {
  const message = buildAuthorityAccessLinkMessage({
    agentName: "Agente Exemplo",
    authorityName: "Órgão Exemplo",
    username: "agente.exemplo",
    link: "https://portal.example/#criar-senha=link-ilustrativo",
    expiresAt: new Date("2026-12-27T12:00:00.000Z"),
  });
  assert.equal(message.subject, "Portal da autoridade: crie sua senha");
  assert.match(message.text, /Agente Exemplo/);
  assert.match(message.text, /Órgão Exemplo/);
  assert.match(message.text, /agente\.exemplo/);
  assert.match(message.text, /https:\/\/portal\.example\/#criar-senha=link-ilustrativo/);
  assert.match(message.text, /24 horas/);
  assert.match(message.text, /uma vez só/);
  assert.doesNotMatch(message.text, /^senha\s*[:=]/im);
  assert.equal(message.text, [
    "Olá, Agente Exemplo.",
    "Órgão: Órgão Exemplo",
    "Usuário: agente.exemplo",
    "Crie sua senha neste link: https://portal.example/#criar-senha=link-ilustrativo",
    "O link vale por 24 horas e uma vez só.",
    "Validade (UTC): 2026-12-27T12:00:00.000Z",
  ].join("\n"));
});

test("CRED-LINK porta padrão fica desligada e não simula envio", async () => {
  const delivery = createDefaultAuthorityAccessLinkDelivery();
  assert.equal(delivery.isAvailable(), false);
  await assert.rejects(delivery.send({ to: "teste@example.org", subject: "teste", text: "teste" }));
});
