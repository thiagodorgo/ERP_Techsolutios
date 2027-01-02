import type { Prisma } from "@prisma/client";

import { acquireNamedLockExclusive } from "../../../database/financial-period-lock.js";
import { setTenantRlsContext } from "../../../database/rls.js";
import type { RecoveryPair } from "../services/account-security.service.js";
import { revokeTrustedBrowsers } from "./trusted-browser-revocation.js";

// B-SEG-2FA-PASSE (F2) — o LAR ÚNICO da revogação de desafios de login abertos, num módulo LEVE de propósito:
// `account-security.repository.js` e `identity-link.service.js` compartilham a operação, mas o repositório puxa
// `core-saas/repositories/audit-log.repository.js` → `database/prisma.js` (que EXIGE `DATABASE_URL` no import), e
// isso não pode subir para o grafo de `auth/index.js` que os testes de rotas anônimas carregam SEM banco. Aqui só
// entram `financial-period-lock.js` e `rls.js` (ambas sem o `prisma` global); `RecoveryPair` é type-only (some na
// compilação). Guardar a expressão da chave e a ORDEM das travas num file único é o mesmo princípio do lar único do
// advisory lock em `financial-period-lock.ts`.

// Fecha os desafios de login abertos de UM par, sob as MESMAS travas `mfa` e `mfa-login` do reset do 2º fator
// (`revokePairSecondFactor`), na ordem fixa: serializa com `replaceLoginChallenge` (que toma só `mfa-login`) e com
// `savePendingEnrollment` (que toma só `mfa`). Um passe emitido ANTES da troca/redefinição de senha não completa
// mais `POST /auth/mfa/verify` (o par é relido em `readLoginPairForChallenge` e o passe revogado some de
// `findLoginChallenge`).
export async function revokeOpenLoginChallenges(
  tx: Prisma.TransactionClient,
  tenantId: string,
  userId: string,
  now: Date,
): Promise<void> {
  await setTenantRlsContext(tx, tenantId);
  await acquireNamedLockExclusive(tx, `account_security:${tenantId}:${userId}:mfa`);
  await acquireNamedLockExclusive(tx, `account_security:${tenantId}:${userId}:mfa-login`);
  // B-MFA-CONFIAR-30 — trocou a senha ou o e-mail: nenhum navegador continua dispensado do código.
  await revokeTrustedBrowsers(tx, { tenantId, userId, reason: "credential_changed", now });
  await tx.mfaLoginChallenge.updateMany({
    where: { tenant_id: tenantId, user_id: userId, consumed_at: null, revoked_at: null },
    data: { revoked_at: now },
  });
}

// A mesma revogação para a FAMÍLIA de senha, em ORDEM TOTAL (por chave de par) para não inverter a ordem global de
// advisory locks e reabrir o impasse que o `byResetPair` do reset evita.
export async function revokeOpenLoginChallengesForPairs(
  tx: Prisma.TransactionClient,
  pairs: readonly RecoveryPair[],
  now: Date,
): Promise<void> {
  const ordered = [...pairs].sort((a, b) => `${a.tenantId}:${a.userId}`.localeCompare(`${b.tenantId}:${b.userId}`));
  for (const pair of ordered) {
    await revokeOpenLoginChallenges(tx, pair.tenantId, pair.userId, now);
  }
}