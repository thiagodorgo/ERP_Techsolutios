// B-LEILAO-ENVIO-E-RETORNO (L4, complemento X4) — transporte SMTP do SES "sem dependência nova".
//
// A decisão do dono (decisoes-dono.md:1962, item 17 de B-GRV-LEILAO-ENVIO-SEGURO) manda "envio real
// por SMTP do SES, sem dependência nova". A API HTTP do SES v2 NÃO é autorizada como
// substituição do SMTP. Como não há cliente SMTP no repositório e não se adiciona dependência, este
// arquivo implementa o diálogo mínimo do RFC 5321 sobre `node:tls`/`node:net` (builtins do Node >= 20):
// TLS implícito (465/2465) ou EHLO → STARTTLS → AUTH LOGIN → MAIL FROM → RCPT TO → DATA → recibo.
//
// A porta é a MESMA `EmailDeliveryError(classe)` do e-mail transacional: o erro do provedor nunca sai
// como texto. A resposta final do DATA sem `250` (incerta) NÃO vira recibo: a incerteza conserva o
// tratamento existente da fila (a tentativa fica inconclusiva e a conferência humana decide), nunca um
// reenvio cego. Ausência de config mantém produção fechada (ver createAuctionLotMailerFromEnv).
import { randomUUID } from "node:crypto";
import { createConnection, type Socket } from "node:net";
import { StringDecoder } from "node:string_decoder";
import { connect as tlsConnect } from "node:tls";

import type { EmailFailureClass } from "../../infra/email/transactional-email.js";
import { EmailDeliveryError } from "../../infra/email/transactional-email.js";
import type { AuctionLotMailer, LotMail } from "./auction-lot-mailer.js";

export type AuctionLotSmtpConfig = {
  readonly host: string;
  readonly port: number;
  readonly username: string;
  readonly password: string;
  readonly timeoutMs: number;
};

// Mensagem já composta para o diálogo SMTP. Envelope e DATA saem de campos já sanitizados.
export type SmtpOutgoingMail = {
  readonly envelopeFrom: string;
  readonly recipients: readonly string[];
  readonly data: string;
};

export type SmtpSendResult = { readonly messageId: string | null };

// Costura para o dublê de teste: aceite, recusa e inconclusivo (messageId nulo).
export interface AuctionLotSmtpTransport {
  send(mail: SmtpOutgoingMail, signal: AbortSignal): Promise<SmtpSendResult>;
}

const CRLF = "\r\n";
const MAX_SMTP_REPLY_LINE_BYTES = 512;
const MAX_SMTP_REPLY_BYTES = 64 * 1024;

function stripControlHeader(value: string): string {
  // Nunca deixar quebrar o bloco de cabeçalhos (SMTP injection): remove CR, LF e NUL.
  return value.replace(/[\r\n\u0000]/g, "").trim();
}

function mailbox(address: string): string {
  const match = /<([^<>]+)>/.exec(address);
  const plain = (match ? match[1] : address).trim();
  return plain.replace(/[\r\n\u0000<>]/g, "");
}

function encodeHeaderText(value: string): string {
  const text = stripControlHeader(value);
  if (/^[\x20-\x7e]*$/.test(text)) return text;
  return `=?UTF-8?B?${Buffer.from(text, "utf8").toString("base64")}?=`;
}

function dotStuff(body: string): string {
  return body.split(/\r\n|\r|\n/).map((line) => (line.startsWith(".") ? `.${line}` : line)).join(CRLF);
}

// Compõe o conteúdo completo do SMTP DATA (cabeçalhos + corpo) e o envelope, sem depender do relógio do
// processo além de um `now` injetável. Puro e testável.
export function composeSmtpMessage(message: LotMail, now: Date = new Date()): SmtpOutgoingMail {
  const envelopeFrom = mailbox(message.from);
  const recipients = [message.to, ...message.cc].map(mailbox).filter((value) => value.length > 0);
  if (!envelopeFrom) throw new Error("lot_mail_from_required");
  if (recipients.length === 0) throw new Error("lot_mail_recipient_required");
  const domain = envelopeFrom.split("@")[1] || "localhost";
  const headers = [
    `From: ${envelopeFrom}`,
    `To: ${mailbox(message.to)}`,
    ...message.cc.map((cc) => `Cc: ${mailbox(cc)}`),
    `Date: ${now.toUTCString()}`,
    `Message-ID: <${randomUUID()}@${domain}>`,
    "MIME-Version: 1.0",
    'Content-Type: text/plain; charset="UTF-8"',
    "Content-Transfer-Encoding: 8bit",
    `Subject: ${encodeHeaderText(message.subject)}`,
  ].join(CRLF);
  const data = `${headers}${CRLF}${CRLF}${dotStuff(message.text)}`;
  return { envelopeFrom, recipients, data };
}

function classifyReply(code: number): EmailFailureClass {
  if (code === 535) return "config";
  if (code >= 400 && code < 500) return "throttled";
  if (code >= 500) return "rejected";
  return "unknown";
}

function classifySocketError(error: unknown): EmailFailureClass {
  const code = (error as { code?: unknown }).code;
  if (code === "ETIMEDOUT" || code === "ECONNRESET" || code === "ECONNREFUSED" || code === "ECONNABORTED") return "timeout";
  if ((error as { name?: unknown }).name === "AbortError") return "timeout";
  if ((error as { name?: unknown }).name === "TimeoutError") return "timeout";
  return "unknown";
}

type SmtpReply = { readonly code: number; readonly text: string };

class SmtpConnection {
  private buffer = "";
  private receivedBytes = 0;
  private readonly decoder = new StringDecoder("utf8");
  private readonly onData: (chunk: string | Buffer) => void;
  private failure: Error | undefined;
  private pending: { resolve: (r: SmtpReply) => void; reject: (e: Error) => void } | undefined;
  private closed = false;

  constructor(private readonly socket: Socket) {
    // O socket TCP permanece binário para poder ser transferido ao TLS no STARTTLS.
    this.onData = (chunk: string | Buffer) => {
      this.receivedBytes += typeof chunk === "string" ? Buffer.byteLength(chunk, "utf8") : chunk.length;
      if (this.receivedBytes > MAX_SMTP_REPLY_BYTES) {
        this.failProtocol();
        return;
      }
      this.buffer += typeof chunk === "string" ? chunk : this.decoder.write(chunk);
      this.drain();
      if (Buffer.byteLength(this.buffer, "utf8") > MAX_SMTP_REPLY_LINE_BYTES) this.failProtocol();
    };
    socket.on("data", this.onData);
    socket.on("error", (error: Error) => this.fail(error));
    socket.on("close", () => {
      this.closed = true;
      if (this.pending) this.fail(new Error("smtp_connection_closed"));
    });
  }

  private failProtocol(): void {
    this.fail(new EmailDeliveryError("unknown"));
    this.socket.destroy();
  }

  private fail(error: Error): void {
    if (this.failure) return;
    this.failure = error;
    if (this.pending) {
      const rejection = this.pending.reject;
      this.pending = undefined;
      rejection(error);
    }
  }

  private drain(): void {
    // eslint-disable-next-line no-constant-condition
    while (true) {
      const index = this.buffer.indexOf(CRLF);
      if (index === -1) return;
      const line = this.buffer.slice(0, index);
      this.buffer = this.buffer.slice(index + CRLF.length);
      if (Buffer.byteLength(line, "utf8") + CRLF.length > MAX_SMTP_REPLY_LINE_BYTES) {
        this.failProtocol();
        return;
      }
      const match = /^(\d{3})([ -]?)(.*)$/.exec(line);
      if (!match) continue;
      const final = match[2] !== "-";
      if (!final) continue;
      const pending = this.pending;
      if (!pending) continue;
      this.pending = undefined;
      pending.resolve({ code: Number(match[1]), text: match[3] });
    }
  }

  write(line: string): void {
    this.socket.write(`${line}${CRLF}`);
  }

  writeData(data: string): void {
    this.socket.write(`${data}${CRLF}.${CRLF}`);
  }

  readReply(): Promise<SmtpReply> {
    if (this.closed || this.failure) return Promise.reject(this.failure ?? new Error("smtp_connection_closed"));
    return new Promise((resolve, reject) => {
      this.pending = { resolve, reject };
    });
  }

  destroy(): void {
    this.socket.destroy();
    this.stopReading();
  }

  stopReading(): void {
    this.socket.off("data", this.onData);
  }
}

function connectSmtpSocket(open: () => Socket, readyEvent: "connect" | "secureConnect", signal: AbortSignal): Promise<Socket> {
  if (signal.aborted) return Promise.reject(new EmailDeliveryError("timeout"));
  return new Promise((resolve, reject) => {
    const socket = open();
    const onAbort = () => {
      const timeoutError = new EmailDeliveryError("timeout");
      reject(timeoutError);
      socket.destroy(timeoutError);
    };
    socket.once("error", (error: Error) => {
      reject(error instanceof EmailDeliveryError ? error : new EmailDeliveryError(classifySocketError(error)));
    });
    socket.once("close", () => {
      signal.removeEventListener("abort", onAbort);
      reject(new EmailDeliveryError("unknown"));
    });
    socket.once(readyEvent, () => resolve(socket));
    // O cancelamento continua ativo durante o diálogo, não apenas na conexão.
    signal.addEventListener("abort", onAbort, { once: true });
    if (signal.aborted) onAbort();
  });
}

function connectPlain(config: AuctionLotSmtpConfig, signal: AbortSignal): Promise<Socket> {
  return connectSmtpSocket(() => createConnection({ host: config.host, port: config.port }), "connect", signal);
}

function upgradeToTls(socket: Socket | undefined, config: AuctionLotSmtpConfig, signal: AbortSignal): Promise<Socket> {
  return connectSmtpSocket(() => tlsConnect({
    ...(socket ? { socket } : { host: config.host, port: config.port }),
    servername: config.host,
    rejectUnauthorized: true,
  }), "secureConnect", signal);
}

function assertReply(reply: SmtpReply, ...codes: number[]): void {
  if (!codes.includes(reply.code)) throw new EmailDeliveryError(classifyReply(reply.code));
}

function extractMessageId(text: string): string | null {
  // SES responde ao fim do DATA com `250 Ok <id>` (ou outro texto). O recibo é o texto da linha final,
  // limitado e sem expor corpo. Nunca logamos o erro do provedor.
  const trimmed = text.trim();
  if (!trimmed) return null;
  return trimmed.slice(0, 120) || "accepted";
}

export class TlsAuctionLotSmtpTransport implements AuctionLotSmtpTransport {
  constructor(private readonly config: AuctionLotSmtpConfig) {}

  async send(mail: SmtpOutgoingMail, signal: AbortSignal): Promise<SmtpSendResult> {
    const useStartTls = this.config.port !== 465 && this.config.port !== 2465;
    let socket = await (useStartTls ? connectPlain(this.config, signal) : upgradeToTls(undefined, this.config, signal));
    let connection = new SmtpConnection(socket);
    try {
      if (signal.aborted) throw new EmailDeliveryError("timeout");
      assertReply(await connection.readReply(), 220);
      await connection.write("EHLO auction-lot");
      assertReply(await connection.readReply(), 250);
      if (useStartTls) {
        await connection.write("STARTTLS");
        assertReply(await connection.readReply(), 220);
        connection.stopReading();
        socket = await upgradeToTls(socket, this.config, signal);
        connection = new SmtpConnection(socket);
        if (signal.aborted) throw new EmailDeliveryError("timeout");
        await connection.write("EHLO auction-lot");
        assertReply(await connection.readReply(), 250);
      }
      await connection.write("AUTH LOGIN");
      assertReply(await connection.readReply(), 334);
      await connection.write(Buffer.from(this.config.username, "utf8").toString("base64"));
      assertReply(await connection.readReply(), 334);
      await connection.write(Buffer.from(this.config.password, "utf8").toString("base64"));
      assertReply(await connection.readReply(), 235);
      await connection.write(`MAIL FROM:<${mail.envelopeFrom}>`);
      assertReply(await connection.readReply(), 250);
      for (const recipient of mail.recipients) {
        await connection.write(`RCPT TO:<${recipient}>`);
        assertReply(await connection.readReply(), 250, 251);
      }
      await connection.write("DATA");
      assertReply(await connection.readReply(), 354);
      connection.writeData(mail.data);
      const final = await connection.readReply();
      if (final.code !== 250) throw new EmailDeliveryError(classifyReply(final.code));
      const messageId = extractMessageId(final.text);
      await connection.write("QUIT");
      return { messageId };
    } finally {
      connection.destroy();
    }
  }
}

export class SmtpAuctionLotMailer implements AuctionLotMailer {
  constructor(
    private readonly config: AuctionLotSmtpConfig,
    private readonly transport: AuctionLotSmtpTransport = new TlsAuctionLotSmtpTransport(config),
  ) {}

  async send(message: LotMail): Promise<{ messageId: string }> {
    const composed = composeSmtpMessage(message);
    const signal = AbortSignal.timeout(this.config.timeoutMs);
    let result: SmtpSendResult;
    try {
      result = await this.transport.send(composed, signal);
    } catch (error) {
      if (error instanceof EmailDeliveryError) throw error;
      throw new EmailDeliveryError(classifySocketError(error));
    }
    // Resposta inconclusiva NUNCA vira comprovante: sem recibo não há envio aceito.
    if (!result?.messageId?.trim()) throw new EmailDeliveryError("unknown");
    return { messageId: result.messageId };
  }
}