import type { Prisma } from "@prisma/client";

import { acquireNamedLockExclusive } from "../../../database/financial-period-lock.js";
import { setTenantRlsContext } from "../../../database/rls.js";
import type { RecoveryPair } from "../services/account-security.service.js";
import { readActorPasswordFamily } from "../services/password-family.js";

// B-USUARIO-TROCA-EMAIL (conserto) — módulo LEVE de propósito, no mesmo padrão de
// `mfa-login-challenge-revocation.ts`: as funções abaixo moravam em `account-security.repository.ts`, que puxa
// `core-saas/repositories/audit-log.repository.js` → `database/prisma.js` (EXIGE `DATABASE_URL` no import). A
// confirmação da troca de e-mail (`email-change.repository.ts`, carregado por testes de rotas anônimas SEM banco)
// precisa REUTILIZAR as mesmas travas e a mesma revogação da conclusão de convite/recuperação, sem escrever
// consulta nova e sem subir o grafo pesado. O código é o mesmo, movido sem alteração de consulta nem de ordem.

export async function readFamilyPairs(tx: Prisma.TransactionClient, own: RecoveryPair): Promise<readonly RecoveryPair[]> {
  return (await readActorPasswordFamily(tx, own)).map((link) => ({ tenantId: link.tenant_id, userId: link.user_id }));
}

export type OpenLinkKind = "invitation" | "recovery";

export async function lockUserSecurityFlow(
  tx: Prisma.TransactionClient,
  tenantId: string,
  userId: string,
  flow: string,
): Promise<void> {
  await acquireNamedLockExclusive(tx, `account_security:${tenantId}:${userId}:${flow}`);
}

// As travas dos links abertos de TODOS os pares da família, numa ordem só: primeiro as de convite, depois as de
// recuperação, cada grupo por `tenantId:userId`. Pedido, reenvio e conclusão passam por aqui ANTES de tocar em linha
// de link; sem a ordem única, dois deles pela mesma pessoa se esperariam.
export async function lockOpenLinks(
  tx: Prisma.TransactionClient,
  pairs: readonly RecoveryPair[],
  kinds: readonly OpenLinkKind[],
): Promise<void> {
  const ordered = [...pairs].sort((a, b) => `${a.tenantId}:${a.userId}`.localeCompare(`${b.tenantId}:${b.userId}`));
  for (const kind of ["invitation", "recovery"] as const) {
    if (!kinds.includes(kind)) continue;
    for (const pair of ordered) await lockUserSecurityFlow(tx, pair.tenantId, pair.userId, kind);
  }
}

// CA-02/CA-03 — revoga os links abertos (não usados, não revogados) da FAMÍLIA inteira, sob o GUC de organização de
// cada par e com as travas de TODOS os pares. Só marca `revoked_at`; em outra organização não grava `updated_by` (o
// ator não pertence a ela).
export async function revokeOpenLinks(
  tx: Prisma.TransactionClient,
  own: RecoveryPair,
  family: readonly RecoveryPair[],
  kinds: readonly OpenLinkKind[],
): Promise<void> {
  await lockOpenLinks(tx, family, kinds);
  try {
    for (const pair of family) {
      await setTenantRlsContext(tx, pair.tenantId);
      const revoked_at = new Date();
      if (kinds.includes("invitation")) {
        await tx.userInvitation.updateMany({
          where: { tenant_id: pair.tenantId, user_id: pair.userId, used_at: null, revoked_at: null },
          data: { revoked_at },
        });
      }
      if (kinds.includes("recovery")) {
        await tx.passwordRecoveryChallenge.updateMany({
          where: { tenant_id: pair.tenantId, user_id: pair.userId, used_at: null, revoked_at: null },
          data: { revoked_at },
        });
      }
    }
  } finally {
    await setTenantRlsContext(tx, own.tenantId);
  }
}
