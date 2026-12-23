import type { Prisma } from "@prisma/client";

import { setTenantRlsContext } from "../../../database/rls.js";
import { AuthSessionRepository } from "../repositories/auth-session.repository.js";

// B-GRAVE-M11-2FA-RESET — a revogação das sessões do alvo mora neste arquivo próprio: a chave L2
// congelada do repositório de sessões em identity-link.service.ts continua ×1 e aqui nasce uma chave
// L2 nova e registrável. Mesmos pares, mesma ordem, mesmo GUC — nenhuma regra de segurança muda.
export async function revokeIdentitySessionsForPairs(
  tx: Prisma.TransactionClient,
  pairs: readonly { tenantId: string; userId: string }[],
): Promise<number> {
  let revoked = 0;

  for (const pair of pairs) {
    // auth_sessions está sob RLS de tenant: sem o GUC na organização do par o updateMany
    // atualiza ZERO linhas SEM ERRO.
    await setTenantRlsContext(tx, pair.tenantId);
    const result = await new AuthSessionRepository(tx).revokeAllActiveByUserForTenant(pair.userId, pair.tenantId);
    revoked += result.count;
  }

  return revoked;
}
