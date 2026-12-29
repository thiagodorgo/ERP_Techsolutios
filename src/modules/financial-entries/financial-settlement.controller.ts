import type { Request } from "express";

import { readDeniedPermissions } from "../core-saas/middleware/persistent-rbac-context.middleware.js";
import { requireTenantContext } from "../core-saas/middleware/rbac.middleware.js";
import { toFinancialSettlementListDto } from "./financial-settlement.dto.js";
import type { FinancialSettlementService } from "./financial-settlement.service.js";

export type FinancialSettlementServiceResolver = () => Promise<FinancialSettlementService>;

// B-LEG-M04-03a (§5.1) — controlador SÓ de leitura: resolve o ator do contexto de tenant (com as
// negações vigentes, B-LEG-M04-02a §3.1) e delega ao serviço a vista obrigatória, a regra por lado e
// os totais do recorte. Nenhuma escrita de dinheiro passa por aqui.
export class FinancialSettlementController {
  constructor(private readonly resolveService: FinancialSettlementServiceResolver) {}

  async list(request: Request) {
    const context = requireTenantContext(request);
    const actor = { ...context, deniedPermissions: readDeniedPermissions(context) };
    const service = await this.resolveService();
    const result = await service.list(actor, request.query as Record<string, unknown>);
    return { body: toFinancialSettlementListDto(result, actor.permissions.includes("parties:read_personal")) };
  }
}