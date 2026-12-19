// B-EMAIL-SES — a porta ÚNICA de e-mail transacional da API. Convite, recuperação de senha e, depois, o link da
// credencial da autoridade passam por ela (`P-EMAIL-AUTORIDADE-LINK`). Duas implementações: `DisabledEmailSender`
// (padrão, nada sai) e `SesEmailSender` (Amazon SES v2), escolhidas só em `create-email-sender.ts`.
//
// A falha atravessa esta porta como CLASSE, nunca como texto: `EmailDeliveryError` tem a mensagem fixa
// `email_delivery_failed`. A mensagem e o corpo do erro do provedor podem trazer o endereço do destinatário e não são
// lidos, logados, auditados nem devolvidos (o saneador do logger NÃO tarja `error.message`; a barreira é esta).

export type TransactionalEmail = {
  readonly to: string;
  readonly subject: string;
  readonly text: string;
  readonly html: string;
};

// `rate_limited` é o limite INTERNO por usuário/organização: nunca vem do SES e nunca é auditado.
export type EmailFailureClass =
  | "timeout"
  | "throttled"
  | "rejected"
  | "account_blocked"
  | "config"
  | "unknown"
  | "rate_limited";

export class EmailDeliveryError extends Error {
  constructor(readonly failureClass: EmailFailureClass) {
    super("email_delivery_failed");
    this.name = "EmailDeliveryError";
  }
}

export interface TransactionalEmailSender {
  readonly enabled: boolean;
  send(message: TransactionalEmail): Promise<void>;
}

// Padrão: desligado. Nada sai; quem consulta `enabled` responde como hoje (convite 503, recuperação 202 sem envio).
export class DisabledEmailSender implements TransactionalEmailSender {
  readonly enabled = false;

  async send(_message: TransactionalEmail): Promise<void> {
    throw new EmailDeliveryError("config");
  }
}
