import type { Prisma } from "@prisma/client";

import {
  hasRecordedAccessScope,
  isOrganizationAdministratorInTx,
  resolveCanonicalUserAccessScopes,
} from "../repositories/user-access-scope.repository.js";
import { targetNotManageableError } from "../services/tenant-admin-guard.js";
import { CoreSaasError } from "../types/core-saas.types.js";
import {
  canGrantUserAccessScopes,
  canManageUserTarget,
  canReadUserTarget,
  isSamePerson,
  resolveUserAccessScope,
  scopeFitsWithin,
  scopeFromPersistedRows,
  type EffectiveUserAccessScope,
  type PersistedUserAccessScope,
  type UserAccessScopeRequest,
} from "./user-access-scope.js";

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
  const isAdministrator = !hasRecordedAccessScope(scopes) && (await isOrganizationAdministratorInTx(tx, input.userId, input.tenantId));
  return effectiveReachFromRows(scopes, isAdministrator);
}

// A regra em si, sem banco: serve à leitura de uma pessoa (acima) e à de muitas (`readEffectiveReachForTenantUsers`).
export function effectiveReachFromRows(
  rows: ReadonlyArray<PersistedUserAccessScope & { readonly id: string }>,
  isAdministrator: boolean,
): EffectiveUserAccessScope {
  const scope = scopeFromPersistedRows(rows);
  return isAdministrator && !hasRecordedAccessScope(rows) ? { ...scope, organizationWide: true } : scope;
}

// Quem escreve perfil ou alcance só mexe em quem cabe no alcance dele, antes E depois da escrita:
//   · antes (`assertWriterMayTouchTarget`): não toca em quem alcança mais que ele, nem para rebaixar, renomear ou desativar;
//   · depois (`assertWriterCoversTarget`): não deixa ninguém alcançar mais que ele, seja qual for a forma do pedido.
// As duas contas são feitas dentro da transação da escrita, com a linha da pessoa travada por quem chama: valem para toda
// via e para duas escritas ao mesmo tempo, e a recusa desfaz tudo o que a transação gravou.
type WriterAndTarget = { readonly tenantId: string; readonly actorUserId: string | undefined; readonly targetUserId: string };
// `undefined` = escrita sem autor da organização (console da plataforma, carga): não há alcance a comparar.
export type WriterAndTargetReach =
  | { readonly writer: EffectiveUserAccessScope; readonly target: EffectiveUserAccessScope; readonly sameUser: boolean }
  | undefined;

export async function readWriterAndTargetReach(tx: Prisma.TransactionClient, input: WriterAndTarget): Promise<WriterAndTargetReach> {
  if (input.actorUserId === undefined) return undefined;
  // Autor que não é pessoa cadastrada (id fora do formato) não alcança nada.
  const writer = UUID_RE.test(input.actorUserId)
    ? await readEffectiveReachInTx(tx, { tenantId: input.tenantId, userId: input.actorUserId })
    : resolveUserAccessScope([]);
  const target = await readEffectiveReachInTx(tx, { tenantId: input.tenantId, userId: input.targetUserId });
  return { writer, target, sameUser: isSamePerson(input.actorUserId, input.targetUserId) };
}

export function writerManagesTarget(reach: WriterAndTargetReach): boolean {
  return reach !== undefined && canManageUserTarget(reach.writer, reach.target, reach.sameUser);
}

// Quem não cabe no alcance de quem escreve responde como o inexistente se também não é visto por ele.
export function assertWriterMayTouchTarget(reach: WriterAndTargetReach, targetUserId: string): void {
  if (reach === undefined || scopeFitsWithin(reach.target, reach.writer)) return;
  assertWriterSeesTarget(reach, targetUserId);
  throw targetNotManageableError();
}

// B-USUARIOS-POR-PATIO — a pessoa saiu da vista de quem escreve (perdeu o pátio, por exemplo) entre a conferência da rota
// e a trava: a resposta é a do inexistente.
export function assertWriterSeesTarget(reach: WriterAndTargetReach, targetUserId: string): void {
  if (reach === undefined || canReadUserTarget(reach.writer, reach.target, reach.sameUser)) return;
  throw new CoreSaasError(404, "NOT_FOUND", "user_not_found", `User not found: ${targetUserId}`);
}

export function assertWriterMayGrant(reach: WriterAndTargetReach, entries: readonly UserAccessScopeRequest[]): void {
  if (reach === undefined || canGrantUserAccessScopes(reach.writer, entries)) return;
  throw scopeNotGrantable();
}

export async function assertWriterCoversTarget(tx: Prisma.TransactionClient, input: WriterAndTarget): Promise<void> {
  const reach = await readWriterAndTargetReach(tx, input);
  if (reach === undefined || scopeFitsWithin(reach.target, reach.writer)) return;
  throw scopeNotGrantable();
}

function scopeNotGrantable(): CoreSaasError {
  return new CoreSaasError(403, "FORBIDDEN", "scope_not_grantable", "The requested access scope exceeds the actor's access scope.");
}
