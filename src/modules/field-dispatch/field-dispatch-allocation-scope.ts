import type { PrismaClient } from "@prisma/client";
import {
  canAccessRequiredYard,
  resolveActorAccessScope,
  type UserAccessScopeReader,
} from "../core-saas/access-scope/user-access-scope.js";
import { getRolePermissions } from "../core-saas/permissions/catalog.js";
import { withTenantRls } from "../../database/rls.js";
import type { FieldDispatchActorContext } from "./field-dispatch.types.js";

// B-MAPA-OPERADOR-ALOCA — recorte do desenho pela OPÇÃO A (P-OPALOCA-RECORTE = A, D-DONO-2012-RESPOSTAS-1730).
//
// O papel `operator` ganhou `field_dispatch:create` (migração grant_operator_field_dispatch_create). Para
// não dar a um operador o poder de alocar em qualquer OS do tenant, o autorizador restringe o `operator`
// ao PÁTIO que a OS exige (`resource.yardId`) via `canAccessRequiredYard` — regra única, opção A. Papéis
// que não são `operator` (ou que também carregam outro papel que já dava a permissão) passam direto: este
// autorizador só restringe o poder NOVO que o `operator` ganhou.

/** Escopo do recurso resolvido a partir da OS: `null` em cada campo ausente. */
export type FieldDispatchAllocationResourceScope = {
  readonly yardId: string | null;
  readonly branchId: string | null;
  readonly teamId: string | null;
};

export type FieldDispatchWorkOrderScopeResolver = (
  tenantId: string,
  workOrderId: string,
) => Promise<FieldDispatchAllocationResourceScope>;

/** Predicado booleano do autorizador: `true` = permitido; `false` = o chamador converte em 404 uniforme. */
export type FieldDispatchAllocationScopeAuthorizer = (
  actor: FieldDispatchActorContext,
  workOrder: { id: string },
) => Promise<boolean>;

export function buildFieldDispatchAllocationScopeAuthorizer(deps: {
  reader: UserAccessScopeReader;
  resolveResource: FieldDispatchWorkOrderScopeResolver;
}): FieldDispatchAllocationScopeAuthorizer {
  const { reader, resolveResource } = deps;
  return async (actor, workOrder) => {
    if (!actor.roles.includes("operator")) return true;
    // B-MAPA-OPERADOR-ALOCA: papel misto mantém o poder que outro papel já dava (§3.4).
    // Nota de implementação: o plano grava "return;" (EE-F2); como o autorizador é predicado booleano
    // (true = permitido), o retorno antecipado é "return true;".
    if (actor.roles.some((role) => role !== "operator" && getRolePermissions(role).includes("field_dispatch:create"))) return true;

    const scope = await resolveActorAccessScope(reader, actor);
    const resource = await resolveResource(actor.tenantId, workOrder.id);
    return canAccessRequiredYard(scope, resource.yardId);
  };
}

// Resolve o escopo da OS tenant-first, dentro de `withTenantRls`, e só seleciona ids. O filtro explícito
// `tenant_id: tenantId` em cada leitura é defesa em camadas, independente da RLS e de
// `assertWorkOrderBelongsToTenant`: o teste T-05-resolver-db chama este resolvedor com uma conexão SEM RLS e
// prova, com a mutação M-05, que é este filtro que barra a OS de outra organização. `null` em cada campo ausente.
export function buildPrismaFieldDispatchWorkOrderScopeResolver(
  client: PrismaClient,
): FieldDispatchWorkOrderScopeResolver {
  return (tenantId, workOrderId) =>
    withTenantRls(client, tenantId, async (tx) => {
      const workOrder = await tx.workOrder.findFirst({
        where: { id: workOrderId, tenant_id: tenantId },
        select: { id: true, team_id: true, authority_unit_id: true, yard_id: true },
      });
      if (!workOrder) {
        return { yardId: null, branchId: null, teamId: null };
      }

      // O pátio gravado na OS; só as de antes, sem um, seguem o padrão da unidade.
      let yardId: string | null = workOrder.yard_id ?? null; // OS-PATIO-CRIA:alocacao
      let branchId: string | null = null;
      if (!yardId && workOrder.authority_unit_id) {
        const authorityUnit = await tx.authorityUnit.findFirst({
          where: { id: workOrder.authority_unit_id, tenant_id: tenantId },
          select: { default_yard_id: true },
        });
        yardId = authorityUnit?.default_yard_id ?? null;
      }
      if (yardId) {
        const yard = await tx.yard.findFirst({
          where: { id: yardId, tenant_id: tenantId },
          select: { branch_id: true },
        });
        branchId = yard?.branch_id ?? null;
      }

      return { yardId, branchId, teamId: workOrder.team_id ?? null };
    });
}
