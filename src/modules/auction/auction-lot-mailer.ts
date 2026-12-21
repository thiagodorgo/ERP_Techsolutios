import { EmailDeliveryError } from "../../infra/email/transactional-email.js";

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
