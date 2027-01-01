import assert from "node:assert/strict";
import test from "node:test";
import {
  buildAuthorityAccessLinkMessage,
  createAuthorityAccessLinkDelivery,
} from "../src/modules/authority/authority-access-link.delivery.js";
import { createTransactionalEmailSender } from "../src/infra/email/create-email-sender.js";
import { EmailDeliveryError, type TransactionalEmail } from "../src/infra/email/transactional-email.js";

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

const EMAIL = { region: "sa-east-1", fromAddress: "nao-responda@example.org", fromName: "", configurationSetName: "", timeoutMs: 1000 };
const MESSAGE = { to: "teste@example.org", subject: "teste", text: "linha <1>\nhttps://portal.example/#criar-senha=x" };

test("CRED-LINK sem provedor fica indisponível; com ses fica disponível", async () => {
  const off = createAuthorityAccessLinkDelivery(createTransactionalEmailSender({ ...EMAIL, provider: "disabled" }));
  assert.equal(off.isAvailable(), false);
  await assert.rejects(off.send(MESSAGE));
  const on = createAuthorityAccessLinkDelivery(createTransactionalEmailSender({ ...EMAIL, provider: "ses" }));
  assert.equal(on.isAvailable(), true);
});

test("CRED-LINK envia pela porta de e-mail e a falha não leva o link ao log nem ao erro", async () => {
  const sent: TransactionalEmail[] = [];
  const ok = createAuthorityAccessLinkDelivery({ enabled: true, send: async (mail) => { sent.push(mail); } });
  await ok.send(MESSAGE);
  assert.equal(sent[0]!.to, MESSAGE.to);
  assert.equal(sent[0]!.text, MESSAGE.text);
  assert.match(sent[0]!.html, /linha &lt;1&gt;/);

  const logs: unknown[] = [];
  const bad = createAuthorityAccessLinkDelivery(
    { enabled: true, send: async (mail) => { throw new Error(mail.text); } },
    { warn: (object, message) => logs.push([object, message]) },
  );
  await assert.rejects(bad.send(MESSAGE), (error) => error instanceof EmailDeliveryError && !error.message.includes("criar-senha"));
  assert.doesNotMatch(JSON.stringify(logs), /criar-senha|teste@example/);
});

test("CRED-LINK limita o reenvio por pessoa e libera depois de uma hora", () => {
  let now = 0;
  const delivery = createAuthorityAccessLinkDelivery({ enabled: true, send: async () => {} }, undefined, () => now);
  const who = { tenantId: "t", credentialId: "c" };
  assert.deepEqual([1, 2, 3, 4].map(() => delivery.admit(who)), [true, true, true, false]);
  assert.equal(delivery.admit({ tenantId: "t", credentialId: "outra" }), true);
  now = 3_600_000;
  assert.equal(delivery.admit(who), true);
});
