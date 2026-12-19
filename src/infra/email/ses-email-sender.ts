// B-EMAIL-SES — o ÚNICO arquivo de `src/` que importa `@aws-sdk/client-sesv2` (CA-10, guarda T-10).
//
// Um `SendEmail` simples por destinatário, região configurada (padrão `sa-east-1`), sem chave estática: o cliente usa a
// cadeia padrão de credenciais do SDK (papel da tarefa na AWS). O prazo é `AbortSignal.timeout`, e o SDK repete um 429
// uma vez (`maxAttempts: 2`) dentro do mesmo prazo.
//
// Toda falha sai como `EmailDeliveryError(classe)`: o `catch` lê SÓ `error.name` e `error.code`. A mensagem e o corpo do
// erro do SES nunca são lidos, logados, auditados nem repassados (podem trazer o endereço; o saneador do logger não
// tarja `message`). NUNCA logar nem auditar o objeto de erro cru do SDK.
import { SendEmailCommand, SESv2Client, type SendEmailCommandInput } from "@aws-sdk/client-sesv2";

import { EmailDeliveryError, type EmailFailureClass, type TransactionalEmail, type TransactionalEmailSender } from "./transactional-email.js";

export type SesEmailSenderConfig = {
  readonly region: string;
  readonly fromAddress: string;
  readonly fromName?: string;
  readonly configurationSetName?: string;
  readonly timeoutMs: number;
};

export type SesClientLike = {
  send(command: SendEmailCommand, options?: { abortSignal?: AbortSignal }): Promise<{ MessageId?: string }>;
};

// Tabela FECHADA por `error.name`. O que não está aqui é `unknown`, que também é falha.
const SES_ERROR_CLASSES: Readonly<Record<string, EmailFailureClass>> = {
  TooManyRequestsException: "throttled",
  LimitExceededException: "throttled",
  MessageRejected: "rejected",
  MailFromDomainNotVerifiedException: "rejected",
  BadRequestException: "rejected",
  NotFoundException: "rejected",
  SendingPausedException: "account_blocked",
  AccountSuspendedException: "account_blocked",
  TimeoutError: "timeout",
  AbortError: "timeout",
  RequestTimeout: "timeout",
  CredentialsProviderError: "config",
};

const TIMEOUT_CODES = new Set(["ETIMEDOUT", "ECONNRESET"]);

export function classifySesError(error: unknown): EmailFailureClass {
  if (typeof error !== "object" || error === null) return "unknown";
  const name = (error as { name?: unknown }).name;
  if (typeof name === "string" && Object.prototype.hasOwnProperty.call(SES_ERROR_CLASSES, name)) {
    return SES_ERROR_CLASSES[name]!;
  }
  const code = (error as { code?: unknown }).code;
  if (typeof code === "string" && TIMEOUT_CODES.has(code)) return "timeout";
  return "unknown";
}

// Nome de exibição: ASCII imprimível vai entre aspas; com acento vai em MIME encoded-word (RFC 2047), que é o que o SES
// v2 exige no `FromEmailAddress` para nome não-ASCII. O portão do env.ts já recusa `<`, `>`, `"` e quebra de linha.
export function formatFromAddress(address: string, name?: string): string {
  const display = name?.trim();
  if (!display) return address;
  if (/^[\x20-\x7e]+$/.test(display)) return `"${display}" <${address}>`;
  return `=?UTF-8?B?${Buffer.from(display, "utf8").toString("base64")}?= <${address}>`;
}

export class SesEmailSender implements TransactionalEmailSender {
  readonly enabled = true;

  constructor(
    private readonly config: SesEmailSenderConfig,
    private readonly client: SesClientLike = new SESv2Client({ region: config.region, maxAttempts: 2 }),
  ) {}

  async send(message: TransactionalEmail): Promise<void> {
    const input: SendEmailCommandInput = {
      FromEmailAddress: formatFromAddress(this.config.fromAddress, this.config.fromName),
      Destination: { ToAddresses: [message.to] },
      Content: { Simple: { Subject: { Data: message.subject, Charset: "UTF-8" }, Body: { Text: { Data: message.text, Charset: "UTF-8" }, Html: { Data: message.html, Charset: "UTF-8" } } } },
      ...(this.config.configurationSetName ? { ConfigurationSetName: this.config.configurationSetName } : {}),
    };
    const command = new SendEmailCommand(input);
    try {
      await this.client.send(command, { abortSignal: AbortSignal.timeout(this.config.timeoutMs) });
    } catch (error) {
      throw new EmailDeliveryError(classifySesError(error));
    }
  }
}
