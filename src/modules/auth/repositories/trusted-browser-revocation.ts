import type { Prisma } from "@prisma/client";

import { setTenantRlsContext } from "../../../database/rls.js";

// B-MFA-CONFIAR-30 — o LAR ÚNICO da revogação da confiança de navegador ("Confiar neste navegador por 30 dias"). Módulo
// LEVE de propósito, como `mfa-login-challenge-revocation.ts`: o cliente global do banco e o `env.ts` não entram por aqui
// (o bootstrap da plataforma e as rotas anônimas o carregam).
//
// Ele NÃO toma trava de coordenação: quem chama já prende a sua (`mfa` ou a linha da pessoa; na suspensão, a da
// organização). Chame sempre ANTES de encerrar as sessões, e mesmo que nenhuma sessão vá ser encerrada.

export type TrustedBrowserRevocationReason =
  | "credential_changed"
  | "second_factor_reset"
  | "user_deactivated"
  | "organization_suspended"
  | "access_ended";

export async function revokeTrustedBrowsers(
  tx: Prisma.TransactionClient,
  input: {
    readonly tenantId: string;
    // Ausente SÓ na suspensão: alcança toda a organização.
    readonly userId?: string;
    readonly reason: TrustedBrowserRevocationReason;
    readonly now: Date;
  },
): Promise<number> {
  const { tenantId, userId, reason, now } = input;
  await setTenantRlsContext(tx, tenantId);
  // Ordem fixa por id: dois revogadores nunca prendem as mesmas linhas em ordem cruzada.
  const open = userId
    ? await tx.$queryRaw<Array<{ id: string }>>`
        SELECT id FROM trusted_browsers
        WHERE tenant_id = ${tenantId}::uuid AND user_id = ${userId}::uuid AND revoked_at IS NULL
        ORDER BY id FOR UPDATE`
    : await tx.$queryRaw<Array<{ id: string }>>`
        SELECT id FROM trusted_browsers
        WHERE tenant_id = ${tenantId}::uuid AND revoked_at IS NULL
        ORDER BY id FOR UPDATE`;
  if (open.length === 0) return 0;

  const { count } = await tx.trustedBrowser.updateMany({
    where: { tenant_id: tenantId, id: { in: open.map((row) => row.id) }, revoked_at: null },
    data: { revoked_at: now, revoked_reason: reason },
  });
  await tx.auditLog.create({
    data: {
      tenant_id: tenantId,
      actor_user_id: null,
      action: "auth.trusted_browser.revoked",
      entity: userId ? "user" : "tenant",
      entity_id: userId ?? tenantId,
      metadata: { reason, count },
    },
  });
  return count;
}

// A trava da PESSOA: a coordenação de quem encerra acessos. Espera a criação e o uso da confiança, que a prendem com
// `FOR SHARE`. Vem antes da confiança e das sessões.
export async function lockPersonForAccessEnd(tx: Prisma.TransactionClient, tenantId: string, userId: string): Promise<void> {
  await tx.$queryRaw`SELECT id FROM users WHERE tenant_id = ${tenantId}::uuid AND id = ${userId}::uuid FOR NO KEY UPDATE`;
}
