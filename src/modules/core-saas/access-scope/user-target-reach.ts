import { env } from "../../../config/env.js";
import { RlsUserAccessScopeRepository } from "../repositories/user-access-scope.repository.js";
import { createDefaultUserAccessScopeStore } from "../services/user-access-scope.service.js";
import {
  resolveActorAccessScope,
  resolveUserAccessScope,
  type EffectiveUserAccessScope,
  type UserAccessScopeReader,
} from "./user-access-scope.js";

// B-GRV-USUARIO-ALVO-ESCOPO (M09-06) — wiring ÚNICO do leitor canônico para o predicado ator × usuário-alvo.
// Ator e alvo passam pelo MESMO leitor: no Prisma, `RlsUserAccessScopeRepository` (filial legada + pátios
// derivados, sob RLS do tenant do ator); na memória, o store de escopo (só linhas gravadas). O store cru do
// Prisma NUNCA decide alcance: ele perde a filial legada e os pátios derivados.
export type UserTargetReach = {
  readonly actorScope: EffectiveUserAccessScope;
  readonly targetScope: EffectiveUserAccessScope;
  readonly sameUser: boolean;
};

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

let canonicalReader: { readonly client: unknown; readonly reader: UserAccessScopeReader } | undefined;

async function resolveReader(): Promise<UserAccessScopeReader> {
  if (env.CORE_SAAS_PERSISTENCE !== "prisma") return createDefaultUserAccessScopeStore();
  const database = await import("../../../database/prisma.js");
  // Mesmo idioma de platform-organizations.service.ts: o cliente é resolvido a cada chamada e o cache é por
  // identidade do cliente (o teste troca o global pelo papel efêmero sem bypass).
  const client = (globalThis as { prisma?: typeof database.prisma }).prisma ?? database.prisma;
  if (!canonicalReader || canonicalReader.client !== client) {
    canonicalReader = { client, reader: new RlsUserAccessScopeRepository(client) };
  }
  return canonicalReader.reader;
}

// No Prisma, id fora do formato UUID (ator de plataforma por cabeçalho, p.ex.) não tem linha de escopo: falha
// fechada com escopo vazio, sem levar o valor ao banco. Na memória os ids não são UUID e o store os aceita.
async function scopeOf(reader: UserAccessScopeReader, userId: string, tenantId: string): Promise<EffectiveUserAccessScope> {
  if (env.CORE_SAAS_PERSISTENCE === "prisma" && !UUID_RE.test(userId)) return resolveUserAccessScope([]);
  return resolveActorAccessScope(reader, { userId, tenantId });
}

// B-DEPLOY-ACESSOS-INICIAIS (F6) — o alcance do próprio ator para a trava por área. É o do leitor canônico, com uma regra a
// mais: o administrador da organização SEM alcance gravado vale como empresa inteira. Só o primeiro nasce com a linha
// (B-SEG-ADMIN-ESCOPO); sem isto o segundo ficaria fora até da tela em que o alcance se corrige. Quem tem pátio ou filial
// gravados segue restrito, administrador ou não. O perfil é o do banco, nunca o do token.
export async function resolveActorReach(input: {
  readonly tenantId: string;
  readonly actorUserId: string;
}): Promise<EffectiveUserAccessScope> {
  // Organização que não é UUID (o ator do console da plataforma) não tem linha: falha fechada, sem levar o valor ao banco.
  if (env.CORE_SAAS_PERSISTENCE === "prisma" && !UUID_RE.test(input.tenantId)) return resolveUserAccessScope([]);
  const scope = await scopeOf(await resolveReader(), input.actorUserId, input.tenantId);
  if (scope.organizationWide || hasAnyScope(scope) || !UUID_RE.test(input.actorUserId)) return scope;
  return { ...scope, organizationWide: await isOrganizationAdmin(input) };
}

function hasAnyScope(scope: EffectiveUserAccessScope): boolean {
  return scope.branchIds.size + scope.yardIds.size + scope.teamIds.size + scope.authorityIds.size > 0;
}

async function isOrganizationAdmin(input: { readonly tenantId: string; readonly actorUserId: string }): Promise<boolean> {
  if (env.CORE_SAAS_PERSISTENCE !== "prisma") return false;
  const [{ createPersistentAuthorizationResolver }, database] = await Promise.all([
    import("../middleware/persistent-rbac-context.middleware.js"),
    import("../../../database/prisma.js"),
  ]);
  const client = (globalThis as { prisma?: typeof database.prisma }).prisma ?? database.prisma;
  const { roles } = await createPersistentAuthorizationResolver(client)({ tenantId: input.tenantId, userId: input.actorUserId });
  return roles.includes("tenant_admin");
}

export async function resolveUserTargetReach(input: {
  readonly tenantId: string;
  readonly actorUserId: string;
  readonly targetUserId: string;
}): Promise<UserTargetReach> {
  const reader = await resolveReader();
  const actorScope = await scopeOf(reader, input.actorUserId, input.tenantId);
  const targetScope = await scopeOf(reader, input.targetUserId, input.tenantId);
  return { actorScope, targetScope, sameUser: input.actorUserId === input.targetUserId };
}
