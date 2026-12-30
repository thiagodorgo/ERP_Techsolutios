import type { Prisma } from "@prisma/client";
import { env } from "../../../config/env.js";
import { RlsUserAccessScopeRepository } from "../repositories/user-access-scope.repository.js";
import { createDefaultUserAccessScopeStore } from "../services/user-access-scope.service.js";
import { isSamePerson, resolveActorAccessScope, resolveUserAccessScope, type EffectiveUserAccessScope } from "./user-access-scope.js";

// B-GRV-USUARIO-ALVO-ESCOPO (M09-06) — wiring ÚNICO do alcance para o predicado ator × usuário-alvo.
// B-DEPLOY-ACESSOS-INICIAIS (F6) — autor, alvo e trava por área passam pela MESMA conta: no Prisma, o alcance EFETIVO
// (`effective-reach.ts`: filial legada, pátios derivados e a regra do administrador sem alcance gravado, sob RLS da
// organização do ator); na memória, o store de escopo (só linhas gravadas). Decidir sobre pessoa por outra leitura deixa
// quem alcança menos mexer em quem alcança mais; o censo em tests/b-deploy-trava-area.test.ts reprova.
export type UserTargetReach = {
  readonly actorScope: EffectiveUserAccessScope;
  readonly targetScope: EffectiveUserAccessScope;
  readonly sameUser: boolean;
};

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

let cachedRepository: { readonly client: unknown; readonly repository: RlsUserAccessScopeRepository } | undefined;

async function resolveRepository(): Promise<RlsUserAccessScopeRepository> {
  const database = await import("../../../database/prisma.js");
  // Mesmo idioma de platform-organizations.service.ts: o cliente é resolvido a cada chamada e o cache é por
  // identidade do cliente (o teste troca o global pelo papel efêmero sem bypass).
  const client = (globalThis as { prisma?: typeof database.prisma }).prisma ?? database.prisma;
  if (!cachedRepository || cachedRepository.client !== client) {
    cachedRepository = { client, repository: new RlsUserAccessScopeRepository(client) };
  }
  return cachedRepository.repository;
}

// O alcance de UMA pessoa. No Prisma, organização ou pessoa fora do formato UUID (o ator do console da plataforma, p.ex.)
// não tem linha: falha fechada com alcance vazio, sem levar o valor ao banco. Na memória os ids não são UUID.
async function reachOf(userId: string, tenantId: string): Promise<EffectiveUserAccessScope> {
  if (env.CORE_SAAS_PERSISTENCE !== "prisma") return resolveActorAccessScope(await createDefaultUserAccessScopeStore(), { userId, tenantId });
  if (!UUID_RE.test(tenantId) || !UUID_RE.test(userId)) return resolveUserAccessScope([]);
  return (await resolveRepository()).readEffectiveReachForTenant(userId, tenantId);
}

export async function resolveActorReach(input: {
  readonly tenantId: string;
  readonly actorUserId: string;
}): Promise<EffectiveUserAccessScope> {
  return reachOf(input.actorUserId, input.tenantId);
}

// Em memória, a trava de área não exige alcance gravado. No Prisma, o menu usa a mesma leitura da trava.
export async function canReachWholeOrganization(tenantId: string, userId: string): Promise<boolean> {
  return env.CORE_SAAS_PERSISTENCE !== "prisma" || (await reachOf(userId, tenantId)).organizationWide;
}

export async function resolveUserTargetReach(input: {
  readonly tenantId: string;
  readonly actorUserId: string;
  readonly targetUserId: string;
}): Promise<UserTargetReach> {
  const actorScope = await reachOf(input.actorUserId, input.tenantId);
  const targetScope = await reachOf(input.targetUserId, input.tenantId);
  return { actorScope, targetScope, sameUser: isSamePerson(input.actorUserId, input.targetUserId) };
}

export type UsersReach = {
  readonly actorScope: EffectiveUserAccessScope;
  readonly scopeOf: (userId: string) => EffectiveUserAccessScope;
};

// B-USUARIOS-POR-PATIO — o alcance de quem olha e o de muitas pessoas numa leitura só: a lista, o detalhe, a edição e as
// liberações por pessoa. Com o servidor em memória não há alcance gravado e todos passam, como na trava por área.
export async function resolveUsersReach(input: {
  readonly tenantId: string;
  readonly actorUserId: string;
  readonly userIds: readonly string[];
}, transaction?: Prisma.TransactionClient): Promise<UsersReach> {
  const nobody = resolveUserAccessScope([]);
  if (!transaction && env.CORE_SAAS_PERSISTENCE !== "prisma") {
    return { actorScope: { ...nobody, organizationWide: true }, scopeOf: () => nobody };
  }
  const userIds = [...new Set([input.actorUserId, ...input.userIds].map((id) => id.toLowerCase()))].filter((id) => UUID_RE.test(id));
  const reaches = UUID_RE.test(input.tenantId)
    ? await (await resolveRepository()).readEffectiveReachForTenantUsers(userIds, input.tenantId, transaction)
    : new Map<string, EffectiveUserAccessScope>();
  const scopeOf = (userId: string) => reaches.get(userId.toLowerCase()) ?? nobody;
  return { actorScope: scopeOf(input.actorUserId), scopeOf };
}
