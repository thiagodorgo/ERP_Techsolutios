import type { Prisma, PrismaClient } from "@prisma/client";

import { withTenantRls } from "../../../database/rls.js";
import { readEffectiveReachInTx } from "./effective-reach.js";
import type { EffectiveUserAccessScope } from "./user-access-scope.js";

// B-SEG-RECORTE-PATIO (F02) — lar único da regra "recurso só de filial" (tabela de preço e, nas próximas fatias,
// classificação fiscal, evento de leilão, viatura e motorista). Regra do dono: quem só tem o pátio A da filial X VÊ os
// recursos de X e os gerais (sem filial), mas NÃO edita; editar em X exige a filial X; editar o geral exige a
// organização inteira. Leitura e escrita são decisões separadas: nunca usar uma no lugar da outra.

export type YardBranch = { readonly yardId: string; readonly branchId: string | null };

/** Lê a filial REAL dos pátios concedidos, na organização do ator. O `branch_id` do cliente nunca prova alcance. */
export interface YardBranchReader {
  listYardBranches(yardIds: readonly string[], tenantId: string): Promise<readonly YardBranch[]>;
}

export type ReadableBranchResourceScope = {
  readonly organizationWide: boolean;
  readonly branchIds: ReadonlySet<string>;
  readonly includesGlobal: boolean;
};

export async function resolveReadableBranchResourceScope(
  scope: EffectiveUserAccessScope,
  reader: YardBranchReader,
  tenantId: string,
): Promise<ReadableBranchResourceScope> {
  if (scope.organizationWide) return { organizationWide: true, branchIds: new Set(), includesGlobal: true };
  const branchIds = new Set(scope.branchIds);
  if (scope.yardIds.size === 0) return { organizationWide: false, branchIds, includesGlobal: false };

  // Só conta o pátio concedido que o leitor confirmou na organização: linha estranha ao pedido é descartada.
  const yards = (await reader.listYardBranches([...scope.yardIds], tenantId)).filter((yard) => scope.yardIds.has(yard.yardId));
  for (const yard of yards) if (yard.branchId) branchIds.add(yard.branchId);
  return { organizationWide: false, branchIds, includesGlobal: yards.length > 0 };
}

export function canReadBranchResource(readable: ReadableBranchResourceScope, branchId: string | null): boolean {
  if (readable.organizationWide) return true;
  return branchId === null ? readable.includesGlobal : readable.branchIds.has(branchId);
}

export function canWriteBranchResource(scope: EffectiveUserAccessScope, branchId: string | null): boolean {
  if (scope.organizationWide) return true;
  if (branchId === null) return false; // segrecorte:F02:null predicate
  return scope.branchIds.has(branchId);
}

export const OUT_OF_BRANCH_SCOPE = Symbol("OUT_OF_BRANCH_SCOPE");

export type BranchResourceActor = { readonly tenantId: string; readonly userId: string };

type BranchResourceScopeTestHooks = {
  readonly beforeResourceLockInTx?: (actor: BranchResourceActor) => Promise<void>;
  readonly afterScopeLockInTx?: (actor: BranchResourceActor) => Promise<void>;
};

let scopeHooks: BranchResourceScopeTestHooks = {};

export function setBranchResourceScopeHooksForTests(hooks: BranchResourceScopeTestHooks = {}): void {
  scopeHooks = hooks;
}

export function beforeBranchResourceLockForTests(actor: BranchResourceActor): Promise<void> | undefined {
  return scopeHooks.beforeResourceLockInTx?.(actor);
}

// As concessões são substituídas sob trava conflitante na mesma linha do usuário.
const userUuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export async function canWriteBranchResourcesInTx(
  tx: Prisma.TransactionClient,
  actor: { readonly tenantId: string; readonly userId: string },
  branchIds: readonly (string | null)[] | (() => Promise<{
    readonly branchIds: readonly (string | null)[];
    readonly assertYardReach?: (scope: EffectiveUserAccessScope) => void;
  }>),
): Promise<boolean> {
  if (!userUuid.test(actor.userId) || !userUuid.test(actor.tenantId)) return false;
  const users = await tx.$queryRaw<Array<{ id: string }>>`
    SELECT id FROM users
    WHERE tenant_id = ${actor.tenantId}::uuid AND id = ${actor.userId}::uuid
    FOR SHARE /* segrecorte:F02b actor-lock */`;
  if (users.length === 0) return false;

  // Quando a filial depende de outras linhas, adquira suas travas depois da do usuário.
  const targets = typeof branchIds === "function" ? await branchIds() : { branchIds };
  const scope = await readEffectiveReachInTx(tx, actor);
  if (!targets.branchIds.every((branchId) => canWriteBranchResource(scope, branchId))) return false;
  targets.assertYardReach?.(scope);
  await scopeHooks.afterScopeLockInTx?.(actor);
  return true;
}

/** O mesmo leitor, na transação já aberta por quem chama. */
export function yardBranchReaderInTx(tx: Prisma.TransactionClient): YardBranchReader {
  return {
    async listYardBranches(yardIds, tenantId) {
      const yards = await tx.yard.findMany({
        where: { tenant_id: tenantId, id: { in: [...yardIds] } },
        select: { id: true, branch_id: true },
      });
      return yards.map((yard) => ({ yardId: yard.id, branchId: yard.branch_id }));
    },
  };
}

export class RlsYardBranchReader implements YardBranchReader {
  constructor(private readonly client: PrismaClient) {}

  listYardBranches(yardIds: readonly string[], tenantId: string): Promise<readonly YardBranch[]> {
    return withTenantRls(this.client, tenantId, (tx) => yardBranchReaderInTx(tx).listYardBranches(yardIds, tenantId));
  }
}
