import { EmailDeliveryError } from "../../infra/email/transactional-email.js";
import { env } from "../../config/env.js";
import { SmtpAuctionLotMailer } from "./auction-lot-smtp-mailer.js";

export type LotMail = {
  readonly from: string;
  readonly to: string;
  readonly cc: readonly string[];
  readonly subject: string;
  readonly text: string;
  readonly attachments: readonly never[];
};

export interface AuctionLotMailer { send(message: LotMail): Promise<{ messageId: string }>; }

export function buildLotMail(input: Omit<LotMail, "attachments">): LotMail {
  return { ...input, attachments: [] };
}

export class FakeAuctionLotMailer implements AuctionLotMailer {
  readonly messages: LotMail[] = [];
  constructor(private readonly failure?: Error) {}
  async send(message: LotMail): Promise<{ messageId: string }> {
    if (this.failure) throw this.failure;
    this.messages.push(message);
    return { messageId: `fake-${this.messages.length}` };
  }
}

export class DisabledAuctionLotMailer implements AuctionLotMailer {
  readonly enabled = false;

  async send(_message: LotMail): Promise<{ messageId: string }> {
    throw new EmailDeliveryError("config");
  }
}

// Composição autorizada do remetente do lote. Sem provider=smtp e credenciais completas, retorna o remetente
// DESLIGADO — produção fica fechada (CA-X4-L4-MAIL: "ausência de transporte mantém produção fechada").
// O runtime e o consumidor usam esta mesma composição para decidir se o envio está disponível.
export function createAuctionLotMailerFromEnv(): AuctionLotMailer {
  if (env.AUCTION_LOT_EMAIL_PROVIDER !== "smtp" || !env.AUCTION_LOT_SMTP_HOST || !env.AUCTION_LOT_SMTP_USERNAME || !env.AUCTION_LOT_SMTP_PASSWORD) {
    return new DisabledAuctionLotMailer();
  }
  return new SmtpAuctionLotMailer({
    host: env.AUCTION_LOT_SMTP_HOST,
    port: env.AUCTION_LOT_SMTP_PORT,
    username: env.AUCTION_LOT_SMTP_USERNAME,
    password: env.AUCTION_LOT_SMTP_PASSWORD,
    timeoutMs: env.AUCTION_LOT_SMTP_TIMEOUT_MS,
  });
}
