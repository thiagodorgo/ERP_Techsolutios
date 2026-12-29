// B-LEILAO-ENVIO-E-RETORNO (L4, X4) — T-L4-MAIL: o transporte do lote só vira comprovante com recibo
// 2xx; recusa e resposta inconclusiva nunca retornam recibo (M-L4-MAIL: aceitar resposta inconclusiva como
// comprovante tem de morrer). A composição sanitiza cabeçalhos (injeção) e dot-stuffa o corpo.
import assert from "node:assert/strict";
import test from "node:test";

import { EmailDeliveryError } from "../src/infra/email/transactional-email.js";
import { buildLotMail } from "../src/modules/auction/auction-lot-mailer.js";
import {
  composeSmtpMessage,
  SmtpAuctionLotMailer,
  type AuctionLotSmtpConfig,
  type AuctionLotSmtpTransport,
  type SmtpOutgoingMail,
  type SmtpSendResult,
} from "../src/modules/auction/auction-lot-smtp-mailer.js";

const config: AuctionLotSmtpConfig = {
  host: "email-smtp.sa-east-1.amazonaws.com",
  port: 587,
  username: "AKIAEXAMPLE",
  password: "super-secret",
  timeoutMs: 5000,
};

class FakeTransport implements AuctionLotSmtpTransport {
  calls: SmtpOutgoingMail[] = [];
  constructor(private readonly outcome: "accept" | "refuse" | "inconclusive") {}

  async send(mail: SmtpOutgoingMail): Promise<SmtpSendResult> {
    this.calls.push(mail);
    if (this.outcome === "accept") return { messageId: "0100018test-00000000" };
    if (this.outcome === "refuse") throw new EmailDeliveryError("rejected");
    return { messageId: null };
  }
}

test("T-L4-MAIL · aceite do transporte devolve o recibo", async () => {
  const transport = new FakeTransport("accept");
  const mailer = new SmtpAuctionLotMailer(config, transport);
  const result = await mailer.send(buildLotMail({
    from: "no-reply@patiosul.com.br",
    to: "leiloeiro@example.com",
    cc: ["gestor@example.com"],
    subject: "Lote disponível",
    text: "Download: https://portal/links/abc",
  }));
  assert.equal(result.messageId, "0100018test-00000000");
  assert.equal(transport.calls.length, 1);
  assert.equal(transport.calls[0].envelopeFrom, "no-reply@patiosul.com.br");
  assert.deepEqual(transport.calls[0].recipients, ["leiloeiro@example.com", "gestor@example.com"]);
});

test("T-L4-MAIL · recusa do provedor atravessa como EmailDeliveryError", async () => {
  const mailer = new SmtpAuctionLotMailer(config, new FakeTransport("refuse"));
  await assert.rejects(
    () => mailer.send(buildLotMail({ from: "a@b.com", to: "c@d.com", cc: [], subject: "s", text: "t" })),
    (error: unknown) => error instanceof EmailDeliveryError && (error as EmailDeliveryError).failureClass === "rejected",
  );
});

test("T-L4-MAIL · resposta inconclusiva nunca vira comprovante", async () => {
  const mailer = new SmtpAuctionLotMailer(config, new FakeTransport("inconclusive"));
  await assert.rejects(
    () => mailer.send(buildLotMail({ from: "a@b.com", to: "c@d.com", cc: [], subject: "s", text: "t" })),
    EmailDeliveryError,
  );
});

test("T-L4-MAIL · composição expulsa CR/LF do cabeçalho e dot-stuffa o corpo", () => {
  const composed = composeSmtpMessage(buildLotMail({
    from: "no-reply@patiosul.com.br",
    to: "leiloeiro@example.com",
    cc: [],
    subject: "Lote com\r\nBcc: atacante@x.com",
    text: "linha1\n.linha2\r\nlinha3",
  }), new Date("2026-12-29T00:00:00.000Z"));
  assert.ok(!/^Bcc:/m.test(composed.data), "cabeçalho injetado não pode virar linha própria");
  assert.ok(composed.data.includes("Subject: Lote comBcc: atacante@x.com"), "CR/LF do assunto têm de sair");
  assert.ok(composed.data.includes("linha1\r\n..linha2\r\nlinha3"));
  assert.equal(composed.envelopeFrom, "no-reply@patiosul.com.br");
});

test("T-L4-MAIL · assuntos não-ASCII vão como encoded-word", () => {
  const composed = composeSmtpMessage(buildLotMail({
    from: "no-reply@patiosul.com.br",
    to: "l@example.com",
    cc: [],
    subject: "Lote disponível",
    text: "x",
  }));
  assert.ok(composed.data.includes("Subject: =?UTF-8?B?"));
});