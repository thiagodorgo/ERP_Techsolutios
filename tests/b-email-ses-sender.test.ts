// B-EMAIL-SES — o adaptador do SES com cliente DUBLÊ (nenhuma chamada real à AWS; nenhuma credencial no ambiente).
//   T-04 · CA-04 — o `SendEmailCommand`: remetente, um destinatário, `Content.Simple` UTF-8, `ConfigurationSetName` só
//                  quando configurado, `abortSignal` presente; a fábrica com `disabled` devolve `enabled === false`.
//   T-07 · CA-07 (metade do adaptador) — cada `error.name` da tabela vira a classe certa; nome desconhecido → `unknown`;
//                  o prazo do `AbortSignal` → `timeout`; o erro lançado tem mensagem fixa, sem o texto do SES.
// Vermelho-controle: M-04 (`BccAddresses`) e M-07a (sem a linha `TooManyRequestsException`).
import assert from "node:assert/strict";
import test from "node:test";

import type { SendEmailCommand } from "@aws-sdk/client-sesv2";

import { createTransactionalEmailSender } from "../src/infra/email/create-email-sender.js";
import { classifySesError, formatFromAddress, SesEmailSender, type SesClientLike } from "../src/infra/email/ses-email-sender.js";
import { DisabledEmailSender, EmailDeliveryError } from "../src/infra/email/transactional-email.js";

const MESSAGE = {
  to: "destino@exemplo.com.br",
  subject: "Assunto",
  text: "Texto com acento: ação",
  html: "<p>Texto</p>",
};

class SpyClient implements SesClientLike {
  readonly commands: SendEmailCommand[] = [];
  readonly signals: Array<AbortSignal | undefined> = [];
  constructor(private readonly behavior: (signal?: AbortSignal) => Promise<{ MessageId?: string }> = async () => ({ MessageId: "m-1" })) {}
  send(command: SendEmailCommand, options?: { abortSignal?: AbortSignal }) {
    this.commands.push(command);
    this.signals.push(options?.abortSignal);
    return this.behavior(options?.abortSignal);
  }
}

test("T-04 · CA-04: um SendEmailCommand com remetente, um destinatário e Content.Simple UTF-8", async () => {
  const client = new SpyClient();
  const sender = new SesEmailSender({ region: "sa-east-1", fromAddress: "nao-responda@exemplo.com.br", timeoutMs: 5000 }, client);
  assert.equal(sender.enabled, true);
  await sender.send(MESSAGE);
  assert.equal(client.commands.length, 1);
  const input = client.commands[0]!.input;
  assert.equal(input.FromEmailAddress, "nao-responda@exemplo.com.br");
  assert.deepEqual(input.Destination, { ToAddresses: ["destino@exemplo.com.br"] });
  assert.deepEqual(input.Content, {
    Simple: {
      Subject: { Data: "Assunto", Charset: "UTF-8" },
      Body: { Text: { Data: "Texto com acento: ação", Charset: "UTF-8" }, Html: { Data: "<p>Texto</p>", Charset: "UTF-8" } },
    },
  });
  assert.equal("ConfigurationSetName" in input, false);
  assert.equal("ReplyToAddresses" in input, false);
  assert.ok(client.signals[0] instanceof AbortSignal);
});

test("T-04 · CA-04: nome de exibição e ConfigurationSetName só quando configurados", async () => {
  const client = new SpyClient();
  const sender = new SesEmailSender(
    { region: "sa-east-1", fromAddress: "nao-responda@exemplo.com.br", fromName: "Sistema ERP", configurationSetName: "erp-envio", timeoutMs: 5000 },
    client,
  );
  await sender.send(MESSAGE);
  const input = client.commands[0]!.input;
  assert.equal(input.FromEmailAddress, "\"Sistema ERP\" <nao-responda@exemplo.com.br>");
  assert.equal(input.ConfigurationSetName, "erp-envio");
  // Nome com acento vai em MIME encoded-word (RFC 2047), que o SES v2 exige no FromEmailAddress.
  assert.equal(
    formatFromAddress("nao-responda@exemplo.com.br", "Gestão"),
    `=?UTF-8?B?${Buffer.from("Gestão", "utf8").toString("base64")}?= <nao-responda@exemplo.com.br>`,
  );
});

test("T-04 · CA-04: a fábrica com disabled não envia; o cliente real nasce com região e maxAttempts 2", async () => {
  const disabled = createTransactionalEmailSender({ provider: "disabled", region: "sa-east-1", fromAddress: "", fromName: "", configurationSetName: "", timeoutMs: 5000 });
  assert.equal(disabled.enabled, false);
  assert.ok(disabled instanceof DisabledEmailSender);
  await assert.rejects(() => disabled.send(MESSAGE), (error: unknown) => error instanceof EmailDeliveryError && error.failureClass === "config");

  const ses = createTransactionalEmailSender({ provider: "ses", region: "sa-east-1", fromAddress: "nao-responda@exemplo.com.br", fromName: "", configurationSetName: "", timeoutMs: 5000 });
  assert.equal(ses.enabled, true);
  const client = (ses as unknown as { client: { config: { region: () => Promise<string>; maxAttempts: () => Promise<number> } } }).client;
  assert.equal(await client.config.region(), "sa-east-1");
  assert.equal(await client.config.maxAttempts(), 2);
});

const TABLE: Array<[string, string]> = [
  ["TooManyRequestsException", "throttled"],
  ["LimitExceededException", "throttled"],
  ["MessageRejected", "rejected"],
  ["MailFromDomainNotVerifiedException", "rejected"],
  ["BadRequestException", "rejected"],
  ["NotFoundException", "rejected"],
  ["SendingPausedException", "account_blocked"],
  ["AccountSuspendedException", "account_blocked"],
  ["TimeoutError", "timeout"],
  ["AbortError", "timeout"],
  ["RequestTimeout", "timeout"],
  ["CredentialsProviderError", "config"],
  ["ExcecaoInventada", "unknown"],
];

for (const [name, expected] of TABLE) {
  test(`T-07 · CA-07: ${name} → ${expected}, com mensagem fixa e sem o texto do SES`, async () => {
    assert.equal(classifySesError(Object.assign(new Error("x"), { name })), expected);
    const client = new SpyClient(async () => {
      throw Object.assign(new Error("SEGREDO-SES-NAO-VAZA destino@exemplo.com.br"), { name });
    });
    const sender = new SesEmailSender({ region: "sa-east-1", fromAddress: "nao-responda@exemplo.com.br", timeoutMs: 5000 }, client);
    await assert.rejects(() => sender.send(MESSAGE), (error: unknown) => {
      assert.ok(error instanceof EmailDeliveryError);
      assert.equal(error.failureClass, expected);
      assert.equal(error.message, "email_delivery_failed");
      assert.equal(String(error.stack).includes("SEGREDO-SES-NAO-VAZA"), false);
      return true;
    });
  });
}

test("T-07 · CA-07: código ETIMEDOUT/ECONNRESET → timeout; valor que não é objeto → unknown", () => {
  assert.equal(classifySesError(Object.assign(new Error("x"), { code: "ETIMEDOUT" })), "timeout");
  assert.equal(classifySesError(Object.assign(new Error("x"), { code: "ECONNRESET" })), "timeout");
  assert.equal(classifySesError("texto"), "unknown");
  assert.equal(classifySesError(null), "unknown");
});

test("T-07 · CA-07: dublê que nunca responde + prazo de 50 ms → timeout", async () => {
  const client = new SpyClient((signal) => new Promise((_resolve, reject) => {
    signal?.addEventListener("abort", () => reject(signal.reason));
  }));
  const sender = new SesEmailSender({ region: "sa-east-1", fromAddress: "nao-responda@exemplo.com.br", timeoutMs: 50 }, client);
  // O timer do `AbortSignal.timeout` não segura o laço de eventos (é `unref`); este segura só durante o teste.
  const keepAlive = setTimeout(() => undefined, 5_000);
  try {
    await assert.rejects(() => sender.send(MESSAGE), (error: unknown) => error instanceof EmailDeliveryError && error.failureClass === "timeout");
  } finally {
    clearTimeout(keepAlive);
  }
});
