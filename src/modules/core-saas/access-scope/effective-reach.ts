import type { Prisma } from "@prisma/client";

import {
  hasRecordedAccessScope,
  isOrganizationAdministratorInTx,
  resolveCanonicalUserAccessScopes,
} from "../repositories/user-access-scope.repository.js";
import { CoreSaasError } from "../types/core-saas.types.js";
import { resolveActorAccessScope, resolveUserAccessScope, scopeFitsWithin, type EffectiveUserAccessScope } from "./user-access-scope.js";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// B-DEPLOY-ACESSOS-INICIAIS (F6) — o alcance EFETIVO da pessoa: o do leitor canônico, com uma regra a mais. O administrador
// da organização SEM alcance gravado vale como empresa inteira, mesmo com a filial antiga no cadastro: só o primeiro nasce
// com a linha (B-SEG-ADMIN-ESCOPO), e sem isto o segundo ficaria fora de Usuários e do Financeiro. Quem tem pátio, filial,
// equipe ou autoridade gravados segue restrito, administrador ou não. O perfil é o do banco, nunca o do token.
//
// É a MESMA função para a trava por área e para quem escreve perfil ou alcance (abaixo): se as duas contas divergissem, a
// escrita poderia promover alguém sem perceber.
export async function readEffectiveReachInTx(
  tx: Prisma.TransactionClient,
  input: { readonly tenantId: string; readonly userId: string },
): Promise<EffectiveUserAccessScope> {
  const scopes = await resolveCanonicalUserAccessScopes(tx, input.userId, input.tenantId);
  const scope = await resolveActorAccessScope({ listByUserForTenant: async () => scopes }, input);
  if (hasRecordedAccessScope(scopes)) return scope;
  return (await isOrganizationAdministratorInTx(tx, input.userId, input.tenantId)) ? { ...scope, organizationWide: true } : scope;
}

// Nenhuma escrita deixa alguém com alcance efetivo maior que o de quem escreve. Mede o RESULTADO, depois de gravar e dentro
// da mesma transação, com a linha da pessoa travada por quem chama: assim vale para toda porta (trocar ou esvaziar o alcance,
// dar perfil, criar, reativar) e para duas escritas ao mesmo tempo. A recusa desfaz tudo o que a transação gravou.
// Sem autor da organização (console da plataforma, carga), não há alcance a comparar.
export async function assertWriterCoversTarget(
  tx: Prisma.TransactionClient,
  input: { readonly tenantId: string; readonly actorUserId: string | undefined; readonly targetUserId: string },
): Promise<void> {
  if (input.actorUserId === undefined) return;
  const target = await readEffectiveReachInTx(tx, { tenantId: input.tenantId, userId: input.targetUserId });
  // Autor que não é pessoa cadastrada (id fora do formato) não alcança nada: só passa o que também não alcança.
  const writer = UUID_RE.test(input.actorUserId)
    ? await readEffectiveReachInTx(tx, { tenantId: input.tenantId, userId: input.actorUserId })
    : resolveUserAccessScope([]);
  if (scopeFitsWithin(target, writer)) return;
  throw new CoreSaasError(403, "FORBIDDEN", "scope_not_grantable", "The requested access scope exceeds the actor's access scope.");
}
