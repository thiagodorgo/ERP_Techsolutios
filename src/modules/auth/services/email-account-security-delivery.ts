// B-EMAIL-SES — a entrega de conta por e-mail: implementa a `AccountSecurityDelivery` do serviço de segurança de conta
// sobre a porta única `TransactionalEmailSender` (desligada por padrão).
//
// Limite por usuário e por organização (baldes `TokenBucket` em memória). `admit` confere e CONSOME os dois baldes num
// passo só, antes de o serviço gravar o convite/desafio: pedidos simultâneos nunca gravam um link (derrubando o
// anterior) para depois serem barrados no envio. `deliver*` com `admitted` só envia; sem ele, confere e consome antes.
// O limite é por processo com mais de uma instância (`P-EMAIL-LIMITE-REDIS`). A chave do balde é HMAC com rótulo de domínio próprio: nenhum id nem
// e-mail em claro no store.
//
// Nada de token, link, e-mail nem texto de erro do provedor no log: a linha de falha é só `{ purpose, failureClass }`.
import { createHmac } from "node:crypto";

import { EmailDeliveryError, type TransactionalEmail, type TransactionalEmailSender } from "../../../infra/email/transactional-email.js";
import { InMemoryTokenBucketStore, TokenBucket, type TokenBucketStore } from "../../portal-shared/token-bucket.js";
import { buildAccountActionLink, buildInvitationEmail, buildPasswordRecoveryEmail } from "./account-email.templates.js";
import type { AccountEmailPurpose, AccountSecurityDelivery, AccountSecurityDeliveryInput } from "./account-security.service.js";

export const EMAIL_LIMITS = {
  invitation: {
    user: { capacity: 3, refillTokens: 3, refillIntervalMs: 3_600_000 },
    organization: { capacity: 30, refillTokens: 30, refillIntervalMs: 3_600_000 } },
  password_recovery: {
    user: { capacity: 3, refillTokens: 3, refillIntervalMs: 3_600_000 },
    organization: { capacity: 100, refillTokens: 100, refillIntervalMs: 3_600_000 } },
} as const;

type BucketScope = "user" | "organization";

export function emailBucketKey(secret: string, purpose: AccountEmailPurpose, scope: BucketScope, id: string): string {
  const domainKey = createHmac("sha256", secret).update("email-bucket-v1", "utf8").digest();
  return createHmac("sha256", domainKey).update(`${purpose}:${scope}:${id.trim().toLowerCase()}`, "utf8").digest("hex");
}

export type EmailDeliveryLogger = {
  warn(object: Record<string, unknown>, message: string): void;
};

export type EmailAccountSecurityDeliveryOptions = {
  readonly sender: TransactionalEmailSender;
  readonly linkBaseUrl: string;
  readonly bucketSecret: string;
  readonly logger: EmailDeliveryLogger;
  readonly clock?: () => number;
  readonly bucketStore?: TokenBucketStore;
};

const PURPOSE_PATH: Readonly<Record<AccountEmailPurpose, "/accept-invitation" | "/reset-password">> = {
  invitation: "/accept-invitation",
  password_recovery: "/reset-password",
};

const PURPOSE_BUILDER: Readonly<Record<AccountEmailPurpose, (input: { to: string; link: string }) => TransactionalEmail>> = {
  invitation: buildInvitationEmail,
  password_recovery: buildPasswordRecoveryEmail,
};

export class EmailAccountSecurityDelivery implements AccountSecurityDelivery {
  private readonly sender: TransactionalEmailSender;
  private readonly linkBaseUrl: string;
  private readonly bucketSecret: string;
  private readonly logger: EmailDeliveryLogger;
  private readonly clock: () => number;
  private readonly buckets: Readonly<Record<AccountEmailPurpose, Readonly<Record<BucketScope, TokenBucket>>>>;

  constructor(options: EmailAccountSecurityDeliveryOptions) {
    this.sender = options.sender;
    this.linkBaseUrl = options.linkBaseUrl;
    this.bucketSecret = options.bucketSecret;
    this.logger = options.logger;
    this.clock = options.clock ?? Date.now;
    const store = options.bucketStore ?? new InMemoryTokenBucketStore();
    this.buckets = {
      invitation: {
        user: new TokenBucket(store, EMAIL_LIMITS.invitation.user),
        organization: new TokenBucket(store, EMAIL_LIMITS.invitation.organization),
      },
      password_recovery: {
        user: new TokenBucket(store, EMAIL_LIMITS.password_recovery.user),
        organization: new TokenBucket(store, EMAIL_LIMITS.password_recovery.organization),
      },
    };
  }

  isAvailable(): boolean { return this.sender.enabled; }

  // Reserva o envio: confere e consome os dois baldes. Falso = acima do limite, nada consumido; a linha de log não
  // leva id nenhum.
  admit(input: { readonly purpose: AccountEmailPurpose; readonly tenantId: string; readonly userId: string; readonly personKeys?: readonly string[] }): boolean {
    return this.reserve(input.purpose, input.tenantId, input.personKeys ?? [input.userId]);
  }

  deliverInvitation(input: AccountSecurityDeliveryInput): Promise<void> {
    return this.deliver("invitation", input);
  }

  deliverPasswordRecovery(input: AccountSecurityDeliveryInput): Promise<void> {
    return this.deliver("password_recovery", input);
  }

  private blockedScope(purpose: AccountEmailPurpose, tenantId: string, userKeys: readonly string[], nowMs: number): BucketScope | null {
    const buckets = this.buckets[purpose];
    // CA-01/CA-19 — a pessoa passa por TODAS as chaves da família: quem já gastou continua gasto em toda
    // chave, não importa qual organização peça primeiro nem entre depois.
    const personAllowed = userKeys.every((key) => buckets.user.wouldAllow(emailBucketKey(this.bucketSecret, purpose, "user", key), nowMs));
    if (!personAllowed) return "user";
    if (!buckets.organization.wouldAllow(emailBucketKey(this.bucketSecret, purpose, "organization", tenantId), nowMs)) {
      return "organization";
    }
    return null;
  }

  private reserve(purpose: AccountEmailPurpose, tenantId: string, userKeys: readonly string[]): boolean {
    const nowMs = this.clock();
    const blocked = this.blockedScope(purpose, tenantId, userKeys, nowMs);
    if (blocked) {
      this.logger.warn({ purpose, limit: blocked }, "email_delivery_rate_limited");
      return false;
    }
    const buckets = this.buckets[purpose];
    for (const key of userKeys) buckets.user.consume(emailBucketKey(this.bucketSecret, purpose, "user", key), nowMs);
    buckets.organization.consume(emailBucketKey(this.bucketSecret, purpose, "organization", tenantId), nowMs);
    return true;
  }

  private async deliver(purpose: AccountEmailPurpose, input: AccountSecurityDeliveryInput): Promise<void> {
    if (!input.admitted && !this.reserve(purpose, input.tenantId, input.personKeys ?? [input.userId])) {
      throw new EmailDeliveryError("rate_limited");
    }

    const link = buildAccountActionLink(this.linkBaseUrl, PURPOSE_PATH[purpose], input.token);
    try {
      await this.sender.send(PURPOSE_BUILDER[purpose]({ to: input.email, link }));
    } catch (error) {
      // Nunca o objeto de erro cru: só a classe. Erro que não é da porta vira `unknown`.
      const failureClass = error instanceof EmailDeliveryError ? error.failureClass : "unknown";
      this.logger.warn({ purpose, failureClass }, "email_delivery_failed");
      throw error instanceof EmailDeliveryError ? error : new EmailDeliveryError("unknown");
    }
  }
}
