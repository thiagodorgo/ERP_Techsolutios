import type { ScheduledSourceLookup } from "./scheduled-notification.validators.js";

export const memoryScheduledSourceExists: ScheduledSourceLookup = async (tenantId, type, id) => {
  switch (type) {
    case "fine": {
      const { getMemoryFineRepositoryForTests } = await import("../fines/fine.service.js");
      return Boolean(await getMemoryFineRepositoryForTests().findById(tenantId, id));
    }
    case "insurance_policy": {
      const { getMemoryInsurancePolicyRepositoryForTests } = await import("../insurance-policies/insurance-policy.service.js");
      return Boolean(await getMemoryInsurancePolicyRepositoryForTests().findById(tenantId, id));
    }
    case "maintenance_item": {
      const { getMemoryMaintenanceOrderRepositoryForTests, getMemoryMaintenanceOrderItemRepositoryForTests } =
        await import("../maintenance-orders/maintenance-order.service.js");
      return Boolean(await getMemoryMaintenanceOrderRepositoryForTests().findById(tenantId, id)
        ?? await getMemoryMaintenanceOrderItemRepositoryForTests().findById(tenantId, id));
    }
    case "financial_title": {
      const { getMemoryFinancialTitleRepositoryForTests } = await import("../financial-titles/financial-title.service.js");
      return Boolean(await getMemoryFinancialTitleRepositoryForTests().findById(tenantId, id));
    }
  }
};

export async function prismaScheduledSourceLookup(): Promise<ScheduledSourceLookup> {
  const [
    { prisma },
    { RlsPrismaFineRepository },
    { RlsPrismaInsurancePolicyRepository },
    { RlsPrismaMaintenanceOrderItemRepository },
    { RlsPrismaMaintenanceOrderRepository },
    { RlsPrismaFinancialTitleRepository },
  ] = await Promise.all([
    import("../../database/prisma.js"),
    import("../fines/fine-prisma.repository.js"),
    import("../insurance-policies/insurance-policy-prisma.repository.js"),
    import("../maintenance-orders/maintenance-order-item-prisma.repository.js"),
    import("../maintenance-orders/maintenance-order-prisma.repository.js"),
    import("../financial-titles/financial-title-prisma.repository.js"),
  ]);
  const maintenanceOrders = new RlsPrismaMaintenanceOrderRepository(prisma);
  const maintenanceItems = new RlsPrismaMaintenanceOrderItemRepository(prisma);
  const repositories = {
    fine: new RlsPrismaFineRepository(prisma),
    insurance_policy: new RlsPrismaInsurancePolicyRepository(prisma),
    // O lembrete de próxima manutenção usa esta origem histórica com a OS de manutenção no campo source_id.
    maintenance_item: {
      async findById(tenantId: string, id: string) {
        return (await maintenanceOrders.findById(tenantId, id)) ?? maintenanceItems.findById(tenantId, id);
      },
    },
    financial_title: new RlsPrismaFinancialTitleRepository(prisma),
  };
  return async (tenantId, type, id) => Boolean(await repositories[type].findById(tenantId, id));
}
