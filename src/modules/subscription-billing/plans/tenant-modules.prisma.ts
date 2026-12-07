// B-ASS-02 — escrita do vínculo plano → módulo (R-PLAN-3, G16) no Postgres: grava `tenants.modules`
// com a lista já unida (versão vigente ∪ add-ons) feita pelo serviço. `tenants` é tabela GLOBAL
// (sem RLS): a escrita é de plataforma e não precisa de GUC. Organização sem assinatura não chega aqui
// (o serviço simplesmente não chama).
//
// B-PROV-MODELOS-PATIO: writeModules agora abre transação própria com contexto de RLS e provisiona
// os modelos de pátio quando a lista de módulos os inclui.

import type { PrismaClient } from "@prisma/client";
import type { Prisma } from "@prisma/client";

import { setTenantRlsContext } from "../../../database/rls.js";
import {
  hasYardModule,
  provisionYardChecklistTemplates,
  type YardProvisioner,
} from "../../checklists/yard-checklist.provisioning.js";

import type { TenantModulesWriter } from "./tenant-modules.sync.js";

export class PrismaTenantModulesWriter implements TenantModulesWriter {
  constructor(
    private readonly client: PrismaClient,
    private readonly provisionYardChecklists: YardProvisioner = provisionYardChecklistTemplates,
  ) {}

  async writeModules(tenantId: string, modules: readonly string[], tx?: Prisma.TransactionClient): Promise<void> {
    const work = async (t: Prisma.TransactionClient) => {
      await setTenantRlsContext(t, tenantId); // PROV-CONTEXTO-ASSINATURA
      await t.tenant.update({
        where: { id: tenantId },
        data: { modules: [...new Set(modules)] },
      });
      if (hasYardModule(modules)) await this.provisionYardChecklists(t, { tenantId, actorUserId: null, trigger: "module_enabled" }); // PROV-GANCHO-ASSINATURA
    };
    if (tx) {
      await work(tx);
      return;
    }
    await this.client.$transaction(work);
  }
}
