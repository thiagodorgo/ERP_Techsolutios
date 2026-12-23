import { getAccountSecurityService } from "../auth-runtime.js";
import { AccountSecurityError, type AccountSecurityService } from "./account-security.service.js";

export type CreationInvitationStatus =
  | "sent"
  | "disabled"
  | "failed"
  | "rate_limited"
  | "not_sent_inactive";

/**
 * Ponto de costura para testes (B-USUARIO-CONVITE-EMAIL, EMENDA-1).
 *
 * O plano fixa `sendCreationInvitation` resolvendo o serviço pelo singleton de
 * runtime (`getAccountSecurityService`). O arnês de `b-email-ses-delivery.test.ts`
 * só consegue injetar o serviço fake pelo `createAuthRouter`. Para o teste de
 * T-01/T-02 exercitar o caminho real de `sendCreationInvitation`, guardamos o
 * resolver num `let` e deixamos o teste trocá-lo pelo mesmíssimo seam de teste
 * do repositório (configure/reset).
 */
let accountSecurityResolver: () => Promise<AccountSecurityService> = getAccountSecurityService;

export function configureCreationInvitationAccountSecurityForTests(
  next: () => Promise<AccountSecurityService>,
): void {
  accountSecurityResolver = next;
}

export function resetCreationInvitationAccountSecurityForTests(): void {
  accountSecurityResolver = getAccountSecurityService;
}

export async function sendCreationInvitation(input: {
  readonly tenantId: string;
  readonly userId: string;
  readonly actorUserId: string;
  readonly active: boolean;
}): Promise<CreationInvitationStatus> {
  const service = await accountSecurityResolver();
  if (!service.isDeliveryAvailable()) return "disabled";
  if (!input.active) return "not_sent_inactive";
  try {
    await service.issueInvitation(input.tenantId, input.userId, input.actorUserId);
    return "sent";
  } catch (error) {
    if (error instanceof AccountSecurityError && error.reason === "delivery_rate_limited") return "rate_limited";
    if (error instanceof AccountSecurityError && error.reason === "delivery_unavailable") return "failed";
    throw error;
  }
}

export function withCreationInvitation<T extends { temporaryPassword?: string }>(
  created: T,
  status: CreationInvitationStatus,
): Omit<T, "temporaryPassword"> & { invitation: { status: CreationInvitationStatus }; temporaryPassword?: string } {
  const { temporaryPassword, ...rest } = created;
  const reveal = status === "disabled" && temporaryPassword !== undefined;
  return { ...rest, invitation: { status }, ...(reveal ? { temporaryPassword } : {}) };
}
