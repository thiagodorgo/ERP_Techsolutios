import { hashOpaqueValue, openActionToken, sealActionToken } from "./account-security.crypto.js";
import { CoreSaasError } from "../../core-saas/types/core-saas.types.js";

const EMAIL_CHANGE_TTL_MS = 24 * 60 * 60 * 1000;

export interface EmailChangeRepository {
  replace(input: { tenantId: string; userId: string; actorUserId: string; newEmail: string; tokenHash: string; expiresAt: Date }): Promise<{ previousEmail: string; changeId: string } | void>;
  cancel(tenantId: string, userId: string, actorUserId: string): Promise<void>;
  confirm(input: { tenantId: string; tokenHash: string; now: Date }): Promise<boolean>;
}

export interface EmailChangeDelivery {
  sendConfirmation(input: { tenantId: string; userId: string; email: string; token: string; expiresAt: Date }): Promise<boolean>;
  sendPreviousNotice?(input: { tenantId: string; userId: string; email: string; changeId: string }): Promise<void>;
}

export class EmailChangeService {
  constructor(
    private readonly repository: EmailChangeRepository,
    private readonly delivery: EmailChangeDelivery,
    private readonly secret: string,
    private readonly clock: () => Date = () => new Date(),
  ) {}

  async request(input: { tenantId: string; userId: string; actorUserId: string; newEmail: string }): Promise<{ delivery: "sent" | "not_sent" }> {
    if (input.userId.toLowerCase() === input.actorUserId.toLowerCase()) throw new Error("self_change_forbidden");
    const newEmail = input.newEmail.trim().toLowerCase();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(newEmail)) throw new CoreSaasError(400, "BAD_REQUEST", "invalid_email", "invalid_email");
    const now = this.clock();
    const expiresAt = new Date(now.getTime() + EMAIL_CHANGE_TTL_MS);
    const token = sealActionToken(input.tenantId, newEmail, this.secret, now.getTime());
    const replaced = await this.repository.replace({ ...input, newEmail, tokenHash: hashOpaqueValue(token), expiresAt });
    if (replaced && this.delivery.sendPreviousNotice) {
      // O destino do aviso foi gravado na MESMA transação do pedido; aqui ele só é enfileirado (a falha da fila
      // não desfaz o pedido: a recuperação periódica envia pela linha pendente).
      await this.delivery.sendPreviousNotice({ tenantId: input.tenantId, userId: input.userId, email: replaced.previousEmail, changeId: replaced.changeId }).catch(() => {});
    }
    const sent = await this.delivery.sendConfirmation({ tenantId: input.tenantId, userId: input.userId, email: newEmail, token, expiresAt }).catch(() => false);
    return { delivery: sent ? "sent" : "not_sent" };
  }

  async cancel(tenantId: string, userId: string, actorUserId: string): Promise<void> {
    if (userId.toLowerCase() === actorUserId.toLowerCase()) throw new Error("self_change_forbidden");
    await this.repository.cancel(tenantId, userId, actorUserId);
  }

  async confirm(token: string): Promise<boolean> {
    const parsed = openActionToken(token, this.secret);
    if (!parsed) return false;
    return this.repository.confirm({ tenantId: parsed.tenantId, tokenHash: hashOpaqueValue(token), now: this.clock() });
  }
}
