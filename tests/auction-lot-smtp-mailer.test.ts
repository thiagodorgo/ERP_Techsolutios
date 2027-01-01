// B-LEILAO-ENVIO-E-RETORNO (L4, X4) — T-L4-MAIL: o transporte do lote só vira comprovante com recibo
// 2xx; recusa e resposta inconclusiva nunca retornam recibo (M-L4-MAIL: aceitar resposta inconclusiva como
// comprovante tem de morrer). A composição sanitiza cabeçalhos (injeção) e dot-stuffa o corpo.
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { syncBuiltinESMExports } from "node:module";
import net, { type Socket } from "node:net";
import tls from "node:tls";
import test, { type TestContext } from "node:test";

import { EmailDeliveryError } from "../src/infra/email/transactional-email.js";
import { buildLotMail } from "../src/modules/auction/auction-lot-mailer.js";
import {
  composeSmtpMessage,
  SmtpAuctionLotMailer,
  TlsAuctionLotSmtpTransport,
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

const connectionConfig = { host: "smtp.example.invalid", port: 587, username: "test", password: "test", timeoutMs: 1000 };
const connectionMail = { envelopeFrom: "from@example.invalid", recipients: ["to@example.invalid"], data: "test" };

class TestSocket extends EventEmitter {
  destroyed = false;
  writes: string[] = [];
  setEncoding() { return this; }
  write(value: string) { this.writes.push(value); return true; }
  destroy(error?: Error) {
    if (this.destroyed) return this;
    this.destroyed = true;
    if (error) this.emit("error", error);
    this.emit("close");
    return this;
  }
}

function setup(t: TestContext) {
  const plain = new TestSocket();
  const secure = new TestSocket();
  const connect = t.mock.method(net, "createConnection", (_options: net.NetConnectOpts) => plain as unknown as Socket);
  const connectTls = t.mock.method(tls, "connect", (_options: tls.ConnectionOptions) => secure as unknown as tls.TLSSocket);
  syncBuiltinESMExports();
  t.after(() => { t.mock.restoreAll(); syncBuiltinESMExports(); });
  return { plain, secure, connect, connectTls };
}

const isTimeout = (error: unknown) => error instanceof EmailDeliveryError && error.failureClass === "timeout";

test("L4 SMTP: cancelamento durante conexão encerra socket", async (t) => {
  const { plain } = setup(t);
  const controller = new AbortController();
  const sending = new TlsAuctionLotSmtpTransport(connectionConfig).send(connectionMail, controller.signal);
  const rejected = assert.rejects(sending, isTimeout);
  controller.abort();
  await rejected;
  assert.equal(plain.destroyed, true);
});

test("L4 SMTP: cancelamento durante resposta encerra socket e tentativa", async (t) => {
  const { plain } = setup(t);
  const controller = new AbortController();
  const sending = new TlsAuctionLotSmtpTransport(connectionConfig).send(connectionMail, controller.signal);
  const rejected = assert.rejects(sending, isTimeout);
  plain.emit("connect");
  await Promise.resolve();
  controller.abort();
  // O fechamento torna o teste da implementação antiga determinístico, sem esperar um relógio.
  const destroyedOnAbort = plain.destroyed;
  plain.destroy();
  await rejected;
  assert.equal(destroyedOnAbort, true);
});

test("L4 SMTP: sinal já cancelado não abre conexão", async (t) => {
  const { connect, connectTls } = setup(t);
  connect.mock.mockImplementation(() => { throw new Error("unexpected_connection"); });
  connectTls.mock.mockImplementation(() => { throw new Error("unexpected_connection"); });
  const controller = new AbortController();
  controller.abort();
  await assert.rejects(new TlsAuctionLotSmtpTransport(connectionConfig).send(connectionMail, controller.signal), isTimeout);
  assert.equal(connect.mock.callCount(), 0);
  assert.equal(connectTls.mock.callCount(), 0);
});

test("L4 SMTP: porta 465 abre TLS antes do diálogo", async (t) => {
  const { plain, secure, connect, connectTls } = setup(t);
  const controller = new AbortController();
  const sending = new TlsAuctionLotSmtpTransport({ ...connectionConfig, port: 465 }).send(connectionMail, controller.signal);
  const rejected = assert.rejects(sending, isTimeout);
  controller.abort();
  plain.destroy();
  secure.destroy();
  await rejected;
  assert.equal(connect.mock.callCount(), 0);
  assert.equal(connectTls.mock.callCount(), 1);
  const options = connectTls.mock.calls[0].arguments[0] as tls.ConnectionOptions;
  assert.equal(options.servername, connectionConfig.host);
  assert.equal(options.rejectUnauthorized, true);
});

function smtpDialog(t: TestContext, finalReply = "250 receipt-1") {
  const { plain, secure, connect, connectTls } = setup(t);
  connect.mock.mockImplementation(() => {
    setImmediate(() => {
      plain.emit("connect");
      setImmediate(() => plain.emit("data", "220 Ready\r\n"));
    });
    return plain as unknown as Socket;
  });
  connectTls.mock.mockImplementation(() => {
    setImmediate(() => secure.emit("secureConnect"));
    return secure as unknown as tls.TLSSocket;
  });
  plain.on("command", (command: string) => {
    const response = command.startsWith("STARTTLS") ? "220 Upgrade\r\n" : "250 OK\r\n";
    setImmediate(() => plain.emit("data", response));
  });
  const responses = ["250 OK", "334 Username", "334 Password", "235 Authenticated", "250 Sender", "250 Recipient", "354 Data", finalReply];
  secure.on("command", () => {
    const response = responses.shift();
    if (response) setImmediate(() => secure.emit("data", `${response}\r\n`));
  });
  t.mock.method(plain, "write", (value: string) => { plain.writes.push(value); plain.emit("command", value); return true; });
  t.mock.method(secure, "write", (value: string) => { secure.writes.push(value); secure.emit("command", value); return true; });
  return { plain, secure, responses };
}

test("L4 SMTP: STARTTLS conclui diálogo e conserva recibo", async (t) => {
  const { plain, secure, responses } = smtpDialog(t);
  const controller = new AbortController();
  assert.deepEqual(await new TlsAuctionLotSmtpTransport(connectionConfig).send(connectionMail, controller.signal), { messageId: "receipt-1" });
  assert.deepEqual(plain.writes, ["EHLO auction-lot\r\n", "STARTTLS\r\n"]);
  assert.ok(secure.writes.includes("AUTH LOGIN\r\n"));
  assert.equal(secure.destroyed, true);
  assert.equal(responses.length, 0);
});

for (const [reply, failureClass] of [["450 Temporary", "throttled"], ["550 Refused", "rejected"]] as const) {
  test(`L4 SMTP: resposta final ${reply.slice(0, 3)} não confirma envio`, async (t) => {
    const { secure } = smtpDialog(t, reply);
    await assert.rejects(new TlsAuctionLotSmtpTransport(connectionConfig).send(connectionMail, new AbortController().signal),
      (error: unknown) => error instanceof EmailDeliveryError && error.failureClass === failureClass);
    assert.equal(secure.destroyed, true);
  });
}

const boundedResponses = [
  ["linha longa", `220 ${"x".repeat(600)}\r\n`],
  ["resposta acumulada", `220-${"x".repeat(400)}\r\n`.repeat(200)],
] as const;
for (const [name, reply] of boundedResponses) {
  test(`L4 SMTP: ${name} encerra a conexão com erro de protocolo`, async (t) => {
    const { plain } = setup(t);
    const sending = new TlsAuctionLotSmtpTransport(connectionConfig).send(connectionMail, new AbortController().signal);
    const rejected = assert.rejects(sending,
      (error: unknown) => error instanceof EmailDeliveryError && error.failureClass === "unknown");
    plain.emit("connect");
    await Promise.resolve();
    plain.emit("data", reply);
    const destroyedByLimit = plain.destroyed;
    plain.destroy();
    await rejected;
    assert.equal(destroyedByLimit, true);
    assert.deepEqual(plain.writes, []);
  });
}
