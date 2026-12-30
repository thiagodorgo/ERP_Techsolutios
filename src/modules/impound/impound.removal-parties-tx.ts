import type { Prisma } from "@prisma/client";

import { readEffectiveReachInTx } from "../core-saas/access-scope/effective-reach.js";
import { resolveReadableBranchResourceScope, yardBranchReaderInTx } from "../core-saas/access-scope/branch-resource-scope.js";
import type { EffectiveUserAccessScope } from "../core-saas/access-scope/user-access-scope.js";
import { resolveSupplierActorAccessInTx } from "../suppliers/supplier-access-scope.repository.js";
import { buildSupplierVisibilityWhere } from "../suppliers/supplier-access-scope.js";
import { PrismaTowDriverRepository } from "../tow-drivers/tow-driver-prisma.repository.js";

// B-LEG-M09-06 (G-CAMPOS) — as MESMAS leituras do cadastro, dentro da transação que grava o processo. A linha é travada
// (FOR SHARE) antes de ser conferida: inativação, troca de prestador ou mudança de pátio ao mesmo tempo espera esta
// gravação ou é vista por ela. Quem está fora do alcance volta como inexistente.
type Actor = { readonly tenantId: string; readonly userId: string };
type Tx = Prisma.TransactionClient;

/** Trava a pessoa (as concessões dela são trocadas sob trava conflitante) e lê o alcance efetivo. */
export async function readActorReachInTx(tx: Tx, actor: Actor): Promise<EffectiveUserAccessScope> {
  await tx.$queryRaw`SELECT id FROM users WHERE tenant_id = ${actor.tenantId}::uuid AND id = ${actor.userId}::uuid FOR SHARE`;
  return readEffectiveReachInTx(tx, actor);
}

export async function findSupplierInTx(tx: Tx, actor: Actor, id: string): Promise<{ readonly isActive: boolean } | undefined> {
  await tx.$queryRaw`SELECT id FROM suppliers WHERE tenant_id = ${actor.tenantId}::uuid AND id = ${id}::uuid FOR SHARE`;
  const access = await resolveSupplierActorAccessInTx(tx, actor);
  const supplier = await tx.supplier.findFirst({ where: { AND: [{ id }, buildSupplierVisibilityWhere(actor, access)] }, select: { is_active: true } });
  return supplier ? { isActive: supplier.is_active } : undefined;
}

export async function findTowDriverInTx(tx: Tx, actor: Actor, id: string): Promise<{ readonly isActive: boolean; readonly supplierId?: string } | undefined> {
  await tx.$queryRaw`SELECT id FROM tow_drivers WHERE tenant_id = ${actor.tenantId}::uuid AND id = ${id}::uuid FOR SHARE`;
  const reach = await readEffectiveReachInTx(tx, actor);
  const readable = await resolveReadableBranchResourceScope(reach, yardBranchReaderInTx(tx), actor.tenantId);
  return new PrismaTowDriverRepository(tx).findVisibleById(actor, id, reach, readable);
}

export async function findAuthorityCredentialInTx(tx: Tx, actor: Actor, id: string): Promise<{ readonly status: string; readonly yardId: string | null } | undefined> {
  const [credential] = await tx.$queryRaw<Array<{ status: string; authority_unit_id: string | null }>>`
    SELECT status, authority_unit_id FROM authority_credentials WHERE tenant_id = ${actor.tenantId}::uuid AND id = ${id}::uuid FOR SHARE`;
  if (!credential) return undefined;
  if (!credential.authority_unit_id) return { status: credential.status, yardId: null };
  const [unit] = await tx.$queryRaw<Array<{ default_yard_id: string | null }>>`
    SELECT default_yard_id FROM authority_units WHERE tenant_id = ${actor.tenantId}::uuid AND id = ${credential.authority_unit_id}::uuid FOR SHARE`;
  return { status: credential.status, yardId: unit?.default_yard_id ?? null };
}
