import { EmailDeliveryError, type TransactionalEmailSender } from "../../infra/email/transactional-email.js";
import { EMAIL_LIMITS } from "../auth/services/email-account-security-delivery.js";
import { InMemoryTokenBucketStore, TokenBucket } from "../portal-shared/token-bucket.js";

export type AuthorityAccessLinkMessage = {
  readonly to: string;
  readonly subject: string;
  readonly text: string;
};

export interface AuthorityAccessLinkDelivery {
  isAvailable(): boolean;
  // Confere e consome o limite de reenvio ANTES de emitir o link: recusado, o link anterior continua valendo.
  admit(input: { readonly tenantId: string; readonly credentialId: string }): boolean;
  send(message: AuthorityAccessLinkMessage): Promise<void>;
}

export type AuthorityAccessLinkLogger = {
  warn(object: Record<string, unknown>, message: string): void;
};

function escapeHtml(value: string): string {
  return value.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;").replaceAll("'", "&#39;");
}

// Entrega sobre a porta ÚNICA de e-mail. Remetente desligado = indisponível (503). O limite é o do convite de usuário
// (por pessoa e por organização), em memória, por processo. Na falha só a CLASSE vai ao log: nunca o corpo nem o link.
export function createAuthorityAccessLinkDelivery(
  sender: TransactionalEmailSender,
  logger?: AuthorityAccessLinkLogger,
  clock: () => number = Date.now,
): AuthorityAccessLinkDelivery {
  const store = new InMemoryTokenBucketStore();
  const person = new TokenBucket(store, EMAIL_LIMITS.invitation.user);
  const organization = new TokenBucket(store, EMAIL_LIMITS.invitation.organization);
  return {
    isAvailable: () => sender.enabled,
    admit({ tenantId, credentialId }): boolean {
      const now = clock();
      const personKey = `authority-link:user:${tenantId}:${credentialId}`;
      const organizationKey = `authority-link:organization:${tenantId}`;
      if (!person.wouldAllow(personKey, now) || !organization.wouldAllow(organizationKey, now)) {
        logger?.warn({ purpose: "authority_access_link" }, "email_delivery_rate_limited");
        return false;
      }
      person.consume(personKey, now);
      organization.consume(organizationKey, now);
      return true;
    },
    async send(message): Promise<void> {
      const html = message.text.split("\n").map((line) => `<p>${escapeHtml(line)}</p>`).join("");
      try {
        await sender.send({ to: message.to, subject: message.subject, text: message.text, html });
      } catch (error) {
        const failureClass = error instanceof EmailDeliveryError ? error.failureClass : "unknown";
        logger?.warn({ purpose: "authority_access_link", failureClass }, "email_delivery_failed");
        throw new EmailDeliveryError(failureClass);
      }
    },
  };
}

export function buildAuthorityAccessLinkMessage(input: {
  readonly agentName: string | null;
  readonly authorityName: string;
  readonly username: string;
  readonly link: string;
  readonly expiresAt: Date;
}): Pick<AuthorityAccessLinkMessage, "subject" | "text"> {
  const greeting = input.agentName ? `Olá, ${input.agentName}.` : "Olá.";
  return {
    subject: "Portal da autoridade: crie sua senha",
    text: [
      greeting,
      `Órgão: ${input.authorityName}`,
      `Usuário: ${input.username}`,
      `Crie sua senha neste link: ${input.link}`,
      "O link vale por 24 horas e uma vez só.",
      `Validade (UTC): ${input.expiresAt.toISOString()}`,
    ].join("\n"),
  };
}
