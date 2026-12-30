import type { Prisma, PrismaClient } from "@prisma/client";
import { withTenantRls } from "../../../database/rls.js";
import { effectiveReachFromRows, readEffectiveReachInTx } from "../access-scope/effective-reach.js";
import type { EffectiveUserAccessScope } from "../access-scope/user-access-scope.js";

type PrismaExecutor = PrismaClient | Prisma.TransactionClient;

export class UserAccessScopeRepository {
  constructor(private readonly client: PrismaExecutor) {}

  listByUserForTenant(userId: string, tenantId: string) {
    return this.client.userAccessScope.findMany({
      where: { tenant_id: tenantId, user_id: userId },
      orderBy: [{ scope_type: "asc" }, { created_at: "asc" }],
    });
  }

  findByIdForTenant(id: string, tenantId: string) {
    return this.client.userAccessScope.findFirst({
      where: { id, tenant_id: tenantId },
    });
  }
}

export class RlsUserAccessScopeRepository {
  constructor(private readonly client: PrismaClient) {}

  listByUserForTenant(userId: string, tenantId: string) {
    return withTenantRls(this.client, tenantId, (tx) => resolveCanonicalUserAccessScopes(tx, userId, tenantId));
  }

  // B-DEPLOY-ACESSOS-INICIAIS (F6) — o alcance EFETIVO (com a regra do administrador), numa transação só.
  readEffectiveReachForTenant(userId: string, tenantId: string) {
    return withTenantRls(this.client, tenantId, (tx) => readEffectiveReachInTx(tx, { tenantId, userId }));
  }

  // B-USUARIOS-POR-PATIO — o mesmo alcance, de muitas pessoas de uma vez: quatro leituras numa transação, seja qual for o
  // número de pessoas. A edição de líder reutiliza a transação da equipe, já sob o contexto da organização.
  readEffectiveReachForTenantUsers(
    userIds: readonly string[],
    tenantId: string,
    transaction?: Prisma.TransactionClient,
  ): Promise<ReadonlyMap<string, EffectiveUserAccessScope>> {
    const read = async (tx: Prisma.TransactionClient) => {
      const ids = [...userIds];
      const persisted = await tx.userAccessScope.findMany({
        where: { tenant_id: tenantId, user_id: { in: ids } },
        orderBy: [{ scope_type: "asc" }, { created_at: "asc" }],
      });
      const people = await tx.user.findMany({ where: { tenant_id: tenantId, id: { in: ids } }, select: { id: true, branch_id: true } });
      const scopesByUser = new Map(
        people.map((person) => [
          person.id,
          withLegacyBranch({ tenantId, userId: person.id, persisted: persisted.filter((row) => row.user_id === person.id), legacyBranchId: person.branch_id }),
        ]),
      );
      const allScopes = [...scopesByUser.values()].flat();
      const allBranchIds = branchIdsOf(allScopes);
      const allYardGroupIds = yardGroupIdsOf(allScopes);
      // F8 — a MESMA condição do leitor de uma pessoa: pátios das filiais OU dos grupos, de todas as pessoas de uma vez.
      const yards = allBranchIds.length === 0 && allYardGroupIds.length === 0
        ? []
        : await tx.yard.findMany({
            where: yardScopeReadWhere(tenantId, allBranchIds, allYardGroupIds),
            select: { id: true, branch_id: true, yard_group_id: true },
          });
      const assignments = await tx.userRoleAssignment.findMany({
        where: { tenant_id: tenantId, user_id: { in: ids }, role: { key: "tenant_admin" } },
        select: { user_id: true },
      });
      const administrators = new Set(assignments.map((assignment) => assignment.user_id)); // USR-PATIO:lote-admin
      return new Map(
        [...scopesByUser].map(([userId, scopes]) => [
          userId,
          effectiveReachFromRows(canonicalScopeRows({ tenantId, userId, scopes, yards }), administrators.has(userId)),
        ]),
      );
    };
    return transaction ? read(transaction) : withTenantRls(this.client, tenantId, read);
  }
}

// B-LEG-M09-03a-v (Q-VOLTA-01 = A) — corpo do leitor canônico extraído VERBATIM do wrapper para ser
// usado dentro de uma transação já aberta (sem abrir outra). Uma implementação só da herança:
// filial legada (User.branch_id quando não há concessão persistida) + pátios derivados de toda BRANCH.
export async function resolveCanonicalUserAccessScopes(
  tx: Prisma.TransactionClient,
  userId: string,
  tenantId: string,
  { inheritLegacyBranch = true }: { readonly inheritLegacyBranch?: boolean } = {},
) {
  const persistedScopes = await new UserAccessScopeRepository(tx).listByUserForTenant(
    userId,
    tenantId,
  );
  const legacyUser =
    inheritLegacyBranch && persistedScopes.length === 0
      ? await tx.user.findFirst({
          where: { id: userId, tenant_id: tenantId },
          select: { branch_id: true },
        })
      : null;
  const scopes = withLegacyBranch({ tenantId, userId, persisted: persistedScopes, legacyBranchId: legacyUser?.branch_id ?? null });
  const branchIds = branchIdsOf(scopes);
  // F8 — o grupo é a segunda origem de pátios (a par com a filial). Sair ANTES só vale sem filial E sem grupo.
  const yardGroupIds = yardGroupIdsOf(scopes);

  if (branchIds.length === 0 && yardGroupIds.length === 0) return scopes;

  // A filial legada e os grupos da pessoa materializam seus pátios descendentes: preserva o recorte velho
  // (filial) e dá o grupo (pátios do grupo, inclusive os criados depois). Uma condição só para os dois leitores.
  const yards = await tx.yard.findMany({
    where: yardScopeReadWhere(tenantId, branchIds, yardGroupIds),
    select: { id: true, branch_id: true, yard_group_id: true },
  });

  return canonicalScopeRows({ tenantId, userId, scopes, yards });
}

type ScopeRow = Awaited<ReturnType<UserAccessScopeRepository["listByUserForTenant"]>>[number];

type YardReadRow = { readonly id: string; readonly branch_id: string | null; readonly yard_group_id: string | null };

function branchIdsOf(scopes: ReadonlyArray<{ readonly scope_type: string; readonly branch_id: string | null }>): string[] {
  return [...new Set(scopes.flatMap((scope) => (scope.scope_type === "BRANCH" && scope.branch_id ? [scope.branch_id] : [])))];
}

function yardGroupIdsOf(scopes: ReadonlyArray<{ readonly scope_type: string; readonly yard_group_id: string | null }>): string[] {
  return [...new Set(scopes.flatMap((scope) => (scope.scope_type === "YARD_GROUP" && scope.yard_group_id ? [scope.yard_group_id] : [])))];
}

// F8 — UMA condição só para os dois leitores (a pessoa única e a leitura de muitas): pátios das filiais OU dos grupos.
// `OR` vazio não conta — por isso o early-return/skip quando os dois conjuntos estão vazios.
function yardScopeReadWhere(tenantId: string, branchIds: readonly string[], yardGroupIds: readonly string[]): Prisma.YardWhereInput {
  const or: Prisma.YardWhereInput[] = [];
  if (branchIds.length > 0) or.push({ branch_id: { in: [...branchIds] } });
  if (yardGroupIds.length > 0) or.push({ yard_group_id: { in: [...yardGroupIds] } });
  return { tenant_id: tenantId, OR: or };
}

// Sem concessão gravada, a filial antiga do cadastro vale como se fosse uma. O prefixo do id é o que a distingue.
function withLegacyBranch(input: {
  readonly tenantId: string;
  readonly userId: string;
  readonly persisted: readonly ScopeRow[];
  readonly legacyBranchId: string | null;
}): ScopeRow[] {
  if (input.persisted.length > 0 || !input.legacyBranchId) return [...input.persisted];
  return [
    {
      id: `legacy-branch:${input.legacyBranchId}`,
      tenant_id: input.tenantId,
      user_id: input.userId,
      scope_type: "BRANCH",
      branch_id: input.legacyBranchId,
      yard_id: null,
      team_id: null,
      jurisdiction_profile_id: null,
      yard_group_id: null,
      created_by: input.userId,
      updated_by: input.userId,
      created_at: new Date(0),
      updated_at: new Date(0),
    },
  ];
}

// As linhas da pessoa mais os pátios das filiais E dos grupos dela. `yards` pode trazer pátios de outras
// filiais/grupos (a leitura de muitas): o filtro por usuário é refeito aqui, com os conjuntos de quem é a conta.
function canonicalScopeRows(input: {
  readonly tenantId: string;
  readonly userId: string;
  readonly scopes: readonly ScopeRow[];
  readonly yards: ReadonlyArray<YardReadRow>;
}) {
  const { tenantId, userId, scopes } = input;
  const branchIds = new Set(branchIdsOf(scopes));
  const yardGroupIds = new Set(yardGroupIdsOf(scopes));

  return [
    ...scopes,
    ...input.yards
      // F8 — pátio derivado da filial OU do grupo da pessoa. Pátio que muda de grupo muda de alcance na hora:
      // a derivação lê o grupo corrente do pátio, nunca um vínculo gravado à parte.
      .filter((yard) => (yard.branch_id !== null && branchIds.has(yard.branch_id)) || (yard.yard_group_id !== null && yardGroupIds.has(yard.yard_group_id)))
      .map((yard) => ({
        id: `derived-yard:${yard.id}`,
        tenant_id: tenantId,
        user_id: userId,
        scope_type: "YARD",
        branch_id: null,
        yard_id: yard.id,
        team_id: null,
        jurisdiction_profile_id: null,
        yard_group_id: null,
        created_at: new Date(0),
        updated_at: new Date(0),
      })),
  ];
}

// Alguma linha gravada em `user_access_scopes`. A filial antiga do cadastro, que o leitor acima acrescenta quando não há
// linha nenhuma, não conta: ela é herança do sistema antigo, e não uma restrição que alguém tenha escolhido.
export function hasRecordedAccessScope(scopes: ReadonlyArray<{ readonly id: string }>): boolean {
  return scopes.length > 0 && !scopes.some((scope) => scope.id.startsWith("legacy-branch:"));
}

export async function isOrganizationAdministratorInTx(tx: Prisma.TransactionClient, userId: string, tenantId: string): Promise<boolean> {
  const assignments = await tx.userRoleAssignment.count({
    where: { tenant_id: tenantId, user_id: userId, role: { key: "tenant_admin" } },
  });
  return assignments > 0;
}
