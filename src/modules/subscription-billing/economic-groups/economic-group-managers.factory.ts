import { env } from "../../../config/env.js";
import { getMemoryOverviewEconomicGroupsForTests } from "../overview/overview.factory.js";
import type { EconomicGroupManagersRepository } from "./economic-group-managers.repository.js";
import { EconomicGroupManagersService } from "./economic-group-managers.service.js";

let override: EconomicGroupManagersRepository | undefined;

export function getMemoryEconomicGroupManagersForTests() { return getMemoryOverviewEconomicGroupsForTests().managers; }
export function setEconomicGroupManagersRepositoryForTests(repository: EconomicGroupManagersRepository | undefined): void { override = repository; }
export function resetEconomicGroupManagersForTests(): void { override = undefined; }

export async function createDefaultEconomicGroupManagersService(): Promise<EconomicGroupManagersService> {
  if (override) return new EconomicGroupManagersService(override);
  if (env.CORE_SAAS_PERSISTENCE !== "prisma") return new EconomicGroupManagersService(getMemoryEconomicGroupManagersForTests());
  const [{ prisma }, module] = await Promise.all([import("../../../database/prisma.js"), import("./economic-group-managers.prisma.js")]);
  return new EconomicGroupManagersService(new module.PrismaEconomicGroupManagersRepository(prisma, module.completeManagerSuccession));
}
